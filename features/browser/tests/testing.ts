/** Test-only public entry (`@open-marketing/browser/testing`): shared contract suites every backend plugin and the server adapters run. */
export { browserDriverSuite, driverSuiteHtml, driverSuitePage, DRIVER_SUITE_FRAME_HTML } from "./driver-suite.js";
export { browserSettingsSuite } from "./settings-suite.js";
export { memoryPostingAccounts, postingAccountSuite } from "./posting-account-suite.js";
export type { FakePage } from "../index.js";
