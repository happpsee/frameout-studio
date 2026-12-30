// 存入世界观: keeps a card's picture in a world, as a new character, prop, scene or style, or as a
// new look of one it already has, and puts it in this part's cast when the part is of that world.
import { useEffect, useId, useState } from 'react';
import { msg } from '../../i18n';
import type { Card, ProjectState, UpdateProject } from '../../types';
import Icon from '../../ui/Icon';
import { cardBlob } from '../canvas/assets/shelf';
import { savePicture } from './world-media';
import { useWorldLibrary } from './useWorldLibrary';
import {
  ASSET_KINDS,
  createAsset,
  createWorld,
  editLibrary,
  kindLabel,
  loadLibrary,
  newLook,
  SHEET_VIEWS,
  type AssetKind,
  type WorldLibrary,
} from './world-library';

type Props = {
  card: Card;
  project: ProjectState;
  update: UpdateProject;
  toast: (message: string) => void;
  onClose: () => void;
};

export default function SaveToWorld(props: Props) {
  const library = useWorldLibrary();
  return (
    <div className="fo-save-world" role="dialog" aria-label={msg('存入世界观', 'Save to a world')}>
      <header>
        <strong>{msg('存入世界观', 'Save to a world')}</strong>
        <button
          type="button"
          className="fo-icon-button"
          aria-label={msg('关闭', 'Close')}
          onClick={props.onClose}
        >
          <Icon name="x" />
        </button>
      </header>
      {library?.damaged ? (
        <span role="alert">
          {msg(
            '世界观文件损坏。请先在项目大厅的「世界观」页下载原文件并恢复备份。',
            'World library damaged. Open Worlds in the project lobby to download the original file and restore a backup.',
          )}
        </span>
      ) : library ? (
        <DestinationForm {...props} library={library} />
      ) : (
        <LoadingWorlds />
      )}
    </div>
  );
}

function LoadingWorlds() {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    // Share the read started by useWorldLibrary. Only retry on explicit request.
    if (!failed) void loadLibrary().catch(() => setFailed(true));
  }, [failed]);
  if (!failed) return <span role="status">{msg('正在加载世界观…', 'Loading worlds…')}</span>;
  return (
    <>
      <span role="alert">
        {msg('无法读取世界观，请重试。', 'Could not load your worlds. Try again.')}
      </span>
      <button type="button" className="fo-primary-button" onClick={() => setFailed(false)}>
        {msg('重试', 'Retry')}
      </button>
    </>
  );
}

/** Never leave a blank look if the picture fails or the selected asset changes mid-save. */
async function saveNewLook(
  worldId: string,
  assetId: string,
  kind: AssetKind,
  name: string,
  picture: Blob,
) {
  const look = newLook(name);
  await savePicture(picture, mediaId => {
    look.images.push({ mediaId, view: kind === 'character' ? SHEET_VIEWS[0] : '' });
    return editLibrary(draft => {
      const asset = draft.assets.find(item => item.id === assetId);
      if (
        !draft.worlds.some(world => world.id === worldId) ||
        !asset ||
        asset.worldId !== worldId ||
        asset.kind !== kind
      )
        throw new Error(
          msg('存入位置已变更，请重新选择。', 'The destination changed. Choose it again.'),
        );
      asset.looks.push(look);
    });
  });
  return look.id;
}

// Choose an initial destination only after the first read. Later library updates must not
// silently redirect an in-progress save to the first remaining world or asset.
function DestinationForm({
  card,
  project,
  update,
  toast,
  onClose,
  library,
}: Props & { library: WorldLibrary }) {
  const { worlds, assets } = library;
  const [worldId, setWorldId] = useState(project.world?.id ?? worlds[0]?.id ?? '');
  const [worldName, setWorldName] = useState('');
  const [kind, setKind] = useState<AssetKind>(card.role ?? 'character');
  const [target, setTarget] = useState('');
  const [name, setName] = useState(card.name.slice(0, 20));
  const [saving, setSaving] = useState(false);
  const existing = assets.filter(asset => asset.worldId === worldId && asset.kind === kind);
  const hintId = useId();
  const missingWorld = !!worldId && !worlds.some(world => world.id === worldId);
  const missingAsset = !!target && !existing.some(asset => asset.id === target);
  const disabled =
    saving || missingWorld || missingAsset || !name.trim() || (!worldId && !worldName.trim());
  async function save() {
    if (disabled) return;
    setSaving(true);
    try {
      const picture = await cardBlob(card);
      const world = worldId ? worldId : (await createWorld(worldName)).id;
      let assetId = target;
      let lookId: string;
      if (target) {
        lookId = await saveNewLook(world, target, kind, name, picture);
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
              '已存入所选世界观，本集演员表未更改',
              'Saved to the selected world. This part’s cast is unchanged.',
            ),
      );
      onClose();
    } catch (error) {
      toast(error instanceof Error ? error.message : msg('没能存入世界观', 'Could not save'));
      setSaving(false);
    }
  }
  return (
    <>
      <WorldPicker
        worlds={worlds}
        worldId={worldId}
        missingWorld={missingWorld}
        onChange={id => {
          setWorldId(id);
          setTarget('');
        }}
      />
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
        <select
          value={target}
          disabled={missingWorld}
          aria-describedby={!missingWorld && missingAsset ? hintId : undefined}
          onChange={event => setTarget(event.target.value)}
        >
          {missingAsset && (
            <option value={target} disabled>
              {msg('请重新选择资产', 'Choose an asset')}
            </option>
          )}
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
      {!missingWorld && missingAsset && (
        <small className="fo-save-world-hint" id={hintId} role="status">
          {msg(
            '未找到原资产。请重新选择或新建资产。',
            'The previous asset is unavailable. Choose another or create one.',
          )}
        </small>
      )}
      <label>
        <span>{target ? msg('造型名', 'Look name') : msg('名字', 'Name')}</span>
        <input value={name} onChange={event => setName(event.target.value)} />
      </label>
      <button
        type="button"
        className="fo-save-world-confirm"
        disabled={disabled}
        onClick={() => void save()}
      >
        {msg('存入', 'Save')}
      </button>
    </>
  );
}

function WorldPicker({
  worlds,
  worldId,
  missingWorld,
  onChange,
}: {
  worlds: WorldLibrary['worlds'];
  worldId: string;
  missingWorld: boolean;
  onChange: (id: string) => void;
}) {
  const hintId = useId();
  return (
    <>
      <label>
        <span>{msg('世界观', 'World')}</span>
        <select
          value={worldId}
          aria-describedby={missingWorld ? hintId : undefined}
          onChange={event => onChange(event.target.value)}
        >
          {missingWorld && (
            <option value={worldId} disabled>
              {msg('请选择或新建世界观', 'Choose or create a world')}
            </option>
          )}
          {worlds.map(world => (
            <option key={world.id} value={world.id}>
              {world.name}
            </option>
          ))}
          <option value="">{msg('新建世界观…', 'New world…')}</option>
        </select>
      </label>
      {missingWorld && (
        <small className="fo-save-world-hint" id={hintId} role="status">
          {msg(
            '未找到原世界观。请重新选择存入位置。',
            'The previous world is unavailable. Choose where to save.',
          )}
        </small>
      )}
    </>
  );
}
