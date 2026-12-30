/** What the chat page tells a screen slot. Absent or disabled means: draw nothing, say why. */
import { createContext } from 'react';
import type { ScreenAction, ScreenHost } from './contract.js';
import type { ScreenEngineRegistry } from './registry.js';

export interface ScreenSurface {
  /** True only on the full chat page with drawn screens switched on. */
  readonly enabled: boolean;
  readonly engines: ScreenEngineRegistry;
  readonly host: ScreenHost;
  readonly onAction: (action: ScreenAction) => void;
}

export const ScreenSurfaceContext = createContext<ScreenSurface | null>(null);
