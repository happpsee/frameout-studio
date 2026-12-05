import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify, types } from 'node:util';
import { dialog } from 'electron';

const exec = promisify(execFile);
const maxWav = 100 * 1024 * 1024;
async function whisperCommand() {
  const dirs = [
    ...new Set([
      ...(process.env.PATH || '').split(path.delimiter),
      '/opt/homebrew/bin',
      '/usr/local/bin',
    ]),
  ];
  for (const dir of dirs.filter(item => path.isAbsolute(item))) {
    const candidate = path.join(
      dir,
      process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli',
    );
    try {
      await fs.access(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* try next installation */
    }
  }
}

async function tempFiles<T>(work: (dir: string) => Promise<T>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-speech-'));
  try {
    return await work(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function voiceList() {
  if (process.platform !== 'darwin') return [];
  const { stdout } = await exec('/usr/bin/say', ['-v', '?'], {
    timeout: 15000,
    maxBuffer: 2 * 1024 * 1024,
  });
  return stdout.split('\n').flatMap(line => {
    const m = /^(.+?)\s+([a-z]{2,3}_[A-Z]{2,3})\s+#/.exec(line);
    return m ? [{ name: m[1].trim(), locale: m[2] }] : [];
  });
}

function hasWaveSamples(bytes: Buffer) {
  for (let pos = 12; pos + 8 <= bytes.length;) {
    const size = bytes.readUInt32LE(pos + 4);
    if (bytes.toString('ascii', pos, pos + 4) === 'data')
      return size >= 2 && pos + 8 + size <= bytes.length;
    pos += 8 + size + (size % 2);
  }
  return false;
}

export function speechService(userData: string) {
  const settings = path.join(userData, 'speech-model.json');
  let job: AbortController | undefined;
  async function modelPath() {
    let value;
    try {
      value = JSON.parse(await fs.readFile(settings, 'utf8'));
    } catch {
      value = process.env.FRAMEOUT_WHISPER_MODEL;
    }
    if (
      typeof value === 'string' &&
      path.isAbsolute(value) &&
      (await fs.stat(value).then(
        s => s.isFile(),
        () => false,
      ))
    )
      return value;
  }
  return {
    async capabilities() {
      const [voices, cli, model] = await Promise.all([
        voiceList().catch(() => []),
        whisperCommand(),
        modelPath(),
      ]);
      return { voices, whisper: !!cli, model: model ? path.basename(model) : '' };
    },
    async chooseModel() {
      const res = await dialog.showOpenDialog({
        title: '选择 Whisper.cpp 模型',
        properties: ['openFile'],
        filters: [{ name: 'Whisper GGML', extensions: ['bin'] }],
      });
      const file = res.filePaths[0];
      if (res.canceled || !file) return '';
      await fs.writeFile(settings, JSON.stringify(file), { mode: 0o600 });
      return path.basename(file);
    },
    async synthesize(text: unknown, voice: unknown, rate: unknown) {
      if (
        process.platform !== 'darwin' ||
        typeof text !== 'string' ||
        !text.trim() ||
        text.length > 4000 ||
        typeof rate !== 'number' ||
        !Number.isFinite(rate) ||
        rate < 90 ||
        rate > 350 ||
        typeof voice !== 'string' ||
        !(await voiceList()).some(v => v.name === voice)
      )
        throw new Error('请选择本机音色，并填写 1 至 4000 字的旁白');
      return tempFiles(async dir => {
        const script = path.join(dir, 'text.txt');
        const output = path.join(dir, 'voice.wav');
        await fs.writeFile(script, text, 'utf8');
        await exec(
          '/usr/bin/say',
          [
            '-v',
            voice,
            '-r',
            String(Math.round(rate)),
            '--file-format=WAVE',
            '--data-format=LEI16@22050',
            '-o',
            output,
            '-f',
            script,
          ],
          { timeout: 180000 },
        );
        if ((await fs.stat(output)).size > maxWav) throw new Error('旁白过长，请分段生成');
        const bytes = await fs.readFile(output);
        if (!hasWaveSamples(bytes))
          throw new Error('系统音色未生成声音，请在 macOS 辅助功能的朗读设置中检查音色后重试');
        return Uint8Array.from(bytes).buffer;
      });
    },
    async transcribe(wav: unknown) {
      if (job) throw new Error('另一段转写正在进行');
      if (
        !types.isArrayBuffer(wav) ||
        wav.byteLength < 44 ||
        wav.byteLength > maxWav ||
        Buffer.from(wav, 0, 4).toString() !== 'RIFF' ||
        Buffer.from(wav, 8, 4).toString() !== 'WAVE'
      )
        throw new Error('需要 100 MiB 以内的 WAV 音频');
      const controller = new AbortController();
      job = controller;
      try {
        const [cli, model] = await Promise.all([whisperCommand(), modelPath()]);
        if (!cli || !model) throw new Error('请先安装 whisper-cli 并选择模型');
        return await tempFiles(async dir => {
          const input = path.join(dir, 'audio.wav');
          const output = path.join(dir, 'captions');
          await fs.writeFile(input, Buffer.from(wav));
          await exec(cli, ['-m', model, '-f', input, '-l', 'auto', '-osrt', '-of', output], {
            timeout: 15 * 60 * 1000,
            maxBuffer: 10 * 1024 * 1024,
            signal: controller.signal,
          });
          return fs.readFile(output + '.srt', 'utf8');
        });
      } finally {
        job = undefined;
      }
    },
    cancel() {
      job?.abort();
    },
  };
}
