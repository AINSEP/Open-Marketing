/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Playground } from '../src/pages/playground/index.js';
import { renderWithStudioUi as render } from './support/render.js';

afterEach(cleanup);

// OM-QA-V1: the empty Playground offered Clear canvas, Ask the assistant and Open the assistant at once.
// Its one starter now drafts a concrete chart request instead of only opening the dock.
it('offers one starter on the empty Playground that drafts a chart request', () => {
  const onPrompt = vi.fn(), onOpenAssistant = vi.fn();
  render(createElement(Playground, { onOpenAssistant, onPrompt }));
  const empty = screen.getByText('Ask the assistant to draw a chart or table. It will appear here.').closest('.playground-empty-state') as HTMLElement;
  expect(within(empty).getAllByRole('button').map(button => button.textContent)).toStrictEqual(['Ask for a chart']);
  fireEvent.click(within(empty).getByRole('button', { name: 'Ask for a chart' }));
  expect(onPrompt).toHaveBeenCalledWith({ text: 'Draw a chart of my marketing results from the last 30 days.' });
  expect(onOpenAssistant).not.toHaveBeenCalled();
});

it('offers to connect an AI when none is connected, keeping the starter', () => {
  const settings = { ready: false, settings: { mode: 'sandbox' } } as unknown as Parameters<typeof Playground>[0]['settings'];
  render(createElement(Playground, { settings, onOpenAssistant: vi.fn(), onPrompt: vi.fn() }));
  expect(screen.getByRole('link', { name: 'Set up AI' }).getAttribute('href')).toBe('#workspaces?setup=ai');
  expect(screen.getByRole('button', { name: 'Ask for a chart' })).toBeTruthy();
});

it('keeps the board actions to two named icon controls', () => {
  const onOpenAssistant = vi.fn();
  render(createElement(Playground, { onOpenAssistant, onPrompt: vi.fn() }));
  const ask = screen.getByRole('button', { name: 'Ask the assistant' });
  expect(ask.textContent).toBe('');
  expect(screen.getByRole('button', { name: 'Clear canvas' }).textContent).toBe('');
  fireEvent.click(ask);
  expect(onOpenAssistant).toHaveBeenCalledOnce();
});
