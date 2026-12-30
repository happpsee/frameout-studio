import assert from 'node:assert';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, onTestFinished, test } from 'vitest';
import { createSecrets, type KeyStore } from './secrets.ts';

// Stand-in for Electron safeStorage: reversible, but never the plain text.
const fakeSafeStorage = (available = true): KeyStore => ({
  isEncryptionAvailable: () => available,
  encryptString: (text: string) => Buffer.from(Buffer.from(text, 'utf8').map(byte => byte ^ 0x5a)),
  decryptString: (buffer: Buffer) =>
    Buffer.from(Buffer.from(buffer).map(byte => byte ^ 0x5a)).toString('utf8'),
});

function directory() {
  const dir = path.join(os.tmpdir(), randomUUID());
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe('记住的 API Key', () => {
  test('加密保存、读取并可单独删除', async () => {
    const dir = directory();
    const secrets = createSecrets(dir, fakeSafeStorage());
    await Promise.all([
      secrets.write('openai', 'sk-openai-fixture'),
      secrets.write('ark', 'ark-fixture'),
    ]);
    assert.deepStrictEqual(await secrets.read(), {
      openai: 'sk-openai-fixture',
      ark: 'ark-fixture',
    });
    const raw = fs.readFileSync(path.join(dir, 'api-keys.data'), 'utf8');
    assert.ok(!raw.includes('sk-openai-fixture'), '磁盘上不能出现明文 Key');
    await secrets.write('openai', null);
    assert.deepStrictEqual(await createSecrets(dir, fakeSafeStorage()).read(), {
      ark: 'ark-fixture',
    });
  });

  test('本机加密存储不可用时不落盘', async () => {
    const dir = directory();
    const secrets = createSecrets(dir, fakeSafeStorage(false));
    assert.throws(() => secrets.write('openai', 'sk-openai-fixture'), /本机加密存储不可用/);
    assert.deepStrictEqual(await secrets.read(), {});
    assert.strictEqual(fs.existsSync(path.join(dir, 'api-keys.data')), false);
  });

  test('拒绝未知供应商和含空白的 Key', () => {
    const secrets = createSecrets(directory(), fakeSafeStorage());
    assert.throws(() => secrets.write('other', 'key'), TypeError);
    assert.throws(() => secrets.write('openai', 'has space'), TypeError);
  });
});

test('Mac 启动空配置或清理未保存项时不访问系统钥匙串', async () => {
  const dir = directory();
  const store = fakeSafeStorage();
  let checks = 0;
  store.isEncryptionAvailable = () => {
    checks++;
    return false;
  };
  const secrets = createSecrets(dir, store, 'darwin');
  assert.strictEqual(await secrets.available(), true);
  assert.deepStrictEqual(await secrets.read(), {});
  await secrets.write('frameout-account', null);
  assert.strictEqual(checks, 0);
  assert.throws(() => secrets.write('ark', 'fixture'), /本机加密存储不可用/);
  assert.ok(checks > 0);
  assert.strictEqual(fs.existsSync(path.join(dir, 'api-keys.data')), false);
});

test('已有文件或 Windows 仍使用实际加密可用性', async () => {
  const dir = directory();
  assert.strictEqual(await createSecrets(dir, fakeSafeStorage(false), 'win32').available(), false);
  const secrets = createSecrets(dir, fakeSafeStorage(), 'darwin');
  await secrets.write('ark', 'fixture');
  const locked = createSecrets(dir, fakeSafeStorage(false), 'darwin');
  assert.strictEqual(await locked.available(), false);
  assert.deepStrictEqual(await locked.read(), {});
  await assert.rejects(locked.write('ark', null), /本机加密存储不可用/);
  assert.deepStrictEqual(await secrets.read(), { ark: 'fixture' });
});

test('旧凭据内容损坏或无法解密时，写入和删除均不覆盖原件', async () => {
  const dir = directory();
  const file = path.join(dir, 'api-keys.data');
  fs.mkdirSync(dir);
  const store = fakeSafeStorage();
  const secrets = createSecrets(dir, store, 'darwin');
  for (const raw of [
    Buffer.alloc(0),
    Buffer.from('invalid'),
    store.encryptString('[]'),
    store.encryptString('{"ark":42}'),
    store.encryptString('{"unknown":"fixture"}'),
  ]) {
    fs.writeFileSync(file, raw);
    await assert.rejects(secrets.write('ark', 'fixture'), /读取/);
    await assert.rejects(secrets.write('ark', null), /读取/);
    assert.deepStrictEqual(fs.readFileSync(file), raw);
  }
});

test('首次保存与取消记住按操作顺序执行', async () => {
  const dir = directory();
  const secrets = createSecrets(dir, fakeSafeStorage(), 'darwin');
  await Promise.all([secrets.write('ark', 'fixture'), secrets.write('ark', null)]);
  assert.deepStrictEqual(await secrets.read(), {});
});
