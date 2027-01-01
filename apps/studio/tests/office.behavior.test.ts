/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useOfficeProblem } from '../src/pages/office/model/office-problem.hooks.js';
import { OfficeProblemToast } from '../src/pages/office/ui/OfficeProblemToast.js';
import { renderWithStudioUi as render } from './support/render.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

it('keeps an unsaved spreadsheet actionable until the retry succeeds', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  root.innerHTML = '<div class="jini-office-spreadsheets"><button data-action="retry"></button><p class="jini-office-spreadsheets__message"></p></div>';
  const retry = vi.fn();
  root.querySelector('button')!.onclick = retry;
  const container = { current: root };
  const reopen = vi.fn();
  const { result } = renderHook(() => useOfficeProblem({ container, address: 'sheet', header: null, reopen }));
  const row = root.querySelector('p')!;
  await act(async () => { row.textContent = 'internal detail'; row.dataset.code = 'failed'; });
  expect(row.hasAttribute('data-om-toasted')).toBe(true);
  expect(result.current.problem?.keep).toBe(true);
  render(createElement(OfficeProblemToast, { problem: result.current.problem!, dismiss: result.current.dismiss }));
  expect(screen.getByRole('alert').textContent).toContain("Couldn't save this spreadsheet");
  expect(screen.getAllByRole('button').filter(button => button !== root.querySelector('button'))).toHaveLength(1);
  fireEvent.click(screen.getByText('Try again'));
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => { row.textContent = ''; });
  expect(result.current.problem).toBeNull();
  expect(row.hasAttribute('data-om-toasted')).toBe(false);
});

it('offers the latest version for a conflict and keeps file errors out of the next tab', async () => {
  const root = document.createElement('div');
  root.innerHTML = '<div class="jini-office-spreadsheets"><button data-action="latest"></button><p class="jini-office-spreadsheets__message">Conflict</p></div>';
  document.body.append(root);
  const latest = vi.fn();
  root.querySelector('button')!.onclick = latest;
  const container = { current: root };
  const reopen = vi.fn();
  const { result, rerender } = renderHook(({ address }) => useOfficeProblem({ container, address, header: null, reopen }),
    { initialProps: { address: 'one' } });
  await act(async () => { root.querySelector('p')!.dataset.code = 'conflict'; });
  expect(result.current.problem?.actionLabel).toBe('Load latest version');
  result.current.problem?.run?.();
  expect(latest).toHaveBeenCalledOnce();
  rerender({ address: 'two' });
  expect(result.current.problem).toBeNull();
  await act(async () => { root.innerHTML = '<div class="om-office__pdf-sheet"><p role="alert">failed</p></div>'; });
  result.current.problem?.run?.();
  expect(reopen).toHaveBeenCalledOnce();
});

it('dismisses a retried command once and allows a new failure with the same text', async () => {
  const run = vi.fn();
  const container = { current: null };
  const reopen = vi.fn();
  const problem = { message: 'Retry command', run };
  const { result, rerender } = renderHook(header => useOfficeProblem({ container, address: 'doc', header, reopen }), { initialProps: { problem } });
  act(() => result.current.problem?.run?.());
  expect(run).toHaveBeenCalledOnce();
  expect(result.current.problem).toBeNull();
  rerender({ problem: { ...problem } });
  await waitFor(() => expect(result.current.problem?.message).toBe(problem.message));
});

it('retires recovery when a save clears its error code or the file closes', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  root.innerHTML = '<div class="jini-office-spreadsheets"><button data-action="retry"></button><p class="jini-office-spreadsheets__message">detail</p></div>';
  const retry = vi.fn();
  root.querySelector('button')!.onclick = retry;
  const row = root.querySelector('p')!;
  const container = { current: root };
  const reopen = vi.fn();
  const { result, unmount } = renderHook(() => useOfficeProblem({ container, address: 'one', header: null, reopen }));
  await act(async () => { row.dataset.code = 'failed'; });
  const run = result.current.problem?.run;
  run?.();
  expect(retry).toHaveBeenCalledOnce();
  await act(async () => { delete row.dataset.code; });
  expect.soft(result.current.problem).toBeNull();
  unmount();
  run?.();
  expect(retry).toHaveBeenCalledOnce();
});
