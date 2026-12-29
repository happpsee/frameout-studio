# 豆包语音 2.0 验证

在仓库根目录执行 `pnpm --filter @frameout/server exec vitest run src/voice-verification.test.ts`。默认仅用本地模拟响应，安装 FFmpeg 后会把本地生成的 MP3 从帧中间切开，经过真实 HTTP 路由拼接，并解码成 PCM。还会检验错误提示、截断和密钥脱敏。

真实验证会向火山引擎发送一句「你好，帧外。」并可能计费。先确认允许这笔费用、已开通云舟 2.0 音色，且已通过安全方式将密钥注入临时环境变量 `FRAMEOUT_VERIFY_VOICE_KEY`。切勿将密钥写入命令行、仓库或工单。

```sh
FRAMEOUT_VERIFY_TTS=one-paid-line pnpm --filter @frameout/server exec vitest run src/voice-verification.test.ts -t 'one real Doubao'
```

真实用例在 CI 中跳过。它只发起一次合成，校验返回的 MP3 能解码，不保存音频。若没有明确结果，先查服务商用量，避免重复付费。无效密钥、余额不足和音色未授权的测试使用受控模拟响应，仍需在相应的已授权测试账号下确认真实报错。
