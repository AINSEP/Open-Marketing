/** OM's own boundary for drawn screens. Nothing here names or imports a drawing library. */
import type { ComponentType } from 'react';

/** Saved with every drawn screen, so a later build knows which engine can draw it. */
export interface ScreenEngineRef { readonly id: string; readonly version: string }

/** What a screen can ask the app to do. A screen has no tools: anything that spends, posts, sends or
 * deletes goes to the assistant as a message, and the usual approval card applies there. */
export type ScreenAction =
  | { readonly type: 'send_to_assistant'; readonly message: string; readonly values?: Readonly<Record<string, unknown>> }
  | { readonly type: 'open_link'; readonly url: string };

export type ScreenErrorCode = 'invalid' | 'cut_off' | 'crashed';
export interface ScreenError { readonly code: ScreenErrorCode; readonly detail?: string }

/** Everything the app hands an engine. An engine reads no app state and loads nothing the app did not allow. */
export interface ScreenHost {
  readonly colorScheme: 'light' | 'dark';
  /** Map tile style. The host that serves it receives the viewed area. */
  readonly mapStyleUrl: string;
  /** The URL to load for an image the model named, or null to load nothing. */
  resolveImage(required: { url: string }): string | null;
}

export interface ScreenProps {
  /** The screen's source so far, without the OM fence. */
  readonly source: string;
  readonly streaming: boolean;
  readonly host: ScreenHost;
  readonly onAction: (action: ScreenAction) => void;
  /** null clears an earlier error. */
  readonly onError: (required: { error: ScreenError | null }) => void;
}

export interface ScreenEngine extends ScreenEngineRef {
  /** Model instructions for this engine, including how to fence a screen. */
  readonly instructions: string;
  /** Draws what it can of `source`. It reports problems through onError and never throws them away. */
  readonly Screen: ComponentType<ScreenProps>;
}

/** An engine the app can load on demand. */
export interface ScreenEngineEntry extends ScreenEngineRef { load(): Promise<ScreenEngine> }
