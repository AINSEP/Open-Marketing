/** @vitest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { createStudioApp } from '../src/index.js';
import { testRuntime } from './support/runtime.js';

it.each([401, 403])('shows sign-in recovery when the reconnect returns %s', async status => {
  const source = Object.assign(new EventTarget(), { close: vi.fn() });
  const container = document.createElement('div');
  document.body.append(container);
  let view: ReturnType<typeof render> | undefined;
  const attached = JSON.stringify({ type: 'attached', sessionId: 'original', bindToken: 'fixture' });
  const streamFetch = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response('data: ' + attached + '\n\n', { headers: { 'content-type': 'text/event-stream' } }))
    .mockResolvedValue(new Response(null, { status }));
  const app = createStudioApp({
    root: { render(children: ReactNode) { if (view) view.rerender(children); else view = render(children, { container }); },
      unmount() { view?.unmount(); } },
    browser: null,
    runtime: testRuntime().runtime,
    frontend: { root: container, reducedMotion: () => true, scroll: vi.fn(),
      transport: { baseUrl: '', fetchStream: streamFetch, openStream: () => source as unknown as EventSource } },
  });
  try {
    await act(async () => { app.start(); });
    await act(async () => { source.dispatchEvent(new Event('error')); });
    expect(await screen.findByText('Open Marketing restarted. Sign in again')).toBeDefined();
    expect(screen.getByRole('link', { name: 'Get sign-in instructions' }).getAttribute('href')).toBe('/signin');
    expect(streamFetch).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => { app.stop(); });
    container.remove();
  }
});
