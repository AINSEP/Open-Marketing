/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { executePageCapability } from '@jini-ai/agentic';
import { chatDisplayActionHandle } from '@open-marketing/contracts';
import { useChatDisplay } from '../src/widgets/om-chat/chat-display.hooks.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { createChatDisplay } from '../src/shared/ui/chat-display.js';
import { createStudioPageDriver } from '../src/features/chat-run/index.js';
import { testStudio, TestChatProviders } from './support/studio.js';
import { openChatSettings } from './support/render.js';

const key = 'om.chat-display.v1';
const defaults = { tools: 'collapsed', done: true, thinking: false } as const;
const saved = { tools: 'show', done: false, thinking: true } as const;
afterEach(() => { cleanup(); localStorage.clear(); });

function activate(required: { sections: ReturnType<typeof useChatDisplay>['sections']; key: string }) {
  const item = required.sections.flatMap(section => section.items).find(candidate => candidate.key === required.key);
  if (!item?.onSelect) throw new Error('Missing display control: ' + required.key);
  item.onSelect();
}

it('D01 restores the saved controls', () => {
  localStorage.setItem(key, JSON.stringify(saved));
  const { result } = renderHook(() => useChatDisplay({ storage: localStorage }));
  expect(result.current.sections.map(section => section.items.filter(item => item.checked).map(item => item.key)))
    .toEqual([['tool-calls-show'], ['thinking']]);
});

it('D02 supplies defaults when storage is absent or empty', () => {
  for (const storage of [null, undefined, localStorage]) {
    const view = renderHook(() => useChatDisplay({ storage }));
    expect(view.result.current.display).toEqual(defaults);
    view.unmount();
  }
});

it('D03 resets oversized valid JSON even if its display values are valid', () => {
  localStorage.setItem(key, JSON.stringify(saved) + ' '.repeat(256));
  const { result } = renderHook(() => useChatDisplay({ storage: localStorage }));
  expect(result.current.display).toEqual(defaults);
});

it('D04 rejects unrecognized persisted fields', () => {
  localStorage.setItem(key, JSON.stringify({ ...saved, extra: 'old preference' }));
  const { result } = renderHook(() => useChatDisplay({ storage: localStorage }));
  expect(result.current.display).toEqual(defaults);
});

it('D05 recovers from malformed JSON and throwing reads', () => {
  localStorage.setItem(key, '{');
  const invalidJson = renderHook(() => useChatDisplay({ storage: localStorage }));
  expect(invalidJson.result.current.display).toEqual(defaults);
  invalidJson.unmount();

  const blocked = renderHook(() => useChatDisplay({ storage: {
    getItem() { throw new Error('Storage blocked'); },
    setItem: localStorage.setItem.bind(localStorage),
  } }));
  expect(blocked.result.current.display).toEqual(defaults);
});

it('D06 persists a tool mode across remount without changing message preferences', () => {
  localStorage.setItem(key, JSON.stringify(saved));
  const first = renderHook(() => useChatDisplay({ storage: localStorage }));
  act(() => activate({ sections: first.result.current.sections, key: 'tool-calls-hidden' }));
  first.unmount();
  const restored = renderHook(() => useChatDisplay({ storage: localStorage }));
  expect(restored.result.current.display).toEqual({ ...saved, tools: 'hidden' });
});

it('D07 toggles both checkboxes from their latest state during batched updates', () => {
  const { result } = renderHook(() => useChatDisplay({ storage: null }));
  const { sections } = result.current;
  act(() => {
    for (const key of ['done-line', 'done-line', 'thinking', 'thinking']) activate({ sections, key });
  });
  expect(result.current.display).toEqual(defaults);
});

it('D08 keeps local edits on write failure and persists them when storage recovers', () => {
  const blocked: Pick<Storage, "getItem" | "setItem"> = {
    getItem: localStorage.getItem.bind(localStorage),
    setItem() { throw new Error('Quota exceeded'); },
  };
  const view = renderHook(useChatDisplay, { initialProps: { storage: blocked } });
  act(() => activate({ sections: view.result.current.sections, key: 'thinking' }));
  expect(view.result.current.display).toEqual({ ...defaults, thinking: true });
  expect(localStorage.getItem(key)).toBeNull();
  view.rerender({ storage: localStorage });
  act(() => activate({ sections: view.result.current.sections, key: 'done-line' }));
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...defaults, thinking: true, done: false });
});

it('D09 saves the current display when the storage changes', () => {
  const view = renderHook(useChatDisplay, { initialProps: { storage: null as Storage | null } });
  act(() => activate({ sections: view.result.current.sections, key: 'done-line' }));
  view.rerender({ storage: localStorage });
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ ...defaults, done: false });
});

it('applies the local action to the mounted dock and restores those choices in the native dialog', async () => {
  const host = testStudio();
  const { runtime } = host.props;
  const display = createChatDisplay({ storage: localStorage });
  const props = { ...host.props, storage: localStorage, sample: true, available: true, open: true, toggle() {} };
  const view = render(createElement(OMChatPane, { ...props, display }), { wrapper: TestChatProviders });
  const page = createStudioPageDriver({ dom: { root: view.container, pages: {} }, runtime, localWriteHandles: new Set(), chatDisplay: display,
    currentRun: () => ({ runId: 'run', expiresAt: 2000 }), browser: { timers: runtime.timers, reducedMotion: () => true,
      scroll() {}, highlightClass: 'fixture', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 50 } });
  try {
    for (const tools of ['show', 'hidden', 'collapsed', 'show']) {
      await act(async () => { await executePageCapability({ driver: page.driver, capabilityId: 'page.fill',
        input: { handle: chatDisplayActionHandle, text: JSON.stringify({ tools, done: false, thinking: true }) } }); });
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({ tools, done: false, thinking: true });
    }
    view.unmount();
    render(createElement(OMChatPane, props), { wrapper: TestChatProviders });
    openChatSettings();
    expect(screen.getByRole('radio', { name: 'Show' })).toHaveProperty('checked', true);
    expect(screen.getByRole('switch', { name: 'Done line' })).toHaveProperty('checked', false);
    expect(screen.getByRole('switch', { name: 'Thinking' })).toHaveProperty('checked', true);
    expect(screen.queryByRole('group', { name: 'Assistant work mode' })).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openChatSettings();
    expect(screen.getByRole('tab', { name: 'Display' }).getAttribute('aria-selected')).toBe('true');
  } finally { page.dispose(); host.dispose(); }
});
