// One asset of a world: its names, its looks with their pictures, what is written about it, and
// where it appears. Replacing a picture that shots were made with says which shots first.
import { useRef, useState } from 'react';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import {
  addLook,
  ASSET_KINDS,
  kindLabel,
  removeAsset,
  setLookImage,
  SHEET_VIEWS,
  updateAsset,
  updateLook,
  type AssetKind,
  type AssetLook,
  type WorldAsset,
  attempt,
} from './world-library';
import { assetUsage, type WorldProject } from './world-projects';
import { useMediaUrl } from './useMediaUrl';
import SheetButton from './SheetButton';
import PublishToTeam from '../team/PublishToTeam';
import { TeamPinned } from '../team/TeamVersionDialog';
import { VoicePicker } from '../voice/VoiceParts';
import { initialConfig } from '../../shell/settings/preferences';
import { directorModel } from '../director/director-brain';

const viewName = (view: string) =>
  ({ 正面: msg('正面', 'Front'), 侧面: msg('侧面', 'Side'), 背面: msg('背面', 'Back') })[view] ??
  msg('其他', 'Other');

function Slot({ mediaId, view, onPick }: { mediaId?: string; view: string; onPick: () => void }) {
  const url = useMediaUrl(mediaId);
  return (
    <button type="button" className="fo-world-slot" onClick={onPick}>
      {url ? <img src={url} alt="" /> : <Icon name="upload" />}
      <span className="fo-world-slot-label">
        {url ? viewName(view) : msg(`上传${viewName(view)}`, `Add ${viewName(view)}`)}
      </span>
    </button>
  );
}

/** The sheet of one look: front, side and back, then one more for any other picture. */
function LookSheet(props: {
  asset: WorldAsset;
  look: AssetLook;
  affected: number;
  shots: string[];
}) {
  const { asset, look, affected } = props;
  const input = useRef<HTMLInputElement>(null);
  const [view, setView] = useState('');
  const [pending, setPending] = useState<{ view: string; file: File } | null>(null);
  const others = look.images.filter(image => !SHEET_VIEWS.includes(image.view));
  const put = (target: string, file: File) =>
    attempt(setLookImage(asset.id, look.id, target, file).then(() => setPending(null)));
  // The project list has no generation box: the settings saved on this computer are used.
  const [config] = useState(initialConfig);
  return (
    <>
      <SheetButton asset={asset} look={look} config={config} model={directorModel(config, {})} />
      <div className="fo-world-sheet">
        {[...SHEET_VIEWS, ''].map(target => (
          <Slot
            key={target || 'other'}
            view={target}
            mediaId={
              target
                ? look.images.find(image => image.view === target)?.mediaId
                : others.at(-1)?.mediaId
            }
            onPick={() => {
              setView(target);
              input.current?.click();
            }}
          />
        ))}
      </div>
      <input
        ref={input}
        type="file"
        accept="image/*"
        hidden
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (!file) return;
          const replacing = view && look.images.some(image => image.view === view);
          if (replacing && affected) setPending({ view, file });
          else put(view, file);
        }}
      />
      {pending && (
        <div role="alert" className="fo-world-impact">
          <p>
            {msg(
              `已有 ${affected} 个镜头用这个造型生成过：${props.shots.join('、')}。换图后它们不会变，以后新生成的镜头会用新图。`,
              `${affected} shots were made with this look: ${props.shots.join(', ')}. They stay as they are; new shots will use the new picture.`,
            )}
          </p>
          <button type="button" onClick={() => setPending(null)}>
            {msg('先不换', 'Keep the old one')}
          </button>
          <button
            type="button"
            className="is-primary"
            onClick={() => put(pending.view, pending.file)}
          >
            {msg('换成新图', 'Use the new picture')}
          </button>
        </div>
      )}
    </>
  );
}

const field = (value: string, save: (value: string) => void) => ({
  defaultValue: value,
  onBlur: (event: { target: { value: string } }) =>
    event.target.value !== value && save(event.target.value),
});

export default function AssetDetail({
  asset,
  projects,
  onRemoved,
}: {
  asset: WorldAsset;
  projects: WorldProject[];
  onRemoved: () => void;
}) {
  const [lookId, setLookId] = useState(asset.looks[0].id);
  const look = asset.looks.find(item => item.id === lookId) ?? asset.looks[0];
  const usage = assetUsage(projects, asset.id);
  const lookShots = assetUsage(projects, asset.id, look.id).flatMap(use =>
    use.cards.map(card => `${use.project.title} · ${card.name || msg('镜头', 'shot')}`),
  );
  return (
    <section className="fo-world-detail" aria-label={asset.name} key={asset.id}>
      <TeamPinned asset={asset} />
      <fieldset className="fo-world-fields" disabled={Boolean(asset.fromTeam)}>
        <div className="fo-world-detail-head">
          <input
            className="fo-world-name"
            aria-label={msg('名字', 'Name')}
            {...field(asset.name, name => attempt(updateAsset(asset.id, { name })))}
          />
          <select
            aria-label={msg('类别', 'Kind')}
            value={asset.kind}
            onChange={event =>
              attempt(updateAsset(asset.id, { kind: event.target.value as AssetKind }))
            }
          >
            {ASSET_KINDS.map(kind => (
              <option key={kind} value={kind}>
                {kindLabel(kind)}
              </option>
            ))}
          </select>
        </div>
        <label className="fo-world-field">
          <span>
            {msg(
              '别名（写镜头时用这些名字也能认出来，用逗号隔开）',
              'Other names (comma-separated)',
            )}
          </span>
          <input
            {...field(asset.aliases.join('，'), value =>
              attempt(updateAsset(asset.id, { aliases: value.split(/[,，、]/) })),
            )}
          />
        </label>
        {asset.kind === 'character' && (
          <div className="fo-world-field">
            <span>
              {msg('声音（配音时用，每个镜头、每一集都一样）', 'Voice (the same in every shot)')}
            </span>
            <VoicePicker
              label={msg(`${asset.name}的声音`, `${asset.name}’s voice`)}
              value={asset.voice ?? ''}
              sample={msg(`我是${asset.name}。`, `I am ${asset.name}.`)}
              none={msg('还没选', 'Not chosen')}
              onChange={voice => attempt(updateAsset(asset.id, { voice }))}
            />
          </div>
        )}
        <div className="fo-world-looks" role="tablist" aria-label={msg('造型', 'Looks')}>
          {asset.looks.map(item => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={item.id === look.id}
              onClick={() => setLookId(item.id)}
            >
              {item.name}
            </button>
          ))}
          <button
            type="button"
            className="fo-world-add-look"
            onClick={() =>
              attempt(
                addLook(asset.id, msg('新造型', 'New look')).then(added => setLookId(added.id)),
              )
            }
          >
            + {msg('造型', 'Look')}
          </button>
        </div>
        <label className="fo-world-field">
          <span>{msg('造型名', 'Look name')}</span>
          <input
            key={look.id}
            {...field(look.name, name => attempt(updateLook(asset.id, look.id, { name })))}
          />
        </label>
        <LookSheet asset={asset} look={look} affected={lookShots.length} shots={lookShots} />
        <div className="fo-world-texts">
          <label className="fo-world-field">
            <span>{msg('设定（每次生成都会带上）', 'Description (sent with every shot)')}</span>
            <textarea
              rows={4}
              {...field(asset.description, description =>
                attempt(updateAsset(asset.id, { description })),
              )}
            />
          </label>
          <label className="fo-world-field">
            <span>{msg('这个造型的补充', 'What this look adds')}</span>
            <textarea
              key={look.id}
              rows={4}
              {...field(look.description, description =>
                attempt(updateLook(asset.id, look.id, { description })),
              )}
            />
          </label>
        </div>
      </fieldset>
      {!asset.fromTeam && <PublishToTeam asset={asset} />}
      <div className="fo-world-usage">
        <span>{msg('出场', 'Appears in')}</span>
        {usage.length ? (
          usage.map(use => (
            <span key={use.project.id}>
              {use.project.title}
              {use.cards.length
                ? msg(` · ${use.cards.length} 个镜头`, ` · ${use.cards.length} shots`)
                : ''}
            </span>
          ))
        ) : (
          <span className="is-faint">{msg('还没有项目用到它', 'Not used in any project yet')}</span>
        )}
      </div>
      <button
        type="button"
        className="fo-world-remove"
        onClick={() => {
          const sure = usage.length
            ? msg(
                `「${asset.name}」用在 ${usage.length} 集里。删掉后，它的设定图和造型都会删除，这些集里写它的名字也不再带上设定；已经生成的画面不受影响。确定删除？`,
                `“${asset.name}” is used in ${usage.length} parts. Deleting it removes its pictures and looks, and naming it there no longer brings them in. What was already generated stays. Delete?`,
              )
            : msg(
                `删掉「${asset.name}」和它的设定图？`,
                `Delete “${asset.name}” and its pictures?`,
              );
          if (window.confirm(sure)) attempt(removeAsset(asset.id).then(onRemoved));
        }}
      >
        <Icon name="trash" /> {msg('删除', 'Delete')}
      </button>
    </section>
  );
}
