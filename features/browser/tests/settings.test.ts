import { createMemoryBrowserSettings } from "../index.js";
import { browserSettingsSuite } from "./settings-suite.js";

browserSettingsSuite({ name: "memory browser settings", create: async () => createMemoryBrowserSettings() });
