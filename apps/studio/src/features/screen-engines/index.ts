/** Drawn-screen feature. Chat composes these; only ./openui knows which library draws. What reads and
 * draws a screen is not exported here: it loads through ./loader.js when a screen first needs it. */
export type { ScreenAction, ScreenEngine, ScreenEngineEntry, ScreenEngineRef, ScreenError, ScreenErrorCode, ScreenHost, ScreenProps } from './contract.js';
export { screenSlotName, screenSlotKey, hasScreenReply } from './slot.js';
export { screenTransport } from './transport.js';
export { screenRuntime } from './loader.js';
export { useScreenRuntime } from './loader.hooks.js';
export { drawnScreensKey, readDrawnScreens, saveDrawnScreens } from './preference.js';
export { createScreenEngineRegistry, screenEngines, openUiEntry, type ScreenEngineRegistry } from './registry.js';
export { ScreenSurfaceContext, type ScreenSurface } from './context.js';
export { ScreenSlot } from './ScreenSlot.js';
export { defaultScreenConfig, type ScreenAppConfig } from './config.js';
