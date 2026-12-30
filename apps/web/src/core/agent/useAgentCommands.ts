import { useEffect, useRef } from 'react';
import { msg } from '../../i18n';
import { AgentCommandError, setAgentHandler } from './agent-bridge';
import type { Options } from './project-commands';

/** Announce the open project immediately, but load desktop commands only on first use. */
export function useAgentCommands(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const { active, projectId } = options;
  useEffect(() => {
    if (!active) return;
    let open = true;
    const detach = setAgentHandler(async (name, args) => {
      const { runProjectCommand } = await import('./project-commands');
      const current = latest.current;
      if (!open || !current.active || current.projectId !== projectId)
        throw new AgentCommandError(
          'NO_PROJECT',
          msg(
            '当前项目已切换或关闭，请重新打开项目',
            'The active project changed or closed. Open it again.',
          ),
        );
      return runProjectCommand(current, name, args);
    }, projectId);
    return () => {
      open = false;
      detach();
    };
  }, [active, projectId]);
}
