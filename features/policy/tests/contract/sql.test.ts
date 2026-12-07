import { PolicyRepoPortSuite } from "@open-marketing/policy/testing";
import { createSqlPolicyRepo } from "../../index.js";
import { sqliteFixture } from "../sql-fixture.js";

PolicyRepoPortSuite({ name: "SQLite", create: () => {
  const fixture = sqliteFixture();
  return { port: createSqlPolicyRepo({ pool: fixture.pool }), close: fixture.close };
} });
