/** @vitest-environment jsdom */
import { watchOfficeProblems, type OfficeProblem } from '../src/pages/office/model/office-problem.hooks.js';
import { waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { connectSpreadsheets, spreadsheetBindings } from '../src/pages/office/model/office-spreadsheets.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { installedOfficePage } from './support/office-page.js';
import { testRuntime } from './support/runtime.js';

function sheetHost() {
  const { runtime } = testRuntime();
  const run = vi.fn().mockResolvedValue({ ok: true, value: { id: 'new' } });
  const officeCommand = vi.fn().mockResolvedValue({ ok: true, value: { kind: 'value', value: { title: 'Sales', revision: 8 } } });
  const api = { ...createSampleStudioApi({ runtime }), officeCommand, toolOperations: { ...createStudioToolOperations(), run } };
  const root = document.createElement('div');
  const controller = runtime.abort();
  const onAsk = vi.fn();
  const translate = { current: vi.fn().mockImplementation(text => text) };
  const connection = { api, runtime, root, signal: controller.signal, ref: 'sheet', onAsk, translate };
  return { connection, run, officeCommand, controller };
}

it('uses the opened title for chat and reopens the saved revision after leaving', async () => {
  const { connection, run, officeCommand, controller } = sheetHost();
  const { bindings } = spreadsheetBindings(connection);
  await bindings.open(connection);
  bindings.ask?.({ sheet: 'January', range: 'A1:B9' });
  expect(connection.onAsk).toHaveBeenCalledWith({ text: 'In the spreadsheet "Sales" (ID sheet), sheet "January", cells A1:B9: ' });
  controller.abort();
  for (const op of ['accept', 'undo'] as const) {
    await expect(bindings.patch({ ref: 'sheet', revision: 7, patch: { op } })).resolves.toMatchObject({ revision: 8 });
    expect(run).toHaveBeenLastCalledWith(expect.objectContaining({ name: 'om_sheet_' + op, input: { id: 'sheet', revision: 7 } }));
    expect(officeCommand).toHaveBeenLastCalledWith({ name: 'sheet.get', input: { id: 'sheet' }, signal: expect.objectContaining({ aborted: false }) });
  }
});

it('forwards only row identity, revision and requested edits to the list tools', async () => {
  const { connection, run } = sheetHost();
  const { actions } = spreadsheetBindings(connection);
  const row = { id: 'sheet', revision: 4, title: 'Old' };
  await actions.create('Fresh');
  await actions.rename(row, 'New');
  await actions.duplicate(row);
  await actions.trash(row);
  await actions.restore(row);
  expect(run.mock.calls.map(([{ name, input }]) => ({ name, input }))).toEqual([
    { name: 'om_sheet_create', input: { title: 'Fresh' } },
    { name: 'om_sheet_rename', input: { id: 'sheet', revision: 4, title: 'New' } },
    ...['duplicate', 'trash', 'restore'].map(op => ({ name: 'om_sheet_' + op, input: { id: 'sheet', revision: 4 } })),
  ]);
  await expect(actions.trash({ id: 'sheet' })).rejects.toThrow();
  expect(run).toHaveBeenCalledTimes(5);
});

it('deduplicates pending library imports, allows a retry and refreshes for new chat writes only', async () => {
  const { connection, run, officeCommand } = sheetHost();
  const { root, signal, translate } = connection;
  officeCommand.mockResolvedValue({ ok: true, value: { kind: 'value', value: { items: [{ id: 'asset', name: 'sales.csv' }], cursor: null } } });
  run.mockResolvedValue({ ok: false, error: { code: 'unavailable', message: 'Import failed', retryable: true } });
  const unsubscribe = vi.fn();
  const release = vi.fn();
  const subscribe = vi.fn().mockReturnValue(unsubscribe);
  const tools = [{ name: 'om_sheet_create', status: 'completed', operationId: 'old' }];
  const session = { subscribe, getSnapshot: () => ({ tools }) };
  const reload = vi.fn();
  root.innerHTML = '<div class="jini-office-search"><input></div>';
  root.querySelector('input')!.addEventListener('input', reload);
  const host = { render: vi.fn(), loadStylesheet: vi.fn(), importModule: vi.fn().mockResolvedValue({
    createSpreadsheetPageAdapter: () => ({ mount: () => release }),
  }) };
  const page = await connectSpreadsheets({ ...connection, host, session, page: await installedOfficePage() });
  const dispose = await page.mount({ root, signal, t: translate.current, route: { piece: 'spreadsheets', view: 'list' } });
  const button = root.querySelector('button')!;
  button.click();
  button.click();
  await waitFor(() => expect(root.textContent).toContain('Import failed'));
  expect(run).toHaveBeenCalledOnce();
  expect(run.mock.calls[0]![0]).toMatchObject({ name: 'om_sheet_import', input: { reference: 'asset' } });
  button.click();
  expect(run).toHaveBeenCalledTimes(2);
  const { listener } = subscribe.mock.calls[0]![0];
  listener();
  expect(reload).not.toHaveBeenCalled();
  tools.push({ name: 'om_sheet_rename', operationId: 'new', status: 'completed' });
  listener();
  listener();
  expect(reload).toHaveBeenCalledOnce();
  dispose?.();
  expect(unsubscribe).toHaveBeenCalledOnce();
  expect(release).toHaveBeenCalledOnce();
});

it('uses the active save guard during edits even without retry controls', async () => {
  const { connection } = sheetHost();
  const { root, signal, translate } = connection;
  document.body.append(root);
  const reopen = vi.fn();
  const release = vi.fn();
  const guardClose = vi.fn(() => release);
  let dirty = true;
  const save = vi.fn(async () => { dirty = false; });
  const guard = { unsaved: () => dirty, version: () => 1, save };
  const mount = (scope: { guardClose(input: typeof guard): () => void }) => scope.guardClose(guard);
  const host = { render: vi.fn(), loadStylesheet: vi.fn(), importModule: vi.fn().mockResolvedValue({
    createSpreadsheetPageAdapter: () => ({ mount }),
  }) };
  const session = { subscribe: vi.fn(), getSnapshot: () => ({ tools: [] }) };
  const page = await connectSpreadsheets({ ...connection, host, session, page: await installedOfficePage() });
  const publish = vi.fn<(input: { problem: OfficeProblem | null }) => void>();
  const stop = watchOfficeProblems({ root, reopen, publish });
  try {
    const dispose = await page.mount({ root, signal, guardClose, t: translate.current, route: { piece: 'spreadsheets', view: 'editor', params: { ref: 'sheet' } } });
    expect(guardClose).toHaveBeenCalledWith(guard);
    root.innerHTML = '<p class="jini-office-spreadsheets__message">detail</p>';
    root.querySelector('p')!.dataset.code = 'io-failed';
    await waitFor(() => expect(publish).toHaveBeenCalled());
    publish.mock.calls[0]![0].problem?.run?.();
    expect.soft(reopen).not.toHaveBeenCalled();
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(publish).toHaveBeenLastCalledWith({ problem: null });
    root.querySelector('p')!.dataset.code = 'open-failed';
    await waitFor(() => expect(publish).toHaveBeenCalledTimes(3));
    dirty = true;
    const problem = publish.mock.calls[2]![0].problem!;
    expect(problem).toMatchObject({ message: "Couldn't open this spreadsheet.", actionLabel: 'Try again', run: expect.any(Function) });
    await problem.run!();
    expect(reopen).not.toHaveBeenCalled();
    dirty = false;
    await problem.run!();
    expect(reopen).toHaveBeenCalledOnce();
    if (typeof dispose === 'function') dispose();
    expect(release).toHaveBeenCalledOnce();
  } finally { stop(); root.remove(); }
});
