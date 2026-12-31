/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import type { TabState } from '../src/connection.js';
import { captureCredential } from '../src/credential-capture.js';

afterEach(() => vi.restoreAllMocks());

function setup() {
  const origin = 'https://example.invalid';
  const input = document.createElement('input');
  input.value = 'synthetic';
  const visible = vi.fn().mockReturnValue(true);
  input.checkVisibility = visible;
  // Playwright invokes the page function with the matched element and its argument.
  const evaluate = vi.fn().mockImplementation(async (read, limit) => read(input, limit));
  const getByLabel = vi.fn().mockReturnValue({ evaluate });
  const locator = vi.fn().mockReturnValue({ evaluate });
  const page = { url: () => origin, isClosed: () => false, getByLabel, locator } as unknown as Page;
  const tab: TabState = { tabId: 'fixture', page, generation: 1, controller: 'agent', refs: new Map(), released: false };
  const seal = vi.fn().mockResolvedValue({ ok: true, value: undefined });
  const request = { tab, origin, elements: [{ label: 'Field' }, { selector: '#field' }], seal };
  return { request, input, getByLabel, locator, visible, evaluate };
}

it('delivers synthetic values only to the host and respects the size boundary', async () => {
  const { request, input, getByLabel, locator } = setup();
  input.value = 'x'.repeat(8192);
  expect(await captureCredential(request)).toEqual({ ok: true, value: undefined });
  expect(request.tab.protected).toBe(true);
  expect(getByLabel).toHaveBeenCalledWith('Field', { exact: true });
  expect(locator).toHaveBeenCalledWith('css=#field');
  expect(request.seal.mock.calls[0]![0]).toEqual({ values: [input.value, input.value] });
  input.value += 'x';
  expect(await captureCredential(request)).toMatchObject({ ok: false, error: { message: expect.stringContaining('stale_ref') } });
  expect(request.seal).toHaveBeenCalledOnce();
});

it('refuses owner control and a different site before reading any element', async () => {
  const { request, evaluate } = setup();
  request.tab.controller = 'user';
  expect(await captureCredential(request)).toMatchObject({ error: { message: 'browser.needs_user' } });
  request.tab.controller = 'agent';
  expect(await captureCredential({ ...request, origin: 'https://other.invalid' })).toMatchObject({ error: { message: 'browser.site_blocked' } });
  expect(evaluate).not.toHaveBeenCalled();
});

it('discards incomplete, stale and cancelled reads without sealing partial values', async () => {
  const { request, visible, evaluate } = setup();
  visible.mockReturnValueOnce(false);
  expect(await captureCredential(request)).toMatchObject({ ok: false });
  evaluate.mockRejectedValueOnce(new Error('ambiguous'));
  expect(await captureCredential(request)).toMatchObject({ ok: false });
  const pending = captureCredential(request);
  request.tab.generation++;
  expect(await pending).toMatchObject({ error: { message: 'browser.stale_ref' } });
  expect(await captureCredential(request, { signal: AbortSignal.abort() })).toMatchObject({ error: { message: 'browser.stopped' } });
  expect(request.seal).not.toHaveBeenCalled();
});

