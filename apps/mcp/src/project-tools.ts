// Tools that open projects and change them: lines, notes, consistency, the film and its sound.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AppError, call, download } from './app-client.ts';

type Reply = { content: { type: 'text'; text: string }[] };
type Safely = <A>(run: (args: A) => Promise<Reply>) => (args: A) => Promise<Reply>;
const text = (value: unknown): Reply => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

export const OPERATIONS = `每个操作是 { op, ... }：
- link { from, to }：从 from 连线到 to，to 成为 from 的参考；from 是文本时写 "note:<id>"，文本内容会加到 to 的提示词前面
- unlink { from, to }；rename_link { from, to, name }：线上的名字也是提示词里 @ 引用的名字
- move_card { cardId, x, y }；rename_card { cardId, name }；delete_cards { cardIds }
- add_note { text, title?, kind?: "text"|"script", x?, y? } → 返回 noteId；update_note { noteId, text?, title? }；delete_note { noteId }
- set_consistency { notes?, references? }：所有生成都会带上的统一设定文字和参考图卡片
- set_film { shots: [{ cardId, from?, seconds?, volume? }] }：按顺序整体替换成片；from 是从素材第几秒开始（默认 0），seconds 是这一镜播放几秒（0.1–15，默认播到素材结尾），volume 是这一镜原声音量（0–1，默认 1）
- trim_shot { shotId, from?, seconds?, hold? }：裁剪一个镜头，去掉开头就把 from 调大；不能超出素材长度，除非 hold: true（视频放完后定住最后一帧，用来让结尾停留一会儿）
- split_shot { shotId, at } → 返回新镜头的 shotId：在镜头内第 at 秒拆成两段，常用来删掉中间一段（拆两次，再用 set_film 去掉中间那段）
- cut_shot { shotId, start, end }：去掉镜头内第 start 到 end 秒（比如中间画面不动的一段），镜头变成前后两段，跟随镜头的声音留在各自画面上
- remove_shots { shotIds }：把这些镜头移出成片（卡片还在画布上），至少留一镜
- move_shot { shotId, index }：把镜头挪到成片第 index 个（从 1 数），声音跟着走；不要用 set_film 重排，那样会断开声音的跟随
- set_shot { shotId, volume?, fadeIn?, fadeOut? }：这一镜原声的音量（0 是静音，比如镜头自带的背景音乐和后配音乐打架时）；fadeIn、fadeOut 是从黑场淡入、淡出到黑场的秒数，画面和原声一起；片尾淡出就给最后一镜设 fadeOut
- add_sound { cardId, from, length, at, mode?: "replace"|"mix", volume?, follow? } → 返回 soundId：从视频或音频卡片取 from 秒起 length 秒的声音，放在成片第 at 秒；replace 替换镜头原声，mix 叠加；follow: true 让它跟着第 at 秒所在镜头的画面走（之后裁剪、挪动前面的镜头，它会一起移动，适合哈气、台词这种要对口型的声音）
- update_sound { soundId, from?, length?, at?, mode?, volume?, follow? }；remove_sound { soundId }
- get_project 里声音的 at 一律是成片里的秒数，follows 是它跟随的镜头 id
- set_music { cardId, volume?, fadeIn?, fadeOut?, from?, at?, align?: "start"|"end" }：把音频或视频卡片设为整部成片的背景音乐，自动铺满：比成片短就重复，长了在结尾截断并淡出；默认音量 0.3、淡出 1 秒、对齐开头；align: "end" 让音乐的结尾落在成片结尾；at 是成片第几秒进音乐（开场先留白时用）；音乐文件开头结尾常有静音，循环接缝处会空一下，能不循环就别循环；改设置也用它；remove_music：去掉背景音乐
- add_sound 的片段也可以带 fadeIn、fadeOut（秒）
- draft_subtitles {}：从成片各镜头提示词里的台词（写成 说：「…」 的）生成字幕草稿，时间按提示词估，导出后要对着声音核对再调
- add_subtitle { text, at, length?, follow? } → 返回 subtitleId：在成片第 at 秒加一条字幕，默认跟随那一刻的镜头画面；update_subtitle { subtitleId, text?, at?, length?, follow? }；remove_subtitle { subtitleId }
- 字幕导出时烧进画面，样式固定（白字黑边，画面下方居中）`;

export function registerProjectTools(server: McpServer, safely: Safely) {
  server.registerTool(
    'list_projects',
    {
      title: '列出项目',
      description: '列出帧外里的所有项目（id、标题、素材数、成片镜头数和时长、最后修改时间）。',
      annotations: { readOnlyHint: true },
    },
    safely(async () => text(await call('list_projects'))),
  );

  server.registerTool(
    'open_project',
    {
      title: '打开项目',
      description: '在帧外里打开一个项目，打开后其他工具都作用于它。项目 id 来自 list_projects。',
      inputSchema: { projectId: z.string() },
    },
    safely(async (args: { projectId: string }) => text(await call('open_project', args))),
  );

  server.registerTool(
    'edit_project',
    {
      title: '修改项目',
      description: `整批修改当前项目，要么全部生效、要么一处都不改，在界面上算一步，可以撤销。必须带上 get_project 返回的 version；项目在那之后被改过（包括用户自己改、或刚生成/导入了素材）会返回 VERSION_CONFLICT，重新 get_project 再改。
${OPERATIONS}`,
      inputSchema: {
        version: z.string().describe('get_project 返回的 version'),
        operations: z.array(z.object({ op: z.string() }).passthrough()),
      },
    },
    safely(async (args: { version: string; operations: unknown[] }) =>
      text(await call('edit_project', args)),
    ),
  );

  server.registerTool(
    'export_film',
    {
      title: '导出成片',
      description:
        '按成片顺序把镜头和音频轨导出成 MP4，写到本机（默认桌面）。在帧外里渲染，可能要一两分钟；完成后返回文件路径、大小和声音情况。',
      inputSchema: {
        ratio: z.enum(['9:16', '16:9', '1:1']).optional().describe('默认 9:16'),
        quality: z.enum(['720p', '1080p']).optional().describe('默认 1080p'),
        path: z
          .string()
          .optional()
          .describe('保存到哪里（绝对路径，.mp4）；不填存到桌面，用项目名命名'),
      },
    },
    safely(async (args: { ratio?: string; quality?: string; path?: string }) => {
      const started = (await call('export_film', { ratio: args.ratio, quality: args.quality })) as {
        exportId: string;
      };
      const deadline = Date.now() + 20 * 60_000;
      for (;;) {
        const run = (await call('export_status', { exportId: started.exportId })) as {
          status: string;
          error?: string;
          fileId?: string;
          fileName?: string;
          bytes?: number;
          sound?: string;
        };
        if (run.status === 'failed') throw new AppError('EXPORT_FAILED', run.error ?? '导出失败');
        if (run.status === 'done') {
          const target = args.path ?? path.join(os.homedir(), 'Desktop', run.fileName!);
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.writeFile(target, await download(run.fileId!), { flag: 'wx' }).catch(error => {
            if (error.code === 'EEXIST')
              throw new AppError('FILE_EXISTS', `已有同名文件：${target}，换个 path`);
            throw error;
          });
          return text({ path: target, bytes: run.bytes, sound: run.sound });
        }
        if (Date.now() > deadline) throw new AppError('EXPORT_TIMEOUT', '导出超过 20 分钟还没完成');
        await new Promise(resolve => setTimeout(resolve, 2000));
      }
    }),
  );
}
