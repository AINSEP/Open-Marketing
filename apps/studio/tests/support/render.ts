import { UiKitProvider } from '@jini-ai/ui';
import { render } from '@testing-library/react';
import type { RenderOptions } from '@testing-library/react';
import { createElement, type ReactElement, type ReactNode } from 'react';
import { createStudioUiKit } from '../../src/shared/ui/studio-ui-kit.js';

function StudioUiWrapper({ children }: { children?: ReactNode }) {
  return createElement(UiKitProvider, { kit: createStudioUiKit({ doc: document }), children });
}

/** Retains Testing Library's render ABI so fixture rerenders keep the host kit mounted. */
export function renderWithStudioUi(ui: ReactElement, options?: RenderOptions) {
  return render(ui, { ...options, wrapper: StudioUiWrapper });
}
