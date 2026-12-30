import { EngineError } from '../engine/task.ts';
import type { RenderSpec, Source } from './spec.ts';

const key = (caller: string, source: Source) =>
  JSON.stringify([
    caller,
    'file' in source ? 'file' : 'task',
    'file' in source ? source.file : source.task,
  ]);
const busy = () =>
  new EngineError('RENDER_INPUT_IN_USE', '素材正在删除或被渲染占用，请等操作完成后重试');

/** Reserve the whole set before any file I/O. Unrelated renders and deletes can proceed. */
export class RenderInputs {
  readonly #jobs = new Map<string, Map<string, Source>>();
  readonly #deleting = new Map<string, Promise<void>>();

  reserve(id: string, caller: string, spec: RenderSpec) {
    const inputs = new Map<string, Source>();
    for (const { source } of [
      ...spec.clips,
      ...(spec.music ? [spec.music] : []),
      ...(spec.overlays ?? []),
    ]) {
      const name = key(caller, source);
      if (this.#deleting.has(name)) throw busy();
      inputs.set(name, source);
    }
    this.#jobs.set(id, inputs);
    return inputs.values();
  }

  release(id: string) {
    this.#jobs.delete(id);
  }

  async remove(caller: string, source: Source, remove: () => Promise<void>) {
    const name = key(caller, source);
    for (const inputs of this.#jobs.values()) if (inputs.has(name)) throw busy();
    const pending = this.#deleting.get(name);
    if (pending) return pending;
    const deletion = Promise.resolve()
      .then(remove)
      .finally(() => this.#deleting.delete(name));
    this.#deleting.set(name, deletion);
    return deletion;
  }
}
