import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DeleteObjectCommand,
  HeadObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { expect, it } from 'vitest';
import { createObjectStore } from './object-store.ts';

it('puts results under the prefix and links only to objects that are there', async () => {
  const client = new S3Client({
    region: 'us-east-1',
    endpoint: 'https://minio.corp',
    forcePathStyle: true,
    credentials: { accessKeyId: 'id', secretAccessKey: 'secret' },
  });
  const s3 = mockClient(client);
  const store = createObjectStore(client, 'films', 'frameout/');
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-s3-')), 'film.mp4');
  await fs.writeFile(file, 'mp4');

  await store.put('renders/r1.mp4', file, 'video/mp4');
  expect(s3.commandCalls(PutObjectCommand)[0].args[0].input).toMatchObject({
    Bucket: 'films',
    Key: 'frameout/renders/r1.mp4',
    ContentType: 'video/mp4',
  });
  s3.on(HeadObjectCommand).rejects(new Error('NotFound'));
  expect(await store.link('renders/missing.mp4')).toBeNull();
  s3.on(HeadObjectCommand).resolves({});
  const link = await store.link('renders/r1.mp4');
  expect(link).toMatch(
    /^https:\/\/minio\.corp\/films\/frameout\/renders\/r1\.mp4\?.*X-Amz-Expires=600/,
  );
});

it('accepts an explicitly missing key on deletion but reports a missing bucket or ambiguous 404', async () => {
  const client = new S3Client({ region: 'us-east-1' });
  const s3 = mockClient(client);
  try {
    const store = createObjectStore(client, 'films', 'frameout/');
    const key = 'renders/r1.mp4';
    s3.on(DeleteObjectCommand)
      .rejectsOnce(new NoSuchKey({ $metadata: { httpStatusCode: 404 }, message: 'missing key' }))
      .rejectsOnce({ name: 'NoSuchBucket', $metadata: { httpStatusCode: 404 } })
      .rejectsOnce({ name: 'NotFound', $metadata: { httpStatusCode: 404 } });
    await expect(store.remove(key)).resolves.toBeUndefined();
    expect(s3.commandCalls(DeleteObjectCommand)[0].args[0].input).toEqual({
      Bucket: 'films',
      Key: 'frameout/' + key,
    });
    await expect(store.remove(key)).rejects.toMatchObject({ name: 'NoSuchBucket' });
    await expect(store.remove(key)).rejects.toMatchObject({ name: 'NotFound' });
  } finally {
    s3.restore();
    client.destroy();
  }
});
