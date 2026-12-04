import { render } from '@testing-library/react';
import type { RenderOptions } from '@testing-library/react';
import type { ReactElement } from 'react';
import { TestStudioUi } from './studio.js';

/** Retains Testing Library's render ABI so fixture rerenders keep the host kit mounted. */
export function renderWithStudioUi(ui: ReactElement, options?: RenderOptions) {
  return render(ui, { wrapper: TestStudioUi, ...options });
}
