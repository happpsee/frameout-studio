import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, onTestFinished, test, vi } from 'vitest';
import { speechService } from './speech.ts';

vi.mock('electron', () => ({ dialog: { showOpenDialog: vi.fn() } }));
afterEach(() => vi.unstubAllEnvs());

test.skipIf(process.platform === 'win32')(
  'runs the selected local executable, reads its SRT file and cleans up the audio',
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-speech-test-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const model = path.join(dir, 'selected model.bin');
    const output = path.join(dir, 'input-name.json');
    await fs.writeFile(model, 'fixture');
    await fs.writeFile(path.join(dir, 'speech-model.json'), JSON.stringify(model));
    vi.stubEnv('FRAMEOUT_WHISPER_MODEL', '/missing/test.bin');
    vi.stubEnv('PATH', dir);
    const caption = '1\n00:00:00,400 --> 00:00:01,100\nVoice\n';
    // A small protocol fixture stands in for a particular installed model. It checks the CLI
    // arguments and WAV bytes, then writes the timestamped sidecar that whisper.cpp produces.
    await fs.writeFile(
      path.join(dir, 'whisper-cli'),
      '#!' +
        process.execPath +
        '\n' +
        "const fs=require('node:fs'); const a=process.argv.slice(2);\n" +
        'const get=k=>a[a.indexOf(k)+1];\n' +
        `if(get('-m')!==${JSON.stringify(model)} || !a.includes('-osrt') || get('-l')!=='auto') process.exit(2);\n` +
        "if(fs.readFileSync(get('-f')).toString('ascii',0,4)!=='RIFF') process.exit(3);\n" +
        `fs.writeFileSync(${JSON.stringify(output)},JSON.stringify(get('-f')));\n` +
        `fs.writeFileSync(get('-of')+'.srt',${JSON.stringify(caption)});\n`,
      { mode: 0o700 },
    );
    const wav = new ArrayBuffer(48);
    const bytes = new Uint8Array(wav);
    bytes.set(Buffer.from('RIFF'));
    bytes.set(Buffer.from('WAVE'), 8);
    const service = speechService(dir);
    const pending = service.transcribe(wav);
    await expect(service.transcribe(wav)).rejects.toThrow('另一段转写');
    await expect(pending).resolves.toBe(caption);
    const input = JSON.parse(await fs.readFile(output, 'utf8'));
    await expect(fs.stat(input)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(service.transcribe(new ArrayBuffer(3))).rejects.toThrow('WAV');
  },
);

test.skipIf(process.platform === 'win32')(
  'cancels a running recognizer and allows a new job',
  { timeout: 15_000 },
  async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'frameout-speech-cancel-test-'));
    onTestFinished(() => fs.rm(dir, { recursive: true, force: true }));
    const model = path.join(dir, 'model.bin');
    await fs.writeFile(model, 'fixture');
    vi.stubEnv('FRAMEOUT_WHISPER_MODEL', model);
    vi.stubEnv('PATH', dir);
    const started = path.join(dir, 'started');
    const caption = '1\n00:00:00,000 --> 00:00:01,000\nSecond job\n';
    await fs.writeFile(
      path.join(dir, 'whisper-cli'),
      '#!' +
        process.execPath +
        '\n' +
        `const fs = require('node:fs');
       const started = ${JSON.stringify(started)};
       if (fs.existsSync(started)) {
         const output = process.argv[process.argv.indexOf('-of') + 1];
         fs.writeFileSync(output + '.srt', ${JSON.stringify(caption)});
       } else {
         fs.writeFileSync(started, 'ready');
         setInterval(() => {}, 1000);
       }
`,
      { mode: 0o700 },
    );
    const wav = new ArrayBuffer(48);
    const bytes = new Uint8Array(wav);
    bytes.set(Buffer.from('RIFF'));
    bytes.set(Buffer.from('WAVE'), 8);
    const service = speechService(dir);
    const job = service.transcribe(wav);
    // Cold child-process startup can exceed waitFor's one-second default on busy runners.
    try {
      await vi.waitFor(async () => expect(await fs.readFile(started, 'utf8')).toBe('ready'), {
        timeout: 8_000,
      });
    } finally {
      service.cancel();
      await expect(job).rejects.toMatchObject({ name: 'AbortError' });
    }
    await expect(service.transcribe(wav)).resolves.toBe(caption);
  },
);
