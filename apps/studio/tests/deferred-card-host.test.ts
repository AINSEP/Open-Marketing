/** @vitest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { expect, it, vi } from 'vitest';
import { chatSurfaces } from '../src/widgets/om-chat/OMChatPane.js';
import { sandboxProxyUrl } from '../src/widgets/om-chat/sandbox-proxy-url.js';

const loadHost = vi.hoisted(() => vi.fn());

vi.mock('@jini-ai/ui/mcp-ui', () => {
  loadHost();
  return { McpUiHost: ({ title }: { title: string }) => createElement('div', null, title) };
});

it('loads the embedded app host only when a card renders', async () => {
  const location = { hostname: '127.0.0.1', port: '3210', origin: 'http://127.0.0.1:3210' };
  const proxy = sandboxProxyUrl({ location });
  expect(loadHost).not.toHaveBeenCalled();

  const card = render(createElement(chatSurfaces.mcpUi.Host, {
    title: 'Connection card',
    html: '<p>Connect</p>',
    sandboxProxyUrl: proxy,
  }));
  try {
    expect(await screen.findByText('Connection card')).toBeTruthy();
    expect(loadHost).toHaveBeenCalledTimes(1);
  } finally {
    card.unmount();
  }
});
