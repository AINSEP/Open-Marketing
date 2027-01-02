/** What the chat page tells a screen slot. Absent or disabled means: draw nothing, say why. */
import { createContext } from 'react';
import type { ScreenAction, ScreenHost } from './contract.js';
import type { ScreenEngineRegistry } from './registry.js';

export interface ScreenSurface {
  /** True when the person has switched drawn screens on. */
  readonly enabled: boolean;
  /** Defaults to the engines in this build, which arrive with the screen code. */
  readonly engines?: ScreenEngineRegistry;
  readonly host: ScreenHost;
  readonly onAction: (action: ScreenAction) => void;
  /** Where screens are drawn instead of inside the reply: the Playground board while it is open. */
  readonly board?: HTMLElement | null;
}

export const ScreenSurfaceContext = createContext<ScreenSurface | null>(null);
