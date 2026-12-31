/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { defaultConversationListHooks } from '@jini-ai/chat/react';
import { forkHandler } from '../src/widgets/om-chat/dock-fork.js';
import { studioAdminKit } from '../src/shared/ui/admin-kit.js';
import { testStudio, TestStudioUi } from './support/studio.js';

afterEach(cleanup);

it('forks only through the selected reply and keeps a valid bounded JSON summary', () => {
  const host = testStudio();
  try {
    const session = host.props.session;
    const fork = vi.spyOn(session, 'forkConversation').mockResolvedValue(undefined);
    const current = [{ id: 'start', role: 'user' as const, content: 'Plan a launch' },
      { id: 'blank', role: 'assistant' as const, content: ' ' },
      { id: 'chosen', role: 'assistant' as const, content: '🟢"'.repeat(20000) + 'last excerpt' },
      { id: 'later', role: 'user' as const, content: 'future message' }];
    const binding = { session, renderedMessages: { current } };
    expect(forkHandler({ ...binding, sample: true })).toBeUndefined();
    const split = forkHandler({ ...binding, sample: false })!;
    split({ messageId: 'blank' });
    split({ messageId: 'missing' });
    expect(fork).not.toHaveBeenCalled();
    split({ messageId: 'chosen' });
    expect(fork).toHaveBeenCalledOnce();
    const { summary, title } = fork.mock.calls[0]![0];
    expect(title).toContain('Plan a launch');
    expect(summary.endsWith('last excerpt')).toBe(true);
    expect(summary).not.toContain('future message');
    expect(summary.isWellFormed()).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify(summary)).length).toBeLessThanOrEqual(60000);
  } finally { host.dispose(); }
});

it('supplies a locale and reports unavailable editor actions explicitly', () => {
  const { result } = renderHook(studioAdminKit.hooks.useAdminLocale, { wrapper: TestStudioUi });
  expect(result.current).toBe('en');
  expect(() => Reflect.apply(studioAdminKit.values.findEditorBlockOpening, null, [])).toThrow('Visual HTML editing is unavailable');
  expect(() => Reflect.apply(studioAdminKit.values.renderMarkdownToSafeHtml, null, [])).toThrow('Markdown rendering is unavailable');
});

it('accepts only complete conversation hook overrides', () => {
  const list = studioAdminKit.chat.ConversationList;
  const hooks = { useT: vi.fn(), useConversationListView: vi.fn() };
  const partial = Reflect.apply(list, null, [{ hooks: { useT: hooks.useT } }]);
  const complete = Reflect.apply(list, null, [{ hooks }]);
  expect(partial.props.hooks).toBe(defaultConversationListHooks);
  expect(complete.props.hooks).toBe(hooks);
});

