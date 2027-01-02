/** @vitest-environment jsdom */
import { afterEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { WorkspaceCanvas } from '../src/widgets/workspace-canvas/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioSnapshot } from '../src/shared/api/index.js';
import type { NavigationTarget } from '@open-marketing/contracts';
import { filterList, matchesListFilter, statusOptions } from '../src/shared/ui/list-filter.rules.js';
import { testRuntime } from './support/runtime.js';

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

async function host() {
  const timer = testRuntime(); const api = createSampleStudioApi({ runtime: timer.runtime });
  const result = await api.snapshot({});
  if (!result.ok) throw new Error('Sample snapshot rejected: ' + result.error.message);
  return { snapshot: result.value, api, runtime: timer.runtime, onOpenChat() {} };
}
async function show({ target, snapshot }: { target: NavigationTarget; snapshot?: StudioSnapshot }) {
  const f = await host();
  render(createElement(WorkspaceCanvas, { ...f, target, snapshot: snapshot ?? f.snapshot }));
  if (target === 'creative') fireEvent.click(screen.getByRole('tab', { name: /^Generations/ }));
  return f;
}
const search = () => screen.getByRole('textbox', { name: 'Search' });
const status = () => screen.getByRole('combobox', { name: 'Status' });

it('matches text case-insensitively and status exactly, keeping row order', () => {
  const rows = [{ id: 'a', title: 'Spring Sale', status: 'draft' }, { id: 'b', title: 'Winter', status: 'paused' }, { id: 'c', title: 'spring teaser', status: 'paused' }];
  const fieldsOf = ({ item }: { item: typeof rows[number] }) => ({ status: item.status, text: [item.title] });
  expect(filterList({ items: rows, query: ' SPRING ', status: '', fieldsOf }).map(row => row.id)).toEqual(['a', 'c']);
  expect(filterList({ items: rows, query: 'spring', status: 'paused', fieldsOf }).map(row => row.id)).toEqual(['c']);
  expect(matchesListFilter({ item: { status: 'draft', text: [null, undefined] }, query: 'x', status: '' })).toBe(false);
  expect(statusOptions({ items: rows, fieldsOf, label: ({ status: value }) => value.toUpperCase() })).toEqual([{ value: 'draft', label: 'DRAFT' }, { value: 'paused', label: 'PAUSED' }]);
});

it.each([
  { target: 'creative', search: 'morning', kept: 'The morning ritual', hidden: 'Evening texture', status: 'failed', shown: 'Evening texture', removed: 'The morning ritual' },
  { target: 'activity', search: 'halt', kept: 'Local halt recorded', hidden: 'Attribution restatement appended', status: 'unknown', shown: 'Generation outcome unresolved', removed: 'Local halt recorded' },
] as const)('searches and filters $target by text and status', async row => {
  await show({ target: row.target });
  fireEvent.change(search(), { target: { value: row.search } });
  expect(screen.getByRole('article', { name: row.kept })).toBeDefined();
  expect(screen.queryByRole('article', { name: row.hidden })).toBeNull();
  fireEvent.change(search(), { target: { value: '' } });
  fireEvent.change(status(), { target: { value: row.status } });
  expect(screen.getByRole('article', { name: row.shown })).toBeDefined();
  expect(screen.queryByRole('article', { name: row.removed })).toBeNull();
  fireEvent.change(search(), { target: { value: 'no such evidence' } });
  expect(screen.getByText('No matching results')).toBeDefined();
});

it('searches and filters saved campaign drafts by review status', async () => {
  await show({ target: 'campaigns' });
  fireEvent.change(search(), { target: { value: 'weekend' } });
  expect(screen.getByRole('article', { name: 'Weekend ritual' })).toBeDefined();
  expect(screen.queryByRole('article', { name: 'The ritual starts here' })).toBeNull();
  fireEvent.change(search(), { target: { value: '' } });
  fireEvent.change(status(), { target: { value: 'blocked' } });
  expect(screen.getByRole('article', { name: 'A moment of discovery' })).toBeDefined();
  expect(screen.queryByRole('article', { name: 'Weekend ritual' })).toBeNull();
});

it('lists campaign statuses in the words the cards use, not the stored codes', async () => {
  const f = await host();
  const snapshot: StudioSnapshot = { ...f.snapshot, mode: 'connected', pages: undefined, cards: [], rows: { campaigns: ['draft', 'partial', 'unknown', 'paused']
    .map(state => ({ id: state, title: 'Trail Mug ' + state, status: state, detail: 'traffic' })) } };
  await show({ target: 'campaigns', snapshot });
  for (const name of ['Draft', 'Not finished', 'Needs a check', 'Paused']) expect(screen.getByRole('option', { name })).toBeDefined();
  expect(screen.queryByRole('option', { name: 'partial' })).toBeNull();
});

it('searches and filters the connected campaign list by its own status', async () => {
  const f = await host();
  const snapshot: StudioSnapshot = { ...f.snapshot, mode: 'connected', pages: undefined, cards: [], rows: { campaigns: [
    { id: 'draft', title: 'Trail Mug draft', status: 'draft', detail: 'traffic' },
    { id: 'serving', title: 'Trail Mug spring', status: 'paused', detail: 'traffic', deploymentOperationId: 'deployment-1' },
  ] } };
  await show({ target: 'campaigns', snapshot });
  fireEvent.change(search(), { target: { value: 'spring' } });
  expect(screen.getByRole('article', { name: 'Trail Mug spring' })).toBeDefined();
  expect(screen.queryByRole('article', { name: 'Trail Mug draft' })).toBeNull();
  fireEvent.change(search(), { target: { value: '' } });
  fireEvent.change(status(), { target: { value: 'draft' } });
  expect(screen.getByRole('article', { name: 'Trail Mug draft' })).toBeDefined();
  expect(screen.queryByRole('article', { name: 'Trail Mug spring' })).toBeNull();
});
