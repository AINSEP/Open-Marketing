import { AccountBindingLookupPortSuite, WorkspaceRepoPortSuite } from "@open-marketing/workspaces/testing";
import { createSqlHarness } from "../sql-fixture.js";
WorkspaceRepoPortSuite({ create: () => createSqlHarness({}) });
AccountBindingLookupPortSuite({ create: () => createSqlHarness({}) });
