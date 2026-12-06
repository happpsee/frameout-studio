// 存入世界观: keeps a card's picture in a world, as a new character, prop, scene or style, or as a
// new look of one it already has, and puts it in this part's cast when the part is of that world.
import { useState } from 'react';
import { msg } from '../../i18n';
import type { Card, ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { cardBlob } from '../canvas/assets/shelf';
import { useWorldLibrary } from './useWorldLibrary';
import {
  addLook,
  ASSET_KINDS,
  createAsset,
  createWorld,
  kindLabel,
  setLookImage,
  SHEET_VIEWS,
  type AssetKind,
} from './world-library';

type Props = {
  card: Card;
  project: ProjectState;
  update: UpdateProject;
  toast: (message: string) => void;
  onClose: () => void;
};

export default function SaveToWorld({ card, project, update, toast, onClose }: Props) {
  const library = useWorldLibrary();
  const worlds = library?.worlds ?? [];
  const [worldId, setWorldId] = useState(project.world?.id ?? worlds[0]?.id ?? '');
  const [worldName, setWorldName] = useState('');
  const [kind, setKind] = useState<AssetKind>(card.role ?? 'character');
  const [target, setTarget] = useState('');
  const [name, setName] = useState(card.name.slice(0, 20));
  const [saving, setSaving] = useState(false);
  const existing = (library?.assets ?? []).filter(
    asset => asset.worldId === worldId && asset.kind === kind,
  );
  async function save() {
    setSaving(true);
    try {
      const picture = await cardBlob(card);
      const world = worldId ? worldId : (await createWorld(worldName)).id;
      let assetId = target;
      let lookId: string;
      if (target) {
        const look = await addLook(target, name);
        await setLookImage(target, look.id, kind === 'character' ? SHEET_VIEWS[0] : '', picture);
        lookId = look.id;
      } else {
        const asset = await createAsset(world, kind, name, picture);
        assetId = asset.id;
        lookId = asset.looks[0].id;
      }
      // A part of no world joins this one; a part of another world keeps its world and cast.
      const joins = !project.world || project.world.id === world;
      if (joins)
        update(draft => {
          draft.world ??= { id: world, cast: [] };
          draft.world.cast = [
            ...draft.world.cast.filter(entry => entry.assetId !== assetId),
            { assetId, lookId },
          ];
        });
      toast(
        joins
          ? msg('已存入世界观，并加进本集演员表', 'Saved to the world and added to this cast')
          : msg(
              '已存入世界观；这一集属于另一个世界观，演员表没有变',
              'Saved to the world. This part belongs to another world, so its cast is unchanged.',
            ),
      );
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : msg('没能存入世界观', 'Could not save'));
      setSaving(false);
    }
  }
  return (
    <div className="fo-save-world" role="dialog" aria-label={msg('存入世界观', 'Save to a world')}>
      <header>
        <strong>{msg('存入世界观', 'Save to a world')}</strong>
        <button type="button" aria-label={msg('关闭', 'Close')} onClick={onClose}>
          <Icon name="x" />
        </button>
      </header>
      <label>
        <span>{msg('世界观', 'World')}</span>
        <select
          value={worldId}
          onChange={event => {
            setWorldId(event.target.value);
            setTarget('');
          }}
        >
          {worlds.map(world => (
            <option key={world.id} value={world.id}>
              {world.name}
            </option>
          ))}
          <option value="">{msg('新建世界观…', 'New world…')}</option>
        </select>
      </label>
      {!worldId && (
        <label>
          <span>{msg('新世界观的名字', 'Name of the new world')}</span>
          <input value={worldName} onChange={event => setWorldName(event.target.value)} />
        </label>
      )}
      <label>
        <span>{msg('存为', 'Save as')}</span>
        <select
          value={kind}
          onChange={event => {
            setKind(event.target.value as AssetKind);
            setTarget('');
          }}
        >
          {ASSET_KINDS.map(item => (
            <option key={item} value={item}>
              {kindLabel(item)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{msg('新的，或者已有的再加一个造型', 'New, or a new look of one you have')}</span>
        <select value={target} onChange={event => setTarget(event.target.value)}>
          <option value="">
            {msg(`新${kindLabel(kind)}`, `New ${kindLabel(kind).toLowerCase()}`)}
          </option>
          {existing.map(asset => (
            <option key={asset.id} value={asset.id}>
              {msg(`${asset.name} 的新造型`, `New look of ${asset.name}`)}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span>{target ? msg('造型名', 'Look name') : msg('名字', 'Name')}</span>
        <input value={name} onChange={event => setName(event.target.value)} />
      </label>
      <button
        type="button"
        className="fo-save-world-confirm"
        disabled={saving || !name.trim() || (!worldId && !worldName.trim())}
        onClick={() => void save()}
      >
        {msg('存入', 'Save')}
      </button>
    </div>
  );
}
