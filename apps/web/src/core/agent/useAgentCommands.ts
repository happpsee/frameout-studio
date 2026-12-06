import { msg } from '../../i18n';
import { useEffect, useRef, type RefObject } from 'react';
import type { AIConfig, ProjectState, UpdateProject } from '../../types';
import { STEP_X } from '../canvas/canvas-layout';
import { extractAudioCard, filmToCard, trimVideoCard } from '../canvas/derived-cards';
import { AgentCommandError, setAgentHandler } from './agent-bridge';
import { frameFile, viewCard } from './media-view';
import { checkVideo } from './video-check';
import { projectSummary } from './project-summary';
import { loadLibrary, type WorldLibrary } from '../world/world-library';
import { applyOperations, projectVersion } from './edit-project';
import { exportStatus, startExport } from './export-command';
import { cardStatus, generateImage, generateVideo, type GenerateDeps } from './generate-commands';

type Options = {
  /** Only the project in front takes commands. */
  active: boolean;
  projectId: string;
  projectRef: RefObject<ProjectState>;
  update: UpdateProject;
  importFiles: (files: File[], point?: { x: number; y: number }) => Promise<string[]>;
  toast: (message: string) => void;
  /** The desktop task engine; null on the web. */
  engine: GenerateDeps['engine'];
  /** The settings the composer uses now, key included. */
  config: () => AIConfig;
};

const number = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

/**
 * What an agent can do in the open project (step 1: read it, look at cards, bring media in).
 * Each command is answered with plain data the agent can use in its next call.
 */
export function useAgentCommands(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!options.active) return;
    const card = (id: unknown) => {
      const found = latest.current.projectRef.current.cards.find(item => item.id === id);
      if (!found)
        throw new AgentCommandError(
          'NO_CARD',
          msg(
            `没有这张卡片：${String(id)}，先用 get_project 查 id`,
            `Card ${String(id)} was not found. Use get_project to look up its ID.`,
          ),
        );
      return found;
    };
    return setAgentHandler(async (name, args) => {
      const { projectRef, update, importFiles, toast, engine, config } = latest.current;
      const deps = () => ({ project: projectRef.current, engine, config: config(), toast });
      switch (name) {
        case 'generate_image':
          return generateImage(deps(), args);
        case 'generate_video':
          return generateVideo(deps(), args);
        case 'export_film':
          return startExport(projectRef.current, args);
        case 'export_status':
          return exportStatus(args.exportId);
        case 'card_status':
          return cardStatus(projectRef.current, args.cardId);
        case 'get_project':
          return versionedSummary(projectRef.current, await loadLibrary().catch(() => undefined));
        case 'edit_project': {
          const version = projectVersion(projectRef.current);
          if (args.version !== version)
            throw new AgentCommandError(
              'VERSION_CONFLICT',
              msg(
                `项目在你读取之后改过了（现在的版本是 ${version}），请先 get_project 重新读取再改`,
                `The project changed (current version ${version}). Call get_project before editing it.`,
              ),
            );
          const { draft, results } = applyOperations(projectRef.current, args.operations);
          // One undo step for the whole batch.
          update(target => {
            target.cards = draft.cards;
            target.notes = draft.notes;
            target.sequence = draft.sequence;
            target.sounds = draft.sounds;
            target.consistency = draft.consistency;
            // Optional parts are copied absent too: an edit may have taken them away.
            target.music = draft.music;
            target.subtitles = draft.subtitles;
            target.discardedCost = draft.discardedCost;
          });
          toast(
            msg(
              `Claude 修改了项目（${results.length} 处）`,
              `Claude updated the project (${results.length} edits).`,
            ),
          );
          return { version: projectVersion(draft), results };
        }
        case 'view_card':
          return viewCard(card(args.cardId), {
            from: number(args.from),
            to: number(args.to),
            frames: number(args.frames),
          });
        case 'check_video':
          return checkVideo(card(args.cardId));
        case 'import_media': {
          const response = await fetch(`/api/agent/bridge/files/${String(args.fileId)}`);
          if (!response.ok)
            throw new AgentCommandError(
              'NO_FILE',
              msg('文件已过期，请重新导入', 'This file expired. Import it again.'),
            );
          const blob = await response.blob();
          const file = new File([blob], String(args.name || msg('素材', 'Media')), {
            type: blob.type,
          });
          const x = number(args.x);
          const y = number(args.y);
          const ids = await importFiles(
            [file],
            x !== undefined && y !== undefined ? { x, y } : undefined,
          );
          if (!ids.length)
            throw new AgentCommandError('UNSUPPORTED_FILE', '只能导入图片、视频或音频');
          toast(msg(`Claude 导入了「${file.name}」`, `Claude imported “${file.name}”.`));
          return { cardId: ids[0] };
        }
        case 'extract_audio': {
          const source = card(args.cardId);
          const id = await extractAudioCard(source, {
            project: projectRef.current,
            importFiles,
            update,
          }).catch(error => {
            throw new AgentCommandError('FAILED', error instanceof Error ? error.message : '');
          });
          toast(`Claude 提取了「${source.name}」的音频`);
          return { cardId: id };
        }
        case 'trim_video': {
          const source = card(args.cardId);
          const id = await trimVideoCard(
            source,
            { start: number(args.start) ?? 0, end: number(args.end) ?? source.duration ?? 0 },
            { project: projectRef.current, importFiles, update },
          ).catch(error => {
            throw new AgentCommandError('FAILED', error instanceof Error ? error.message : '');
          });
          toast(`Claude 从「${source.name}」剪了一段`);
          return { cardId: id };
        }
        case 'film_to_card': {
          const id = await filmToCard({ project: projectRef.current, importFiles, update }).catch(
            error => {
              throw new AgentCommandError('FAILED', error instanceof Error ? error.message : '');
            },
          );
          toast('Claude 把成片放回了画布');
          return { cardId: id };
        }
        case 'extract_frame': {
          const source = card(args.cardId);
          const file = await frameFile(source, number(args.seconds) ?? 0);
          const [id] = await importFiles([file], { x: source.x + STEP_X, y: source.y });
          if (!id)
            throw new AgentCommandError('FAILED', msg('取帧失败', 'Could not extract the frame.'));
          toast(
            msg(
              `Claude 从「${source.name}」取了一帧`,
              `Claude extracted a frame from “${source.name}”.`,
            ),
          );
          return { cardId: id, name: file.name };
        }
        default:
          throw new AgentCommandError(
            'UNKNOWN_COMMAND',
            msg(`帧外还不支持「${name}」，请更新帧外`, `Update FRAMEOUT to use “${name}”.`),
          );
      }
    }, options.projectId);
  }, [options.active, options.projectId]);
}

function versionedSummary(project: ProjectState, library?: WorldLibrary) {
  return { version: projectVersion(project), ...projectSummary(project, library) };
}
