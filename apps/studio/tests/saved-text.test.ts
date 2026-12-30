/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';
import { Shell } from '../src/app/shell/Shell.js';
import { renderSaveReply } from '../src/widgets/om-chat/SaveReply.js';

afterEach(cleanup);

it('saves one assistant reply and copies it from the Creative tab', async () => {
  const host = testStudio({ hashRoutes: true });
  const reply = { id: 'reply-1', role: 'assistant' as const, content: 'Thanks for joining.\nHere is a welcome note.' };
  const stored = { id: 'chat-reply:reply-1', title: 'Thanks for joining.', text: reply.content, updatedAt: 0 };
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockImplementation(async ({ call }) => ({
    ok: true, value: { status: 'completed', output: call.name === 'om_copy_save' ? stored : { items: [stored], cursor: null } },
  }));
  const { runtime } = host.props;
  const api = { ...host.props.api, tool };
  const writeText = vi.fn().mockResolvedValue(undefined);
  const oldClipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  try {
    const renderAction = renderSaveReply({ api, runtime });
    expect(renderAction({ ...reply, role: 'user' })).toBeNull();
    render(createElement('div', null, renderAction(reply)));
    fireEvent.click(screen.getByRole('button', { name: 'Save reply' }));
    await screen.findByText('Reply saved.');
    expect(tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({
      name: 'om_copy_save', input: { id: stored.id, title: stored.title, text: stored.text },
    }) }));
    cleanup();

    render(createElement(Shell, { ...host.props, api }));
    window.location.hash = '#creative?tab=saved-text';
    await screen.findByRole('heading', { name: stored.title });
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByText('Copied.');
    expect(writeText).toHaveBeenCalledWith(reply.content);
  } finally {
    if (oldClipboard) Object.defineProperty(navigator, 'clipboard', oldClipboard);
    else Reflect.deleteProperty(navigator, 'clipboard');
    host.dispose();
  }
});
