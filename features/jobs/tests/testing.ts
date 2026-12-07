/** Test-only entry for shared port conformance suites. */
export {
  JobRepoPortSuite,
  JobDispatchPortSuite,
  JobAuthorizationPortSuite,
  JobObserverPortSuite,
} from "./contract/port-suites.js";
export { DomainIntentSuite } from "./contract/intent-suite.js";
export { OutboxStoreSuite } from "./contract/store-suite.js";
export { JobServiceSuite } from "./contract/service-suite.js";
