import { fireEvent, render, screen, within } from '@testing-library/react';
import type { RenderOptions } from '@testing-library/react';
import type { ReactElement } from 'react';
import { TestStudioUi } from './studio.js';

/** Retains Testing Library's render ABI so fixture rerenders keep the host kit mounted. */
export function renderWithStudioUi(ui: ReactElement, options?: RenderOptions) {
  return render(ui, { wrapper: TestStudioUi, ...options });
}

export function openChatSettings({ label = 'Chat settings' }: { label?: string } = {}) {
  fireEvent.click(screen.getByRole('button', { name: label }));
  fireEvent.click(within(screen.getByRole('menu', { name: label })).getByRole('menuitem'));
}
