import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { promisify } from 'node:util';
import { MAX_MEDIA_BYTES } from '@frameout/shared';
const exec = promisify(execFile);
const readOptions = ['-v', 'error', '-protocol_whitelist', 'file', '-f', 'mov'];
const options = (signal: AbortSignal) => ({ signal, timeout: 30000, maxBuffer: 2 * 1024 * 1024 });
async function binary(name: string) {
  const dirs = new Set([
    ...(process.env.PATH ?? '').split(path.delimiter),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]);
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
    if (
      await fs.access(file, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return file;
  }
  throw new Error('短视频超分需要本机安装 FFmpeg 和 ffprobe。');
}
export const videoTools = async () => ({
  ffmpeg: await binary('ffmpeg'),
  probe: await binary('ffprobe'),
});
type Stream = {
  codec_type: string;
  codec_name: string;
  width: number;
  height: number;
  nb_frames?: string;
  avg_frame_rate: string;
  time_base: string;
  sample_rate?: string;
  channels?: number;
};
function rate(v: string) {
  const [n, d] = String(v).split('/').map(Number);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 1 || d < 1 || n > 2147483647)
    throw new Error('视频帧率元数据不可用。');
  return { n, d, value: n / d };
}
async function metadata(probe: string, file: string, signal: AbortSignal) {
  const fields =
    'stream=codec_type,codec_name,width,height,nb_frames,avg_frame_rate,time_base,sample_rate,channels:format=duration';
  const { stdout } = await exec(
    probe,
    [...readOptions, '-show_entries', fields, '-of', 'json', file],
    options(signal),
  );
  const data = JSON.parse(stdout) as { streams: Stream[]; format: { duration: string } };
  const streams = data.streams.filter(s => s.codec_type === 'video');
  if (streams.length !== 1 || streams[0].codec_name !== 'h264')
    throw new Error('短视频目前支持单路 H.264 画面的 MP4 文件。');
  const video = streams[0];
  const fps = rate(video.avg_frame_rate);
  return {
    video,
    fps,
    seconds: Number(data.format.duration),
    sounds: data.streams
      .filter(s => s.codec_type === 'audio')
      .map(s => [s.codec_name, s.sample_rate, s.channels]),
  };
}
async function frameCount(
  probe: string,
  source: string,
  signal: AbortSignal,
  tick: number,
  fps: number,
) {
  const { stdout } = await exec(
    probe,
    [
      ...readOptions,
      '-select_streams',
      'v:0',
      '-read_intervals',
      '%+#241',
      '-show_entries',
      'packet=pts',
      '-of',
      'json',
      source,
    ],
    options(signal),
  );
  const packets = (JSON.parse(stdout) as { packets: { pts: number }[] }).packets;
  const times = packets.map(p => p.pts).sort((a, b) => a - b);
  if (!times.length || times.length > 240) throw new Error('每个短片最多 240 帧，请先剪短视频。');
  if (
    times.some(
      (t, i) => !Number.isFinite(t) || Math.abs((t - times[0]) * tick - i / fps) > tick * 1.1,
    )
  )
    throw new Error('当前仅支持恒定帧率短片。');
  return times.length;
}
export async function prepareClip(input: Buffer, signal: AbortSignal) {
  if (input.toString('ascii', 4, 8) !== 'ftyp') throw new Error('请选择 MP4 格式短片。');
  const tools = await videoTools();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-upscale-'));
  const source = path.join(dir, 'source.mp4');
  const close = () => fs.rm(dir, { force: true, recursive: true });
  try {
    await fs.writeFile(source, input);
    const info = await metadata(tools.probe, source, signal);
    const { width, height, time_base } = info.video;
    if (
      !Number.isFinite(info.seconds) ||
      info.seconds <= 0 ||
      info.seconds > 10.01 ||
      width * height > 2073600
    )
      throw new Error('短片限 10 秒以内，单帧最多 207 万像素。');
    const frames = await frameCount(
      tools.probe,
      source,
      signal,
      rate(time_base).value,
      info.fps.value,
    );
    return {
      close,
      process: async (render: (part: ArrayBuffer) => Promise<Buffer>) => {
        // Cap both batch size and aggregate tensor size: a 4× model produces 16× as many output pixels.
        const chunkFrames = Math.max(1, Math.min(24, Math.floor(8000000 / (width * height))));
        const manifest: string[] = [];
        let total = 0;
        let outputWidth = 0;
        let outputHeight = 0;
        for (let i = 0; i < frames; i += chunkFrames) {
          signal.throwIfAborted();
          const count = Math.min(chunkFrames, frames - i);
          let part = input;
          if (count !== frames) {
            const slice = path.join(dir, 'input-part.mp4');
            const filter =
              'trim=start_frame=' + i + ':end_frame=' + (i + count) + ',setpts=PTS-STARTPTS';
            await exec(
              tools.ffmpeg,
              [
                '-y',
                ...readOptions,
                '-i',
                source,
                '-map',
                '0:v:0',
                '-an',
                '-vf',
                filter,
                '-frames:v',
                String(count),
                '-c:v',
                'libx264',
                '-qp',
                '0',
                '-preset',
                'ultrafast',
                '-video_track_timescale',
                String(info.fps.n),
                slice,
              ],
              options(signal),
            );
            part = await fs.readFile(slice);
          }
          const bytes = await render(Uint8Array.from(part).buffer);
          total += bytes.length;
          if (total > MAX_MEDIA_BYTES)
            throw new Error('超分输出已达到项目文件大小限制，请剪短素材。');
          const name = 'part-' + i + '.mp4';
          const generated = path.join(dir, name);
          await fs.writeFile(generated, bytes);
          const made = await metadata(tools.probe, generated, signal);
          if (
            made.video.width <= width ||
            made.video.height <= height ||
            Number(made.video.nb_frames) !== count ||
            (outputWidth &&
              (made.video.width !== outputWidth || made.video.height !== outputHeight))
          )
            throw new Error('ComfyUI 输出的尺寸或帧数与这段超分不符。');
          outputWidth = made.video.width;
          outputHeight = made.video.height;
          manifest.push('file ' + name, 'duration ' + (count / info.fps.value).toFixed(9));
        }
        const list = path.join(dir, 'clips.txt');
        await fs.writeFile(list, manifest.join('\n') + '\n');
        const output = path.join(dir, 'result.mp4');
        // Specify exact segment duration because MP4 container duration may be rounded to milliseconds.
        // Keep the source frame timebase and copy all original sound tracks without another encode.
        await exec(
          tools.ffmpeg,
          [
            '-v',
            'error',
            '-protocol_whitelist',
            'file',
            '-f',
            'concat',
            '-safe',
            '1',
            '-i',
            list,
            ...readOptions,
            '-i',
            source,
            '-map',
            '0:v:0',
            '-map',
            '1:a?',
            '-c',
            'copy',
            '-video_track_timescale',
            String(info.fps.n),
            '-movflags',
            '+faststart',
            output,
          ],
          options(signal),
        );
        const final = await metadata(tools.probe, output, signal);
        if (
          final.fps.n * info.fps.d !== info.fps.n * final.fps.d ||
          Number(final.video.nb_frames) !== frames ||
          Math.abs(final.seconds - info.seconds) > Math.max(0.05, 1 / info.fps.value) ||
          JSON.stringify(final.sounds) !== JSON.stringify(info.sounds)
        )
          throw new Error('成片时长、帧率、帧数或音轨校验未通过。');
        if ((await fs.stat(output)).size > MAX_MEDIA_BYTES)
          throw new Error('超分视频超过项目文件大小限制。');
        return Uint8Array.from(await fs.readFile(output)).buffer;
      },
    };
  } catch (e) {
    await close();
    throw e;
  }
}
