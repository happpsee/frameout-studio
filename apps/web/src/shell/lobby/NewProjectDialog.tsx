// 新建项目: the user says whether the project is personal or a team's before it is made. Either
// way the canvas is theirs alone; a team project can also use that team's asset library.
import { type FormEvent, useState, useSyncExternalStore } from 'react';
import { msg } from '../../i18n';
import { creationFailure } from '../../core/project/new-project';
import TeamReadStatus from '../../core/team/TeamReadStatus';
import { subscribeTeams, teamListSnapshot, type Team } from '../../core/team/teams';
import { accountSnapshot, subscribeAccount } from '../settings/account';
import { LobbyDialog } from './LobbyDialogs';
import { PERSONAL, type Owner } from './ProjectOwners';

export default function NewProjectDialog(props: {
  /** Where the list is looking: that is the first choice. */
  initial: Owner;
  onCreate: (team: Team | undefined) => boolean | void;
  onClose: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const { signedIn, sessionId } = useSyncExternalStore(subscribeAccount, accountSnapshot);
  // Only the teams the user is in now, not ones an old project names.
  const { teams, status } = useSyncExternalStore(subscribeTeams, teamListSnapshot);
  const [selection, select] = useState({ sessionId, value: props.initial });
  const owner =
    sessionId === selection.sessionId && teams.some(team => team.id === selection.value)
      ? selection.value
      : PERSONAL;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (props.onCreate(teams.find(team => team.id === owner)) === false) return setFailed(true);
    props.onClose();
  };
  const choice = (value: Owner, title: string, detail: string) => (
    <label key={value} className="fo-lobby-owner-option">
      <input
        type="radio"
        name="owner"
        value={value}
        checked={owner === value}
        onChange={() => select({ sessionId, value })}
      />
      <span>
        <strong>{title}</strong>
        <small>{detail}</small>
      </span>
    </label>
  );
  return (
    <LobbyDialog title={msg('新建项目', 'New project')} onClose={props.onClose}>
      <form onSubmit={submit}>
        <fieldset className="fo-lobby-owner-options">
          <legend>{msg('这个项目属于', 'This project belongs to')}</legend>
          {choice(
            PERSONAL,
            msg('个人', 'Just me'),
            msg('只有你能看到和使用。', 'Only you see and use it.'),
          )}
          {teams.map(team =>
            choice(
              team.id,
              msg(`团队 · ${team.name}`, `Team · ${team.name}`),
              msg(
                '画布仍然只属于你，别人看不到也改不了；可以用团队的资产库。',
                'The canvas is still yours alone; you can use the team’s asset library.',
              ),
            ),
          )}
          {status !== 'ready' ? (
            <TeamReadStatus loading={status === 'loading'} />
          ) : (
            !teams.length && (
              <p className="fo-lobby-owner-none">
                {signedIn
                  ? msg(
                      '你还没有加入团队。加入后，新建项目时可以选择团队，用团队共享的角色和场景。',
                      'You are not in a team yet. Once you are, a project can use the team’s shared assets.',
                    )
                  : msg(
                      '登录帧外账号并加入团队后，可以建团队项目，用团队共享的角色和场景。',
                      'Sign in to a FRAMEOUT account and join a team to make team projects.',
                    )}
              </p>
            )
          )}
        </fieldset>
        {failed && (
          <p className="fo-save-conflict" role="alert">
            {creationFailure()}
          </p>
        )}
        <div className="fo-lobby-dialog-actions">
          <button type="button" className="fo-lobby-secondary" onClick={props.onClose}>
            {msg('取消', 'Cancel')}
          </button>
          <button type="submit" className="fo-primary-button" autoFocus>
            {msg('创建', 'Create')}
          </button>
        </div>
      </form>
    </LobbyDialog>
  );
}
