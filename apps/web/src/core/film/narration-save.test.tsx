import { Blob as NodeBlob, File as NodeFile } from 'node:buffer';
import { useRef, useState } from 'react';
import { produce } from 'immer';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ProjectState, UpdateProject } from '../../types';
import { setLocale } from '../../i18n';
import { useFileImport } from '../canvas/useFileImport';
import { initialState, serializeProject, restoreProject } from '../project/project';
import FilmDeliveryDialog from './FilmDeliveryDialog';
import { placeNarration } from './speech-media';

beforeEach(() => {
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('File', NodeFile);
  let next = 0;
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL() {
        return 'blob:take-' + ++next;
      }
      static override revokeObjectURL = vi.fn();
    },
  );
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  vi.stubGlobal(
    'OfflineAudioContext',
    class {
      async decodeAudioData() {
        return { duration: 2 };
      }
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale('zh-CN');
});

function fixture() {
  const write = vi
    .fn(async (_key: string, _data: ArrayBuffer) => {})
    .mockRejectedValueOnce(new Error('storage full'));
  const synthesize = vi.fn(async () => new Uint8Array([1, 2, 3]).buffer);
  vi.stubGlobal('frameoutDesktop', {
    storage: { write },
    speech: {
      capabilities: async () => ({
        voices: [{ name: 'Mei', locale: 'zh-CN' }],
        whisper: false,
        model: '',
      }),
      synthesize,
    },
  });
  let current = initialState();
  current.cards = [
    {
      id: 'video',
      name: '海岸',
      kind: 'video',
      x: 1,
      y: 1,
      duration: 4,
      mediaId: 'media-video',
      src: 'blob:video',
    },
    {
      id: 'old',
      name: '原旁白',
      kind: 'audio',
      x: 1,
      y: 2,
      duration: 3,
      mediaId: 'media-old',
      src: 'blob:old',
    },
  ];
  current.sequence = [{ id: 's', cardId: 'video', duration: 4 }];
  placeNarration(current, 'old', 3, 's');
  const toast = vi.fn();
  function Editor() {
    const projectRef = useRef(current);
    const [project, set] = useState(current);
    const update: UpdateProject = recipe => {
      current = projectRef.current = produce(projectRef.current, recipe);
      set(current);
    };
    const { importFiles, importNarration } = useFileImport({
      projectRef,
      viewportRef: useRef(null),
      update,
      toast,
    });
    return (
      <>
        <FilmDeliveryDialog
          project={project}
          update={update}
          onClose={vi.fn()}
          shotId="s"
          onImportNarration={importNarration}
        />
        <button
          onClick={() =>
            void importFiles([new File(['data'], 'source.wav', { type: 'audio/wav' })])
          }
        >
          Import file
        </button>
      </>
    );
  }
  render(<Editor />);
  return { write, synthesize, toast, project: () => current };
}

function microphone() {
  const getUserMedia = vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] }));
  vi.stubGlobal(
    'navigator',
    Object.assign(Object.create(navigator), { mediaDevices: { getUserMedia } }),
  );
  vi.stubGlobal(
    'MediaRecorder',
    class {
      stream: MediaStream;
      mimeType = 'audio/webm';
      state = 'inactive';
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      constructor(stream: MediaStream) {
        this.stream = stream;
      }
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable({ data: new Blob(['take'], { type: this.mimeType }) });
        this.onstop();
      }
    },
  );
  return getUserMedia;
}

const tracks = (project: ProjectState) =>
  project.sounds?.filter(s => s.narration).map(s => s.cardId) ?? [];
const reopen = (project: ProjectState) =>
  restoreProject(JSON.parse(JSON.stringify(serializeProject(project))));
const click = async (name: string) => fireEvent.click(await screen.findByRole('button', { name }));

it.each(['microphone', 'synthesis'])(
  'keeps a failed %s take and existing soundtrack until retry succeeds',
  async source => {
    const mic = source === 'microphone';
    const getUserMedia = mic ? microphone() : undefined;
    setLocale(mic ? 'zh-CN' : 'en');
    const { write, toast, synthesize, project } = fixture();
    const before = project();
    await click(mic ? '镜头旁白' : 'Narration');
    if (mic) {
      await click('用麦克风录旁白');
      await click('停止录音');
    } else {
      fireEvent.change(await screen.findByLabelText('Script'), {
        target: { value: 'Morning light' },
      });
      await click('Generate narration');
    }
    const audio = await screen.findByLabelText(mic ? '试听旁白' : 'Preview narration');
    const url = audio.getAttribute('src');
    const use = mic ? '使用此版旁白' : 'Use this take';
    await click(use);
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain(
        mic ? '旁白未能保存' : 'Could not save narration',
      ),
    );
    expect(write).toHaveBeenCalledOnce();
    expect(project()).toBe(before);
    expect(tracks(reopen(project()))).toEqual(['old']);
    expect(audio.isConnected).toBe(true);
    expect(audio.getAttribute('src')).toBe(url);
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).not.toHaveBeenCalledWith(url);
    expect(toast).not.toHaveBeenCalled();
    await click(use);
    await screen.findByText(mic ? '旁白已放入镜头音轨' : 'Narration added to the shot.');
    expect(mic ? getUserMedia : synthesize).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][1]).toEqual(write.mock.calls[0][1]);
    // The success message is committed before React runs the preview effect's cleanup.
    expect(audio.isConnected).toBe(false);
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith(url));
    const saved = reopen(project());
    expect(saved.cards).toHaveLength(3);
    expect(saved.cards.at(-1)?.mediaId).toBe(write.mock.calls[1][0]);
    expect(tracks(saved)).toEqual([saved.cards.at(-1)?.id]);
  },
);

it('still allows ordinary imported files to remain available for the session', async () => {
  const { write, toast, project } = fixture();
  await click('Import file');
  await waitFor(() => expect(project().cards).toHaveLength(3));
  expect(write).toHaveBeenCalledOnce();
  expect(toast).toHaveBeenCalledOnce();
  expect(project().cards.at(-1)?.sessionOnly).toBe(true);
  expect(tracks(reopen(project()))).toEqual(['old']);
});
