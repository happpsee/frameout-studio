import { getLocale, msg } from '../../i18n';
import type { Workflow } from '../../types';
import { workflowEventText } from './workflow-event-text';

export default function WorkflowActivity({ run }: { run: Workflow }) {
  return (
    <details className="fo-run-events">
      <summary>
        {msg('执行记录', 'Activity')} <span>{run.events.length}</span>
      </summary>
      <ol>
        {run.events
          .slice()
          .reverse()
          .map(event => (
            <li key={event.id}>
              <time>{new Date(event.at).toLocaleTimeString(getLocale(), { hour12: false })}</time>
              <span>
                {event.stepId
                  ? msg(
                      `步骤 ${run.steps.findIndex(step => step.id === event.stepId) + 1} · `,
                      `Step ${run.steps.findIndex(step => step.id === event.stepId) + 1} · `,
                    )
                  : ''}
                {workflowEventText(event.message)}
              </span>
            </li>
          ))}
      </ol>
    </details>
  );
}
