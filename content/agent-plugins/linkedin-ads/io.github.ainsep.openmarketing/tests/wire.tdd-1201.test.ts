import { expect, it } from "vitest";
import { expectTypeOf } from "vitest";
import { encodeLinkedInReport } from "../src/reporting.js";
import type { LinkedInWireRequest } from "../src/wire.js";
import { reportCommand } from "./fixtures.js";

it("provides a body-free read request through the LinkedIn wire contract", () => {
  expectTypeOf<LinkedInWireRequest["method"]>().toEqualTypeOf<"GET" | "POST" | "PUT">();
  const wire: LinkedInWireRequest = encodeLinkedInReport({ command: reportCommand, accountId: "123" });
  expect(wire).toEqual({
    method: "GET", restliMethod: "FINDER",
    url: "https://api.linkedin.com/rest/adAnalytics?q=analytics&pivot=ACCOUNT&timeGranularity=ALL&dateRange=(start:(year:2026,month:10,day:13),end:(year:2026,month:10,day:13))&accounts=List(urn%3Ali%3AsponsoredAccount%3A123)&fields=dateRange,pivotValues,costInLocalCurrency,impressions,clicks",
  });
});
