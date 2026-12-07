import { PolicyRepoPortSuite, PolicyObserverPortSuite } from "@open-marketing/policy/testing";
import { createMemoryPolicyRepo } from "../../index.js";
import { memoryObserver } from "../fixtures.js";

PolicyRepoPortSuite({ name: "memory", create: () => ({ port: createMemoryPolicyRepo({}) }) });

PolicyObserverPortSuite({ create: memoryObserver });
