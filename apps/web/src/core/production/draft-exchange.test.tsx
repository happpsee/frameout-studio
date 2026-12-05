// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, it, expect, vi } from 'vitest';
import ProductionRules from '../generation/ProductionRules';
import { PRODUCTION_RULES_KEY } from '../project/desktop-storage';
import { blankBook, blankShot } from './book';
import { compareScripts, restoreScriptField } from './review';
import { readScriptDraft } from './ScriptExchange';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('opens a co-author’s draft for comparison and accepts one shot field without replacing unrelated edits', () => {
  const script = blankBook().script;
  script.episodes = [
    {
      id: 'ep',
      title: '夜航',
      shots: [{ ...blankShot(), id: 's', lighting: '侧光', dialogue: '早' }],
    },
  ];
  const incoming = structuredClone(script);
  incoming.episodes[0].shots[0].lighting = '背光';
  incoming.episodes[0].shots[0].dialogue = '晚安';
  const draft = readScriptDraft(
    JSON.stringify({ format: 'frameout-script-v1', name: '编剧来稿', script: incoming }),
  );
  const change = compareScripts(draft.script, script).find(
    d => d.location?.kind === 'shot' && d.location.key === 'dialogue',
  );
  expect(change).toBeTruthy();
  restoreScriptField(script, draft.script, change!.location!);
  expect(script.episodes[0].shots[0]).toMatchObject({ dialogue: '晚安', lighting: '侧光' });
  expect(() => readScriptDraft('{"format":"wrong"}')).toThrow();
});

it('lets another project load a named rule and imports a shared rule as editable notes', async () => {
  function Form({ initial }: { initial: string }) {
    const [notes, setNotes] = useState(initial);
    return (
      <>
        <output aria-label="当前项目设定">{notes}</output>
        <ProductionRules text={notes} apply={setNotes} />
      </>
    );
  }
  const first = render(<Form initial="保持阴天色温" />);
  fireEvent.click(screen.getByText('本机制作规范'));
  fireEvent.change(screen.getByLabelText('规范名称'), { target: { value: '外景' } });
  fireEvent.click(screen.getByRole('button', { name: '保存当前设定' }));
  await waitFor(() =>
    expect(JSON.parse(localStorage.getItem(PRODUCTION_RULES_KEY)!)).toHaveLength(1),
  );
  first.unmount();
  render(<Form initial="" />);
  const details = screen.getByText('本机制作规范').closest('details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  const option = await screen.findByRole('option', { name: '外景' });
  fireEvent.change(screen.getByRole('combobox'), {
    target: { value: (option as HTMLOptionElement).value },
  });
  fireEvent.click(screen.getByRole('button', { name: '套用到本项目' }));
  expect(screen.getByLabelText('当前项目设定').textContent).toBe('保持阴天色温');
  const file = {
    text: vi
      .fn()
      .mockResolvedValue(
        JSON.stringify({ format: 'frameout-rule-v1', name: '夜景', text: '深蓝色调' }),
      ),
  };
  fireEvent.change(screen.getByLabelText('选择制作规范'), { target: { files: [file] } });
  await waitFor(() => expect(screen.getByLabelText('当前项目设定').textContent).toBe('深蓝色调'));
  expect((screen.getByLabelText('规范名称') as HTMLInputElement).value).toBe('夜景');
  expect(JSON.parse(localStorage.getItem(PRODUCTION_RULES_KEY)!)).toHaveLength(1);
});
