import { createMemoryBrowserDriver } from "../index.js";
import { browserDriverSuite, driverSuitePage } from "./driver-suite.js";

const url = "http://localhost:4100/";
const frameUrl = "http://127.0.0.1:4101/frame";
browserDriverSuite({ expectedMissing: [], name: "memory browser driver", create: async () => ({ driver: createMemoryBrowserDriver({ pages: { [url]: driverSuitePage({ url, frameUrl }) } }), url, frameUrl }) });
