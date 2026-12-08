import { expect, it } from 'vitest';
import type { BrowserTabsResult, Outcome } from '@open-marketing/contracts';
import { agentContext, composeUrl, context, message, setup } from './fixtures.js';

const cancelled: Outcome<BrowserTabsResult> = {
  ok: false, error: { code: 'forbidden', message: 'browser.stopped', retryable: false },
};

it('stops every pending open before an effect and keeps future commands stopped', async () => {
  const { service, driver, ref, openTab } = setup();
  const tabId = await openTab();
  const field = await ref({ tabId, name: 'Message' });
  const joined = Promise.withResolvers<void>();
  let pending = 0;
  let aborted = 0;
  const realTabs = driver.tabs.bind(driver);
  driver.tabs = async (request, options) => {
    if (request.op !== 'open') return realTabs(request, options);
    pending += 1;
    if (pending === 2) joined.resolve();
    return new Promise(resolve => options?.signal?.addEventListener('abort', () => {
      aborted += 1;
      resolve(cancelled);
    }, { once: true }));
  };
  const first = service.tabs({ context: agentContext, request: { op: 'open', url: composeUrl } });
  const second = service.tabs({ context: agentContext, request: { op: 'open', url: composeUrl } });
  await joined.promise;
  expect(await service.stopAll({ context })).toMatchObject({ ok: true });
  expect(await Promise.all([first, second])).toEqual([cancelled, cancelled]);
  expect(aborted).toBe(2);
  expect(message(await service.act({ context: agentContext, tabId, operationId: 'after-stop',
    action: { kind: 'type', ref: field, text: 'Must not land' } }))).toMatch(/^browser\.stopped/);
  expect(driver.calls.filter(call => call.startsWith('act:'))).toEqual([]);
});
