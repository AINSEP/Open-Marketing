import assert from 'node:assert/strict';
import { prompt } from './chat.mjs';
import { rows } from './evidence.mjs';

export const faultCanary = 'fixture-upstream-private-detail';

export async function faultWitness({ ctx }) {
  const { page } = ctx.session;
  const result = await prompt({ ctx, step: { text: 'Read the fixture status and wait for the report.',
    midstream: { status: true, first: 'Fixture partial report.' } } });
  assert.equal(result.status, 'interrupted', 'Truncated model response falsely showed success');
  const chat = page.getByLabel('Assistant', { exact: true });
  await chat.locator('p').filter({ hasText: /could not continue/i }).waitFor();
  const action = chat.getByText('Show details', { exact: true });
  await action.waitFor();
  assert.equal(await action.count(), 1, 'The interrupted turn showed duplicate recovery actions');
  assert(!(await chat.innerText()).includes(faultCanary), 'Private upstream detail reached the renderer');
  assert.equal(rows({ file: ctx.files.capture }).length, 2, 'An interrupted model call was replayed');
  assert.equal(result.calls.filter(({ name }) => name === 'om_workspace_current').length, 1, 'The tool effect was replayed');
}
