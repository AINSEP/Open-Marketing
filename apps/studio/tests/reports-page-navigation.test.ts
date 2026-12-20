/** @vitest-environment jsdom */
import { executePageCapability } from '@jini-ai/agentic/core';
import { createDomPageDriver } from '@jini-ai/agentic/dom';
import { expect, it, vi } from 'vitest';
import { studioPageDestinations } from '../src/composition/page-navigation.js';
import { createSampleStudioApi } from '../src/shared/api/sample.js';
import { testRuntime } from './support/runtime.js';

it('opens the Reports route when page.navigate receives the reports handle', async () => {
  const { runtime } = testRuntime();
  const root = document.createElement('main');
  const apply = vi.fn<Parameters<typeof studioPageDestinations>[0]['navigation']['apply']>(
    async () => ({ status: 'completed', actionId: 'test-1', target: '/reports' }),
  );
  const navigation: Parameters<typeof studioPageDestinations>[0]['navigation'] = {
    apply,
    getSnapshot: () => 'workspaces',
    subscribe: () => () => {},
    select() {},
    rendered() {},
    dispose() {},
  };
  const { pages } = studioPageDestinations({
    api: createSampleStudioApi({ runtime }), navigation, root, runtime,
    currentRun: () => ({ runId: 'run', expiresAt: 2000 }),
    readScreen: () => undefined, visibleItems: () => [],
  });
  const driver = createDomPageDriver({ root, pages });

  await expect(executePageCapability({ driver, capabilityId: 'page.navigate', input: { page: 'reports' } }))
    .resolves.toMatchObject({ navigatedTo: 'reports', path: '/reports' });
  expect(apply).toHaveBeenCalledExactlyOnceWith({
    input: { kind: 'navigate', actionId: 'test-1', target: '/reports' }, query: undefined,
  });
});
