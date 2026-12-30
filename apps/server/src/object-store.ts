// Results kept in the enterprise's own S3-compatible storage (AWS S3, MinIO, Aliyun OSS, Tencent
// COS…). Set FRAMEOUT_S3_BUCKET to turn it on. Finished results are copied up; asking for a result
// then answers with a short-lived link to the object, so downloads do not pass through here.
import { createReadStream } from 'node:fs';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export interface ObjectStore {
  put(key: string, file: string, mime: string): Promise<void>;
  /** A link valid for ten minutes, or null when the object is not there (yet). */
  link(key: string): Promise<string | null>;
  /** May be retried when a previous delete already removed the object. */
  remove(key: string): Promise<void>;
}

export function objectStoreFromEnv(env: NodeJS.ProcessEnv = process.env): ObjectStore | null {
  const bucket = env.FRAMEOUT_S3_BUCKET;
  if (!bucket) return null;
  const prefix = (env.FRAMEOUT_S3_PREFIX ?? 'frameout/').replace(/^\/+/, '');
  const client = new S3Client({
    region: env.FRAMEOUT_S3_REGION ?? 'us-east-1',
    ...(env.FRAMEOUT_S3_ENDPOINT && {
      endpoint: env.FRAMEOUT_S3_ENDPOINT,
      // MinIO and most self-hosted stores address buckets by path.
      forcePathStyle: env.FRAMEOUT_S3_PATH_STYLE !== '0',
    }),
    ...(env.FRAMEOUT_S3_ACCESS_KEY_ID &&
      env.FRAMEOUT_S3_SECRET_ACCESS_KEY && {
        credentials: {
          accessKeyId: env.FRAMEOUT_S3_ACCESS_KEY_ID,
          secretAccessKey: env.FRAMEOUT_S3_SECRET_ACCESS_KEY,
        },
      }),
  });
  return createObjectStore(client, bucket, prefix);
}

export function createObjectStore(client: S3Client, bucket: string, prefix: string): ObjectStore {
  const Key = (key: string) => prefix + key;
  return {
    async put(key, file, mime) {
      await client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: Key(key),
          Body: createReadStream(file),
          ContentType: mime,
        }),
      );
    },
    async link(key) {
      try {
        await client.send(new HeadObjectCommand({ Bucket: bucket, Key: Key(key) }));
      } catch {
        return null;
      }
      return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: Key(key) }), {
        expiresIn: 600,
      });
    },
    async remove(key) {
      try {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: Key(key) }));
      } catch (error) {
        // A generic 404 can also mean a missing bucket or a misconfigured endpoint.
        if (!(error instanceof Error && error.name === 'NoSuchKey')) throw error;
      }
    },
  };
}

/** Answers with the stored object's link when there is one, else with the local file. */
export async function sendResult(
  res: import('express').Response,
  store: ObjectStore | null,
  o: { key: string; file: string; mime: string },
) {
  const link = store && (await store.link(o.key));
  if (link) return res.redirect(302, link);
  res
    .type(o.mime)
    .set('cache-control', 'no-store')
    .sendFile(o.file, { dotfiles: 'allow' }, error => {
      if (error && !res.headersSent)
        res.status(404).json({ error: { code: 'RESULT_MISSING', message: '结果文件不存在' } });
    });
}
