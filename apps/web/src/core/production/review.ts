import { directionLabels } from '../storyboard/shot-directions';
import { blankBook, saveScriptVersion, type BoardShot, type Script } from './book';
import type { ProjectState } from '../../types';

type ShotKey = Exclude<keyof BoardShot, 'id'>;
export type ScriptField =
  | { kind: 'source' }
  | { kind: 'target' }
  | { kind: 'episode'; episodeId: string; key: 'title' | 'order' }
  | { kind: 'shot'; episodeId: string; shotId: string; key: ShotKey | 'order' };
type Change = { field: string; previous: string; next: string; location?: ScriptField };
const FIELDS: Record<ShotKey, string> = {
  action: '画面',
  ...directionLabels,
  ambience: '环境声',
  speaker: '说话人',
  dialogue: '对白',
  seconds: '时长',
  productId: '关联商品',
};
export function compareScripts(
  old: Script,
  current: Script,
  productName: (id: string) => string = id => id,
): Change[] {
  const changes: Change[] = [];
  const compare = (
    field: string,
    a: unknown,
    b: unknown,
    location?: ScriptField,
    display = (v: unknown) => String(v ?? ''),
  ) => {
    if (a !== b) changes.push({ field, previous: display(a), next: display(b), location });
  };
  compare('原稿', old.source, current.source, { kind: 'source' });
  compare('目标单集秒数', old.target, current.target, { kind: 'target' });
  // Match stable identities so edits and moves can be distinguished.
  const previous = new Map(old.episodes.map((ep, i) => [ep.id, { ep, i }]));
  const next = new Map(current.episodes.map((ep, i) => [ep.id, { ep, i }]));
  for (const id of new Set([...previous.keys(), ...next.keys()])) {
    const a = previous.get(id);
    const b = next.get(id);
    const title = (b?.ep ?? a!.ep).title;
    compare(title + ' · 集次', a && a.i + 1, b && b.i + 1, {
      kind: 'episode',
      episodeId: id,
      key: 'order',
    });
    compare(
      title + ' · 集名',
      a?.ep.title,
      b?.ep.title,
      a && b && { kind: 'episode', episodeId: id, key: 'title' },
    );
    const before = new Map(a?.ep.shots.map((s, i) => [s.id, { s, i }]));
    const after = new Map(b?.ep.shots.map((s, i) => [s.id, { s, i }]));
    for (const sid of new Set([...before.keys(), ...after.keys()])) {
      const left = before.get(sid);
      const right = after.get(sid);
      const label = title + ' · 镜头 ' + ((right ?? left)!.i + 1) + ' · ';
      const path = { kind: 'shot' as const, episodeId: id, shotId: sid };
      compare(
        label + '顺序',
        left && left.i + 1,
        right && right.i + 1,
        a && b && { ...path, key: 'order' },
      );
      for (const key of Object.keys(FIELDS) as ShotKey[]) {
        const display =
          key === 'productId' ? (v: unknown) => (v ? productName(String(v)) : '') : undefined;
        compare(
          label + FIELDS[key],
          left?.s[key] ?? '',
          right?.s[key] ?? '',
          left && right && { ...path, key },
          display,
        );
      }
    }
  }
  return changes;
}

// A row's order also represents whether the episode/shot existed. For an existing entry,
// move the working copy; its own edits should survive a reorder.
function restoreOrder<T extends { id: string }>(current: T[], saved: T[], id: string) {
  const at = current.findIndex(x => x.id === id);
  const from = saved.findIndex(x => x.id === id);
  const entry = at < 0 ? undefined : current.splice(at, 1)[0];
  if (from >= 0) current.splice(Math.min(from, current.length), 0, entry ?? saved[from]);
}
export function restoreScriptField(current: Script, saved: Script, field: ScriptField) {
  if (field.kind === 'source') {
    current.source = saved.source;
    return;
  }
  if (field.kind === 'target') {
    current.target = saved.target;
    return;
  }
  const episode = current.episodes.find(ep => ep.id === field.episodeId);
  const old = saved.episodes.find(ep => ep.id === field.episodeId);
  if (field.kind === 'episode') {
    if (field.key === 'order') restoreOrder(current.episodes, saved.episodes, field.episodeId);
    else if (episode && old) episode.title = old.title;
    return;
  }
  if (!episode || !old) return;
  if (field.key === 'order') {
    restoreOrder(episode.shots, old.shots, field.shotId);
    return;
  }
  const shot = episode.shots.find(s => s.id === field.shotId);
  const previous = old.shots.find(s => s.id === field.shotId);
  if (!shot || !previous) return;
  if (field.key === 'seconds') shot.seconds = previous.seconds;
  else shot[field.key] = previous[field.key];
}

export function restoreFromVersion(project: ProjectState, id: string, field?: ScriptField) {
  const version = project.scriptVersions?.find(v => v.id === id);
  if (!version) return;
  const book = (project.production ??= blankBook());
  if (field) {
    restoreScriptField(book.script, version.script, field);
    return;
  }
  project.scriptVersions = saveScriptVersion(
    project.scriptVersions ?? [],
    '恢复前的剧本',
    book.script,
  );
  book.script = version.script;
}
