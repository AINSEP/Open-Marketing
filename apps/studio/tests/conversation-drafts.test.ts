/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { expect, it, vi } from 'vitest';
import { useConversationDraft } from '../src/widgets/om-chat/dock-draft.hooks.js';

const currentKey = 'om.chat-draft.v2';
const legacyKey = 'om.chat-draft.v1';
type DraftStorage = NonNullable<Parameters<typeof useConversationDraft>[0]['storage']>;

function draftStorage() {
  const values = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value); },
    removeItem: key => { values.delete(key); },
  };
  return { ...storage, setItem: vi.fn(storage.setItem) };
}

function mountDraft({ storage, conversationId }: { storage: DraftStorage; conversationId: string | null }) {
  return renderHook(({ id }) => {
    const [draft, setDraft] = useState('');
    useConversationDraft({ storage, conversationId: id, draft, setDraft });
    return { draft, setDraft };
  }, { initialProps: { id: conversationId } });
}

it('restores the named draft and preserves a separate pending draft through the echo and an edit', () => {
  const storage = draftStorage();
  storage.setItem(currentKey, JSON.stringify({ drafts: { 'chat:alpha': 'Draft A', pending: 'Draft B' } }));
  const named = mountDraft({ storage, conversationId: 'alpha' });
  expect(named.result.current.draft).toBe('Draft A');
  expect(JSON.parse(storage.getItem(currentKey)!).drafts).toEqual({ 'chat:alpha': 'Draft A', pending: 'Draft B' });
  act(() => named.result.current.setDraft('Edited draft A'));
  named.unmount();

  const pending = mountDraft({ storage, conversationId: null });
  expect(pending.result.current.draft).toBe('Draft B');
  pending.rerender({ id: 'beta' });
  expect(pending.result.current.draft).toBe('Draft B');
  expect(JSON.parse(storage.getItem(currentKey)!).drafts).toEqual({ 'chat:alpha': 'Edited draft A', 'chat:beta': 'Draft B' });
});

it('round-trips the longest supported chat IDs alongside a short chat ID', () => {
  const storage = draftStorage();
  const ids = ['s'.repeat(76), 'l'.repeat(256), 'short'];
  for (const [index, id] of ids.entries()) {
    const hook = mountDraft({ storage, conversationId: id });
    act(() => hook.result.current.setDraft('Draft ' + index));
    hook.unmount();
  }
  for (const [index, id] of ids.entries()) {
    const hook = mountDraft({ storage, conversationId: id });
    expect(hook.result.current.draft).toBe('Draft ' + index);
    hook.unmount();
  }
});

it('salvages valid drafts beside invalid slots and unsafe values', () => {
  const storage = draftStorage();
  const token = 'fixture' + 'A'.repeat(60);
  storage.setItem(currentKey, JSON.stringify({ drafts: { 'chat:good': 'Keep this draft', 'chat:': 'Invalid ID', other: 42, 'chat:token': token } }));
  const hook = mountDraft({ storage, conversationId: 'good' });
  expect(hook.result.current.draft).toBe('Keep this draft');
  act(() => hook.result.current.setDraft('New safe text'));
  expect(JSON.parse(storage.getItem(currentKey)!).drafts).toEqual({ 'chat:good': 'New safe text' });
});

it('restores v1 during a quota failure and retires it after a successful replacement', () => {
  const storage = draftStorage();
  const legacy = JSON.stringify({ conversationId: 'old', text: 'Unsent legacy text' });
  storage.setItem(legacyKey, legacy);
  const write = storage.setItem.getMockImplementation()!;
  const quotaFailure: Storage['setItem'] = (key, value) => {
    if (key === currentKey) throw new DOMException('Storage is full', 'QuotaExceededError');
    write(key, value);
  };
  storage.setItem.mockImplementation(quotaFailure);
  const hook = mountDraft({ storage, conversationId: 'old' });
  expect(hook.result.current.draft).toBe('Unsent legacy text');
  expect(storage.getItem(legacyKey)).toBe(legacy);
  storage.setItem.mockImplementation(write);
  act(() => hook.result.current.setDraft('Edited legacy text'));
  hook.unmount();

  expect(storage.getItem(legacyKey)).toBeNull();
  expect(mountDraft({ storage, conversationId: 'old' }).result.current.draft).toBe('Edited legacy text');
});

it('recovers v1 alongside malformed v2 and persists edits to a repaired v2', () => {
  const storage = draftStorage();
  storage.setItem(currentKey, '{');
  storage.setItem(legacyKey, JSON.stringify({ conversationId: 'old', text: 'Recovered legacy text' }));
  const hook = mountDraft({ storage, conversationId: 'old' });
  expect(hook.result.current.draft).toBe('Recovered legacy text');
  act(() => hook.result.current.setDraft('Saved after repairing JSON'));
  hook.unmount();

  expect(mountDraft({ storage, conversationId: 'old' }).result.current.draft).toBe('Saved after repairing JSON');
});

it('allows the next edit to replace malformed JSON when neither version can be restored', () => {
  const storage = draftStorage();
  storage.setItem(currentKey, '{');
  storage.setItem(legacyKey, '{');
  const hook = mountDraft({ storage, conversationId: 'old' });
  act(() => hook.result.current.setDraft('Saved after repairing JSON'));
  hook.unmount();

  expect(mountDraft({ storage, conversationId: 'old' }).result.current.draft).toBe('Saved after repairing JSON');
});

it('keeps the newest twenty entries and never persists a token-shaped edit', () => {
  const storage = draftStorage();
  const drafts = Object.fromEntries(Array.from({ length: 20 }, (_, index) => ['chat:id-' + index, 'Draft ' + index]));
  storage.setItem(currentKey, JSON.stringify({ drafts }));
  const hook = mountDraft({ storage, conversationId: 'new' });
  act(() => hook.result.current.setDraft('Newest draft'));
  const saved = JSON.parse(storage.getItem(currentKey)!).drafts;
  expect(Object.keys(saved)).toHaveLength(20);
  expect(saved).not.toHaveProperty('chat:id-0');
  expect(saved['chat:new']).toBe('Newest draft');

  const token = 'fixture' + 'A'.repeat(60);
  act(() => hook.result.current.setDraft(token));
  expect(storage.getItem(currentKey)).not.toContain(token);
});
