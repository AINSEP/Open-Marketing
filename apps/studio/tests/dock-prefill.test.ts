/** @vitest-environment jsdom */
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { TestChatProviders, testStudio } from './support/studio.js';

afterEach(() => { cleanup(); localStorage.clear(); });

const placeholder = 'Ask the assistant to do something…';
const draft = 'Draw a chart of my marketing results from the last 30 days.';

/** Open the dock as the Shell does on a fresh page load, then deliver the workspace: hydration replaces
 * the transcript (and so the composer) before the dock becomes available. */
async function bootDock(input: { prefill?: { text: string }; focusRequest?: number }) {
  const host = testStudio();
  const pane = ({ available }: { available: boolean }) =>
    createElement(OMChatPane, { ...host.props, ...input, sample: true, available, open: true, toggle() {} });
  const view = render(pane({ available: false }), { wrapper: TestChatProviders });
  await screen.findByPlaceholderText(placeholder);
  const snapshot = await host.props.api.snapshot({ signal: new AbortController().signal });
  if (!snapshot.ok) throw new Error('Sample snapshot failed.');
  act(() => { host.props.session.hydrate({ input: snapshot.value }); });
  view.rerender(pane({ available: true }));
  return { host, view, pane };
}

// bug#7845: Playground's "Ask for a chart", pressed before the workspace loaded, left the box empty.
it('keeps a prefill asked for before the workspace loaded, exactly once', async () => {
  const { host, view, pane } = await bootDock({ prefill: { text: draft } });
  try {
    await waitFor(() => expect(screen.getByPlaceholderText(placeholder)).toHaveProperty('value', draft));
    view.rerender(pane({ available: true }));
    expect(screen.getByPlaceholderText(placeholder)).toHaveProperty('value', draft);
  } finally { host.dispose(); }
});

it('honours a composer focus request made before the workspace loaded', async () => {
  const { host } = await bootDock({ focusRequest: 1 });
  try {
    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText(placeholder)));
  } finally { host.dispose(); }
});
