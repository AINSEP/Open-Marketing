/** Sole public plugin entry: the OM BrowserDriver backend over the AINSEP companion. Imports and factories perform no I/O. */
export { createBrowserBackend, ainsepCapabilities, ainsepSettingsSchema } from "./driver.js";
export { probeCompanionInstallation } from "./companion.js";
export type { AinsepSettings } from "./driver.js";
export type { AinsepChannelPort } from "./session.js";
