import { vi } from 'vitest';
import type { WatchMessage } from '@open-marketing/contracts';
import { createWatchMode } from '../../src/features/chat-run/model/watch.js';
import { pageTabHandle } from '../../src/shared/ui/page-tab-handles.js';
import { screenDriver } from './page-driver.js';
import { testRuntime } from './runtime.js';

export const binding = { runId: 'watch-run', frontendSessionId: 'watch-frontend' };
export const watchToken = 'watch-token';

type Stage = Extract<WatchMessage, { phase: 'stage' }>;

export function mode({
  page: view = 'media-library', storage, token = () => watchToken,
}: {
  page?: 'media-library' | 'creative';
  storage?: Pick<Storage, 'getItem' | 'setItem'>;
  token?: () => string | undefined;
} = {}) {
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const root = document.createElement('div');
  const canvas = document.createElement('main');
  const tab = view === 'creative' ? 'brand-profile' : 'library';
  canvas.dataset.agentPage = view;
  canvas.innerHTML = '<button role="tab" aria-selected="true" data-tab-id="' + tab
    + '" data-agent-element="' + pageTabHandle({ page: view, kind: 'tab', id: tab }) + '"></button>';
  root.append(canvas);
  document.body.append(root);
  const host = testRuntime();
  const realPage = screenDriver({ root, runtime: host.runtime });
  const page = {
    ...realPage, clearHighlight: vi.fn(), fill: vi.fn<typeof realPage.fill>(),
    driver: { ...realPage.driver, navigate: vi.fn<typeof realPage.driver.navigate>(),
      click: vi.fn<typeof realPage.driver.click>(), scrollTo: vi.fn(async () => {}), highlight: vi.fn(async () => {}) },
  };
  const watch = createWatchMode({ root, page, runtime: host.runtime, currentRun: () => binding, bindToken: token, storage });

  async function stage({ call }: { call: Stage['call'] }) {
    const pending = watch.execute({ input: { phase: 'stage', runId: binding.runId, call } satisfies Stage });
    await tick({ ms: 0 });
    return { pending };
  }

  // Let the sequence drain its awaited page calls before advancing the next injected timer.
  async function tick({ ms }: { ms: number }) {
    host.advance({ ms });
    await new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));
    await new Promise<void>(resolve => queueMicrotask(() => queueMicrotask(resolve)));
  }

  function dispose() {
    watch.dispose();
    realPage.dispose();
    root.remove();
    focus.mockRestore();
    visibility.mockRestore();
  }

  return { watch, canvas, root, page, host, focus, visibility, stage, tick, dispose };
}
