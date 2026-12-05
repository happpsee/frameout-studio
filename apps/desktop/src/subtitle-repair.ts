import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, types } from 'node:util';
import { MAX_MEDIA_BYTES, type SubtitleRegion } from '@frameout/shared';

const exec = promisify(execFile);
async function findBinary() {
  const dirs = new Set([
    ...(process.env.PATH || '').split(path.delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]);
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');
    if (
      await fs.access(candidate, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return candidate;
  }
  throw new Error('请先安装 FFmpeg，再打开字幕区域修补。');
}
async function supportedBinary() {
  const binary = await findBinary();
  const opts = { timeout: 10000, maxBuffer: 2 * 1024 * 1024 };
  const [filters, encoders] = await Promise.all([
    exec(binary, ['-hide_banner', '-filters'], opts),
    exec(binary, ['-hide_banner', '-encoders'], opts),
  ]);
  if (!/\bdelogo\s+V->V\b/.test(filters.stdout))
    throw new Error('本机 FFmpeg 缺少 delogo 滤镜，请安装包含该滤镜的版本。');
  if (!/\blibx264\s/.test(encoders.stdout)) throw new Error('本机 FFmpeg 缺少 libx264 编码器。');
  return binary;
}
export function repairRegion(value: unknown): SubtitleRegion {
  if (!value || typeof value !== 'object') throw new Error('请选择要修补的字幕区域。');
  const r = value as SubtitleRegion;
  if (
    ![r.frameWidth, r.frameHeight, r.x, r.y, r.width, r.height].every(Number.isSafeInteger) ||
    r.frameWidth > 8192 ||
    r.frameHeight > 8192 ||
    r.frameWidth * r.frameHeight > 16_777_216 ||
    r.x < 1 ||
    r.y < 1 ||
    r.width < 2 ||
    r.height < 2 ||
    r.x + r.width >= r.frameWidth ||
    r.y + r.height >= r.frameHeight
  )
    throw new Error('请选择画幅内的区域，四周各留至少一像素以供采样。');
  return r;
}
function demuxer(bytes: Buffer) {
  if (
    bytes.toString('ascii', 4, 8) === 'ftyp' ||
    bytes.toString('ascii', 4, 8) === 'moov' ||
    bytes.toString('ascii', 4, 8) === 'mdat' ||
    bytes.toString('ascii', 4, 8) === 'wide'
  )
    return 'mov';
  if (bytes.length >= 4 && bytes.readUInt32BE(0) === 0x1a45dfa3) return 'matroska';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'AVI ')
    return 'avi';
  throw new Error('请选择 MP4、MOV、WebM、MKV 或 AVI 视频。');
}
export function subtitleRepairService() {
  let job: AbortController | undefined;
  return {
    async check() {
      try {
        await supportedBinary();
        return '';
      } catch (e) {
        return e instanceof Error ? e.message : '无法检测 FFmpeg。';
      }
    },
    async render(data: unknown, region: unknown) {
      if (job) throw new Error('已有视频正在修补。');
      if (!types.isArrayBuffer(data) || data.byteLength < 12 || data.byteLength > MAX_MEDIA_BYTES)
        throw new Error('单个视频需小于或等于 100 MB。');
      const r = repairRegion(region);
      const source = Buffer.from(data);
      const format = demuxer(source);
      const ctrl = new AbortController();
      job = ctrl;
      let dir: string | undefined;
      try {
        const binary = await supportedBinary();
        dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-region-'));
        const input = path.join(dir, 'input');
        const output = path.join(dir, 'result.mp4');
        await fs.writeFile(input, source, { mode: 0o600 });
        const filter = [
          'scale=' + r.frameWidth + ':' + r.frameHeight,
          'setsar=1',
          'delogo=x=' + r.x + ':y=' + r.y + ':w=' + r.width + ':h=' + r.height,
          'pad=ceil(iw/2)*2:ceil(ih/2)*2',
          'format=yuv420p',
        ].join(',');
        // No renderer paths, filter strings or protocol names cross the process boundary.
        const args = [
          '-hide_banner',
          '-loglevel',
          'error',
          '-nostdin',
          '-y',
          '-protocol_whitelist',
          'file',
          '-f',
          format,
          ...(format === 'mov' ? ['-enable_drefs', '0', '-use_absolute_path', '0'] : []),
          '-i',
          input,
          '-map',
          '0:V:0',
          '-map',
          '0:a?',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-vf',
          filter,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '18',
          '-threads',
          '4',
          '-fs',
          String(MAX_MEDIA_BYTES + 1024 * 1024),
          '-movflags',
          '+faststart',
        ];
        const encode = (audio: string[]) =>
          exec(binary, [...args, ...audio, output], {
            timeout: 15 * 60 * 1000,
            maxBuffer: 1024 * 1024,
            signal: ctrl.signal,
          });
        try {
          await encode(['-c:a', 'copy']);
        } catch (e) {
          // Some source sound formats do not fit MP4. Keep their audio tracks by transcoding.
          const detail = String((e as { stderr?: unknown }).stderr ?? '');
          if (!/not currently supported in container|could not find tag for codec/i.test(detail))
            throw e;
          await encode(['-c:a', 'aac', '-b:a', '192k']);
        }
        if ((await fs.stat(output)).size > MAX_MEDIA_BYTES)
          throw new Error('处理后的视频超过 100 MB，请先截短片段。');
        const result = await fs.readFile(output);
        return result.buffer.slice(
          result.byteOffset,
          result.byteOffset + result.byteLength,
        ) as ArrayBuffer;
      } catch (e) {
        if (ctrl.signal.aborted) throw new Error('已取消字幕区域修补。', { cause: e });
        if (e && typeof e === 'object' && 'stderr' in e)
          throw new Error('FFmpeg 未能处理此视频，请检查文件、画幅和选区。', { cause: e });
        throw e;
      } finally {
        try {
          if (dir) await fs.rm(dir, { recursive: true, force: true });
        } finally {
          job = undefined;
        }
      }
    },
    cancel() {
      job?.abort();
    },
  };
}
