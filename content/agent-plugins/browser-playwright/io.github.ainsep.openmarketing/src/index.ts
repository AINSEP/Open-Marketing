/** Sole public plugin entry: the OM BrowserDriver backend for the in-app browser window. Imports and factories perform no I/O;
 * playwright-core loads on the first call. */
export { createBrowserBackend, inappCapabilities } from "./driver.js";
export { createCdpBridge } from "./cdp-bridge.js";
export type { CdpRelayCommand, CdpRelayEvent, CdpRelayPort, CdpRelayReply, OpenCdpRelay } from "./relay.js";
