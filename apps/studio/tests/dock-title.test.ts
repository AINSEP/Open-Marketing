/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { testStudio, TestChatProviders } from './support/studio.js';

afterEach(() => { cleanup(); localStorage.clear(); });

async function openTitle({ title }: { title: string }) {
  const host = testStudio();
  const saved = { conversationId: 'saved', title, createdAt: 1, updatedAt: 1 };
  host.props.api.conversations = async () => ({ ok: true, value: { items: [saved], cursor: null } });
  host.props.api.conversation = async () => ({ ok: true, value: { conversation: saved, messages: [], cursor: null } });
  await host.props.session.refresh();
  await act(async () => { await host.props.session.selectConversation({ conversationId: saved.conversationId }); });
  const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  const button = () => within(view.container.querySelector<HTMLElement>('.jini-chat-pane__heading')!).getByRole('button', { name: 'Rename chat' });
  return { host, button };
}

it('makes the full title available in the header and rename box', async () => {
  const title = 'Spring launch campaign for the trail mug';
  const { host, button } = await openTitle({ title });
  try {
    await waitFor(() => expect(button().textContent).toBe(title));
    expect(button().hasAttribute('title')).toBe(false);
    fireEvent.click(button());
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Rename chat' }).value).toBe(title);
  } finally { cleanup(); host.dispose(); }
});

it('shows a short header title whole, with no tooltip', async () => {
  const { host, button } = await openTitle({ title: 'Trail mug ads' });
  try {
    await waitFor(() => expect(button().textContent).toBe('Trail mug ads'));
    expect(button().hasAttribute('title')).toBe(false);
  } finally { cleanup(); host.dispose(); }
});

it('starts a new chat from a header button, without opening chat history', async () => {
  const { host, button } = await openTitle({ title: 'Trail mug ads' });
  const create = vi.spyOn(host.props.session, 'newConversation').mockResolvedValue(undefined);
  try {
    const header = button().closest<HTMLElement>('.jini-chat-pane__header')!;
    const start = within(header).getByRole('button', { name: 'New chat' });
    expect(start.getAttribute('title')).toBe('New chat');
    // The buttons sit beside the heading, not inside it.
    const heading = within(header).getByRole('heading', { name: 'Trail mug ads' });
    expect(heading.contains(start)).toBe(false);
    await waitFor(() => expect(start.hasAttribute('disabled')).toBe(false));
    fireEvent.click(start);
    expect(create).toHaveBeenCalledOnce();
  } finally { cleanup(); host.dispose(); }
});
