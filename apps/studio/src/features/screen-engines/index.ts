/** Drawn-screen feature. Chat composes these; only ./openui knows which library draws. */
export type { ScreenAction, ScreenEngine, ScreenEngineEntry, ScreenEngineRef, ScreenError, ScreenErrorCode, ScreenHost, ScreenProps } from './contract.js';
export { screenFence, splitReply, createReplySplitter } from './reply.js';
export { screenSlotName, screenSlotKey } from './events.js';
export { screenTransport, screenMessage } from './transport.js';
export { drawnScreensKey, readDrawnScreens, saveDrawnScreens } from './preference.js';
export { createScreenEngineRegistry, screenEngines, openUiEntry, type ScreenEngineRegistry } from './registry.js';
export { ScreenSurfaceContext, type ScreenSurface } from './context.js';
export { runScreenAction, type ScreenActionPorts } from './actions.js';
export { ScreenSlot } from './ScreenSlot.js';
export { screenWords } from './ScreenSlot.hooks.js';
export { defaultScreenConfig, type ScreenAppConfig } from './config.js';
