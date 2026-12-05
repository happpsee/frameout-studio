// 拆完先认人: after the AI breaks a script into shots, the user says who is who before anything is
// placed, so each shot brings in the right sheet. Asked once: later shots know the names.
import { useState } from 'react';
import { msg } from '../../i18n';
import Icon from '../../ui/Icon';
import { Face } from '../world/CastStrip';
import { useWorldLibrary } from '../world/useWorldLibrary';
import { kindLabel, type World, type WorldAsset } from '../world/world-library';
import type { AiPerson, Breakdown } from './breakdown-ai';
import { firstDecision, type Decision } from './shot-cards';

const value = (decision: Decision) =>
  decision.kind === 'asset' ? `asset:${decision.assetId}` : decision.kind;
const decisionOf = (raw: string): Decision =>
  raw.startsWith('asset:') ? { kind: 'asset', assetId: raw.slice(6) } : { kind: raw as 'new' };

function Person(props: {
  person: AiPerson;
  shots: number;
  decision: Decision;
  world: World;
  assets: WorldAsset[];
  onDecide: (decision: Decision) => void;
}) {
  const { person, decision } = props;
  const asset = props.assets.find(item => item.id === person.assetId);
  const said = [person.name, ...person.aliases].join('、');
  return (
    <li className={`fo-breakdown-person${asset ? '' : ' is-new'}`}>
      <span className="fo-breakdown-said">{said}</span>
      <span aria-hidden="true">→</span>
      {asset ? (
        <span className="fo-breakdown-match">
          <Face hit={{ asset, look: asset.looks[0] }} />
          {asset.name}
          {person.aliases.length > 0 && (
            <small>{msg('（其他叫法记成别名）', ' (other names kept as aliases)')}</small>
          )}
        </span>
      ) : (
        <select
          aria-label={msg(`${person.name}当作`, `Treat ${person.name} as`)}
          value={value(decision)}
          onChange={event => props.onDecide(decisionOf(event.target.value))}
        >
          <option value="new">
            {msg(
              `新${kindLabel(person.kind)}，加进${props.world.name}`,
              `New ${kindLabel(person.kind).toLowerCase()} in ${props.world.name}`,
            )}
          </option>
          <option value="ignore">{msg('不用管', 'Leave out')}</option>
          {props.assets.map(item => (
            <option key={item.id} value={`asset:${item.id}`}>
              {msg(`就是 ${item.name}`, `Same as ${item.name}`)}
            </option>
          ))}
        </select>
      )}
      <small className="fo-breakdown-count">
        {props.shots > 0 && msg(`${props.shots} 个镜头`, `${props.shots} shots`)}
      </small>
    </li>
  );
}

export default function BreakdownConfirm(props: {
  breakdown: Breakdown;
  worldId?: string;
  saving: boolean;
  onConfirm: (decisions: Decision[]) => void;
  onCancel: () => void;
}) {
  const { shots, people } = props.breakdown;
  const library = useWorldLibrary();
  const world = library?.worlds.find(item => item.id === props.worldId);
  const assets = (library?.assets ?? []).filter(asset => asset.worldId === world?.id);
  const [decisions, setDecisions] = useState(() => people.map(firstDecision));
  const seconds = shots.reduce((sum, shot) => sum + shot.seconds, 0);
  const inShots = (person: AiPerson) =>
    shots.filter(shot =>
      shot.who.some(name => name === person.name || person.aliases.includes(name)),
    ).length;
  const known = people.flatMap((person, index) => (person.assetId ? [index] : []));
  const fresh = people.flatMap((person, index) => (person.assetId ? [] : [index]));
  const row = (index: number) =>
    world && (
      <Person
        key={people[index].name}
        person={people[index]}
        shots={inShots(people[index])}
        decision={decisions[index]}
        world={world}
        assets={assets}
        onDecide={decision =>
          setDecisions(current => current.map((item, at) => (at === index ? decision : item)))
        }
      />
    );
  return (
    <div className="fo-breakdown" role="dialog" aria-label={msg('拆完先认人', 'Who is who')}>
      <header>
        <strong>
          {msg(
            `剧本拆成了 ${shots.length} 个镜头，共 ${seconds} 秒`,
            `${shots.length} shots, ${seconds} seconds`,
          )}
        </strong>
        <button type="button" aria-label={msg('关闭', 'Close')} onClick={props.onCancel}>
          <Icon name="x" />
        </button>
      </header>
      {world ? (
        <>
          <p>
            {msg(
              '先确认谁是谁：认对了，生成时才带上对的设定图。只问这一次，以后写这些名字会自动认出来。',
              'Check who is who, so each shot brings in the right sheet. Asked once: later shots know these names.',
            )}
          </p>
          {known.length > 0 && <h3>{msg('世界观里有的', 'Already in the world')}</h3>}
          <ul>{known.map(row)}</ul>
          {fresh.length > 0 && <h3>{msg('世界观里没有的', 'Not in the world yet')}</h3>}
          <ul>{fresh.map(row)}</ul>
          {fresh.length > 0 && (
            <small>
              {msg(
                '新加的先只有名字和 AI 写的样子，之后可以在世界观里给它上传或存入设定图。',
                'New ones start with a name and a description; add their sheet in the world later.',
              )}
            </small>
          )}
        </>
      ) : (
        <p>
          {msg(
            '这一集还没放进世界观，镜头里的人物只按文字生成。放进世界观后，拆分会认出人物并带上设定图。',
            'This part is in no world, so people are drawn from words alone. Put it in a world to bring in their sheets.',
          )}
        </p>
      )}
      <footer>
        <button type="button" onClick={props.onCancel}>
          {msg('返回改剧本', 'Back to the script')}
        </button>
        <button
          type="button"
          className="fo-breakdown-confirm"
          disabled={props.saving}
          onClick={() => props.onConfirm(decisions)}
        >
          {msg('确认，排到画布', 'Place on the canvas')}
        </button>
      </footer>
    </div>
  );
}
