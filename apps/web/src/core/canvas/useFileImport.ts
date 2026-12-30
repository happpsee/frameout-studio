import { msg } from '../../i18n';
import { editorText as t } from '../editor-text';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { Card, ProjectState, UpdateProject } from '../../types';
import { isDesktop } from '../../platform';
import { DesktopMediaTooLargeError, putMedia } from '../project/media-store';
import { uid } from '../project/project';
import { CARD_CENTER } from './canvas-camera';

// A new take has no original on disk. Its caller keeps the preview until storage succeeds.
export type ImportNarration = (file: File) => Promise<string | undefined>;
type ImportRequest =
  | { files: FileList | File[]; point?: { x: number; y: number }; requireSaved?: false }
  | { files: [File]; point?: never; requireSaved: true };

/**
 * Turns uploaded, pasted or dropped image, video and sound files into cards on the canvas.
 * `pendingImports` holds the imports still saving their media, so closing can wait for them.
 */
export function useFileImport({
  projectRef,
  viewportRef,
  update,
  toast,
}: {
  projectRef: RefObject<ProjectState>;
  viewportRef: RefObject<HTMLElement | null>;
  update: UpdateProject;
  toast: (message: string) => void;
}) {
  // Object URLs for imported files, revoked on unmount.
  const uploadedURLs = useRef(new Set<string>());
  const mounted = useRef(true);
  const pendingImports = useRef(new Set<Promise<unknown>>());
  useEffect(() => {
    mounted.current = true;
    const urls = uploadedURLs.current;
    return () => {
      mounted.current = false;
      urls.forEach(url => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);
  const readFiles = useCallback(
    /** Resolves to the new cards' ids; none when nothing was imported. */
    async ({ files, point, requireSaved }: ImportRequest): Promise<string[]> => {
      const valid = [...files].filter(file => /^(image|video|audio)\//.test(file.type));
      if (!valid.length) {
        toast(msg('请选择图片、视频或音频文件', 'Choose an image, video or audio file.'));
        return [];
      }
      const cards: Card[] = [];
      const camera = projectRef.current.camera;
      const rect = viewportRef.current?.getBoundingClientRect();
      const origin = point ?? {
        x: ((rect?.width ?? 1000) / 2 - camera.x) / camera.zoom - CARD_CENTER.x,
        y: ((rect?.height ?? 600) / 2 - camera.y) / camera.zoom - CARD_CENTER.y,
      };
      // Repeated pastes or uploads without a drop point must not hide earlier cards underneath.
      if (!point)
        while (
          projectRef.current.cards.some(
            card => Math.abs(card.x - origin.x) < 8 && Math.abs(card.y - origin.y) < 8,
          )
        ) {
          origin.x += 35;
          origin.y += 35;
        }
      for (const [index, file] of valid.entries()) {
        // A copy in memory: a URL made from the picked file breaks once that file is moved or deleted.
        const src = URL.createObjectURL(new Blob([await file.arrayBuffer()], { type: file.type }));
        uploadedURLs.current.add(src);
        const card: Card = {
          id: uid(),
          x: origin.x + index * 35,
          y: origin.y + index * 35,
          name: file.name.replace(/\.[^.]+$/, ''),
          kind: file.type.startsWith('video/')
            ? 'video'
            : file.type.startsWith('audio/')
              ? 'audio'
              : 'image',
          src,
          tone: 'normal',
          label: '本地素材',
          mimeType: file.type,
        };
        try {
          card.mediaId = await putMedia(file);
        } catch (error) {
          if (requireSaved) {
            URL.revokeObjectURL(src);
            uploadedURLs.current.delete(src);
            if (error instanceof DesktopMediaTooLargeError) throw error;
            return [];
          }
          card.sessionOnly = true;
          if (error instanceof DesktopMediaTooLargeError)
            toast(
              msg(
                `${error.message}，请压缩后重新导入`,
                `${error.message}. Compress the file and import it again.`,
              ),
            );
          else
            toast(
              isDesktop()
                ? t('素材未能保存到本机，请保留原文件')
                : t('浏览器未能保存此文件，刷新前请保留原文件'),
            );
        }
        cards.push(card);
      }
      if (!mounted.current) {
        cards.forEach(card => {
          URL.revokeObjectURL(card.src);
          uploadedURLs.current.delete(card.src);
        });
        return [];
      }
      update(draft => {
        draft.cards.push(...cards);
        draft.selected = cards.at(-1)!.id;
      });
      return cards.map(card => card.id);
    },
    [projectRef, viewportRef, update, toast],
  );
  const track = useCallback(
    (request: ImportRequest) => {
      const operation = readFiles(request);
      pendingImports.current.add(operation);
      const clear = () => {
        pendingImports.current.delete(operation);
      };
      void operation.then(clear, clear);
      return operation;
    },
    [readFiles],
  );
  const importFiles = useCallback(
    (files: FileList | File[], point?: { x: number; y: number }) => track({ files, point }),
    [track],
  );
  const importNarration = useCallback<ImportNarration>(
    async file => (await track({ files: [file], requireSaved: true }))[0],
    [track],
  );
  return { importFiles, importNarration, pendingImports };
}
