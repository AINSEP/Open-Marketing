import { expect, it } from "vitest";
import type { AppError, CampaignKey, MetricBatch } from "@open-marketing/contracts";
import { campaignResults, campaignResultsSchema, createMemoryMetricsRepo } from "../index.js";
import type { CampaignResults, MetricDay, MetricsRepoPort, VerifiedLeadCountsPort } from "../index.js";
import { context, metricsBatch, metricsClock, metricsNow, metricsQuery, metricsRequest } from "./fixtures.js";

const campaign = { pluginId: metricsQuery.pluginId, accountId: metricsQuery.accountId, vendorCampaignId: "campaign-1" };
const storageError = { code: "unavailable", message: "Partition replica offline", retryable: true } satisfies AppError;
const cancellation = { ok: false, error: { code: "cancelled", message: "Reporting cancelled", retryable: false } };

function namedCohort(required: { batch: MetricBatch; campaigns: CampaignKey[]; result?: Awaited<ReturnType<VerifiedLeadCountsPort["cohort"]>> }): VerifiedLeadCountsPort {
  const { batch, campaigns } = required;
  return { async cohort(input) {
    expect(input).toEqual({ context, pluginId: batch.pluginId, accountId: batch.accountId, campaigns, days: batch.days, timezone: batch.timezone });
    return required.result ?? { ok: true, value: { counts: [{ campaign, count: 3 }], unattributed: 2 } };
  } };
}

async function seed(required: { batch?: MetricBatch; cohorts?: VerifiedLeadCountsPort } = {}) {
  const batch = required.batch ?? metricsBatch;
  const repo = createMemoryMetricsRepo({});
  const request = metricsRequest({ batch });
  expect(await repo.append({ context, request, batch })).toEqual({ ok: true, value: { syncId: "sync-1", status: "stored" } });
  const query = { ...metricsQuery, days: batch.days };
  const leads = required.cohorts ?? namedCohort({ batch, campaigns: [campaign] });
  return { context, query, repo, leads, clock: metricsClock };
}

type Fixture = Awaited<ReturnType<typeof seed>>;
type Result = Awaited<ReturnType<typeof campaignResults>>;

function value({ result }: { result: Result }): CampaignResults {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

it("returns every missing calendar date and null metadata for an empty week", async () => {
  const fixture = await seed();
  const days = { start: "2026-10-04", end: "2026-10-11" };
  const query = { ...metricsQuery, days };
  expect(await campaignResults({ ...fixture, query })).toEqual({ ok: true, value: {
    query, currency: null, timezone: null, mapping: null, campaigns: [], complete: false,
    missingDays: ["2026-10-04", "2026-10-05", "2026-10-06", "2026-10-07", "2026-10-08", "2026-10-09", "2026-10-10"],
    attributionModel: "last_paid_touch_30d.v1", workspaceUnattributed: { status: "unavailable", reason: "unavailable" },
    observations: [], periodReach: [],
  } });
});

it("preserves the seven account-local dates and cohort timezone across DST and date-line cases", async () => {
  const cases = [
    { timezone: "America/Los_Angeles", start: "2026-10-30", end: "2026-11-06", dates: [
      "2026-10-30", "2026-10-31", "2026-11-01", "2026-11-02", "2026-11-03", "2026-11-04", "2026-11-05",
    ] },
    { timezone: "Europe/Berlin", start: "2026-03-26", end: "2026-04-02", dates: [
      "2026-03-26", "2026-03-27", "2026-03-28", "2026-03-29", "2026-03-30", "2026-03-31", "2026-04-01",
    ] },
    { timezone: "Pacific/Kiritimati", start: "2026-12-28", end: "2027-01-04", dates: [
      "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03",
    ] },
  ];
  for (const { timezone, start, end, dates } of cases) {
    const retrievedAt = Date.parse(end + "T12:00:00Z");
    const batch = {
      ...metricsBatch, timezone, days: { start, end }, retrievedAt, dataThrough: retrievedAt - 100,
      rows: [{ ...metricsBatch.rows[0]!, day: start }],
    };
    const fixture = await seed({ batch });
    const query = { ...fixture.query, connectionId: "reconnected" };
    const result = value({ result: await campaignResults({ ...fixture, query, clock: { now: () => retrievedAt + 250 } }) });
    expect({ timezone: result.timezone, days: result.observations.map(observation => observation.day), complete: result.complete, missingDays: result.missingDays }).toEqual({
      timezone, days: dates, complete: true, missingDays: [],
    });
    expect(result.campaigns.map(row => [row.campaign, row.verifiedLeads])).toEqual([[campaign, { status: "available", count: 3 }]]);
  }
});

it("keeps a week incomplete when every day exists but the source marks its partitions incomplete", async () => {
  const fixture = await seed({ batch: { ...metricsBatch, complete: false } });
  const result = value({ result: await campaignResults(fixture) });
  expect([result.complete, result.missingDays, result.observations.map(day => [day.day, day.complete])]).toEqual([
    false, [], [["2026-10-01", false], ["2026-10-02", false]],
  ]);
});

it("round-trips campaign results while preserving exact sums and normalized ratios", async () => {
  const [first, second] = metricsBatch.rows;
  const rows = [first!, { ...second!, metrics: { ...second!.metrics, spend: "8" } }];
  const fixture = await seed({ batch: { ...metricsBatch, rows } });
  const result = value({ result: await campaignResults(fixture) });
  expect(campaignResultsSchema.parse(JSON.parse(JSON.stringify(result)))).toEqual(result);
  expect(result.campaigns).toEqual([{
    campaign, vendorSource: "report.metrics.v1", leadSource: "om_verified_creation_cohort",
    metrics: { spend: "9007199254741001", impressions: "30", clicks: "5", vendorConversions: "1000000", vendorConversionValue: "0" },
    ratios: {
      ctr: { status: "exact", numerator: "5", denominator: "30" },
      cpcMicros: { status: "exact", numerator: "9007199254741001", denominator: "5" },
      cpmMicros: { status: "exact", numerator: "9007199254741001000", denominator: "30" },
      vendorCpaMicros: { status: "exact", numerator: "9007199254741001000000", denominator: "1000000" },
      vendorRoas: { status: "exact", numerator: "0", denominator: "9007199254741001" },
    },
    verifiedLeads: { status: "available", count: 3 },
  }]);
  expect(result.periodReach).toEqual([{ syncId: "sync-1", days: metricsBatch.days, reach: metricsBatch.reach }]);
});

it("keeps an unknown supported spend cell unknown when a second day has exact spend", async () => {
  const rows = [{ ...metricsBatch.rows[0]!, metrics: { ...metricsBatch.rows[0]!.metrics, spend: null } }, metricsBatch.rows[1]!];
  const fixture = await seed({ batch: { ...metricsBatch, rows } });
  const [row] = value({ result: await campaignResults(fixture) }).campaigns;
  expect([row?.metrics.spend, row?.ratios.cpcMicros]).toEqual([null, { status: "unavailable" }]);
});

it("keeps vendor evidence when the cohort is temporarily unavailable and recovers it on retry", async () => {
  const fixture = await seed();
  const failed = namedCohort({ batch: metricsBatch, campaigns: [campaign], result: { ok: false, error: storageError } });
  const first = value({ result: await campaignResults({ ...fixture, leads: failed }) });
  const retry = value({ result: await campaignResults(fixture) });
  expect([first.campaigns[0]?.metrics, first.campaigns[0]?.verifiedLeads, first.workspaceUnattributed]).toEqual([
    retry.campaigns[0]?.metrics, { status: "unavailable", reason: "unavailable" }, { status: "unavailable", reason: "unavailable" },
  ]);
  expect(retry.workspaceUnattributed).toEqual({ status: "available", count: 2 });
});

it("preserves an explicit zero and includes a lead-only campaign with unknown vendor metrics", async () => {
  const leadOnly = { ...campaign, vendorCampaignId: "cohort-only" };
  const leads = namedCohort({ batch: metricsBatch, campaigns: [campaign], result: {
    ok: true, value: { counts: [{ campaign, count: 0 }, { campaign: leadOnly, count: 6 }], unattributed: 1 },
  } });
  const fixture = await seed({ cohorts: leads });
  const result = value({ result: await campaignResults(fixture) });
  expect(result.campaigns.map(row => [row.campaign, row.metrics, row.verifiedLeads])).toEqual([
    [campaign, { spend: "9007199254741000", impressions: "30", clicks: "5", vendorConversions: "1000000", vendorConversionValue: "0" }, { status: "available", count: 0 }],
    [leadOnly, { spend: null, impressions: null, clicks: null, vendorConversions: null, vendorConversionValue: null }, { status: "available", count: 6 }],
  ]);
});

it("returns the exact partition-store error and recovers with the same query", async () => {
  const fixture = await seed();
  const outage: MetricsRepoPort = { ...fixture.repo, async readDays(input, options) {
    const available = await fixture.repo.readDays(input, options);
    return available.ok ? { ok: false, error: storageError } : available;
  } };
  expect(await campaignResults({ ...fixture, repo: outage })).toEqual({ ok: false, error: storageError });
  const result = value({ result: await campaignResults(fixture) });
  expect(result.observations.map(day => [day.day, day.syncId])).toEqual([["2026-10-01", "sync-1"], ["2026-10-02", "sync-1"]]);
});

function alterDays(required: { fixture: Fixture; change: (input: { days: readonly MetricDay[] }) => readonly MetricDay[] }): MetricsRepoPort {
  const { repo } = required.fixture;
  return { ...repo, async readDays(input, options) {
    const result = await repo.readDays(input, options);
    return result.ok ? { ok: true, value: required.change({ days: result.value }) } : result;
  } };
}

it("rejects a duplicate day even when both observations have the same source", async () => {
  const fixture = await seed();
  const repo = alterDays({ fixture, change: ({ days }) => [...days, days[0]!] });
  expect(await campaignResults({ ...fixture, repo })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Duplicate reporting day", retryable: false },
  });
});

it("rejects a well-formed partition with a retrieval time after the reporting clock", async () => {
  const fixture = await seed();
  const repo = alterDays({ fixture, change: ({ days }) => days.map(day => ({ ...day, batch: { ...day.batch, retrievedAt: metricsNow + 1 } })) });
  expect(await campaignResults({ ...fixture, repo })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Invalid reporting partition", retryable: false },
  });
});

it("rejects a partition whose rows belong to another day in the batch window", async () => {
  const fixture = await seed();
  const repo = alterDays({ fixture, change: ({ days }) => [{ ...days[0]!, batch: metricsBatch }] });
  expect(await campaignResults({ ...fixture, repo })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Invalid reporting partition", retryable: false },
  });
});

it("rejects a provider's exact reach evidence for a different exclusive end date", async () => {
  const fixture = await seed();
  const repo: MetricsRepoPort = { ...fixture.repo, async readReach(input, options) {
    const result = await fixture.repo.readReach(input, options);
    return result.ok ? { ok: true, value: result.value.map(row => ({ ...row, days: { ...row.days, end: "2026-10-04" } })) } : result;
  } };
  expect(await campaignResults({ ...fixture, repo })).toEqual({
    ok: false, error: { code: "invalid_input", message: "Reach window does not match query", retryable: false },
  });
});

it("returns the reach repository failure without publishing a partial report", async () => {
  const fixture = await seed();
  const repo: MetricsRepoPort = { ...fixture.repo, async readReach(input, options) {
    const result = await fixture.repo.readReach(input, options);
    return result.ok ? { ok: false, error: storageError } : result;
  } };
  expect(await campaignResults({ ...fixture, repo })).toEqual({ ok: false, error: storageError });
});

it("finishes the original report when the caller edits its query while the day read is pending", async () => {
  const fixture = await seed();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const repo: MetricsRepoPort = { ...fixture.repo, async readDays(input, options) {
    entered.resolve();
    await release.promise;
    return fixture.repo.readDays(input, options);
  } };
  const query = structuredClone(fixture.query);
  const pending = campaignResults({ ...fixture, query, repo });
  await entered.promise;
  query.days = { start: "2026-10-03", end: "2026-10-04" };
  release.resolve();
  const original = value({ result: await pending });
  expect([original.query.days, original.observations.map(day => day.day)]).toEqual([
    metricsBatch.days, ["2026-10-01", "2026-10-02"],
  ]);
  const changed = value({ result: await campaignResults({ ...fixture, query }) });
  expect([changed.query.days, changed.missingDays]).toEqual([query.days, ["2026-10-03"]]);
});

it("cancels a report when the deadline fires while its cohort lookup is pending", async () => {
  const fixture = await seed();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = new AbortController();
  const leads: VerifiedLeadCountsPort = { async cohort(input, options) {
    const result = await fixture.leads.cohort(input, options);
    entered.resolve();
    await release.promise;
    return result;
  } };
  const repo: MetricsRepoPort = { ...fixture.repo, async readReach(input) {
    return fixture.repo.readReach(input);
  } };
  const pending = campaignResults({ ...fixture, leads, repo }, { signal: deadline.signal });
  await entered.promise;
  deadline.abort(new DOMException("Deadline elapsed", "TimeoutError"));
  release.resolve();
  expect(await pending).toEqual(cancellation);
});

// Regression: a deadline that fires while exact reach is pending cancels the report instead of publishing late results.
it("cancels the report when the deadline fires while exact reach is pending", async () => {
  const fixture = await seed();
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const deadline = new AbortController();
  const repo: MetricsRepoPort = { ...fixture.repo, async readReach(input, options) {
    const result = await fixture.repo.readReach(input, options);
    entered.resolve();
    await release.promise;
    return result;
  } };
  const pending = campaignResults({ ...fixture, repo }, { signal: deadline.signal });
  await entered.promise;
  deadline.abort(new DOMException("Deadline elapsed", "TimeoutError"));
  release.resolve();
  expect(await pending).toEqual(cancellation);
});

it("rejects an inverted reporting query even when no day matches it", async () => {
  const fixture = await seed();
  const query = { ...metricsQuery, days: { start: "2026-10-03", end: "2026-10-01" } };
  const result = await campaignResults({ ...fixture, query });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});

it("rejects missing caller trace identity while keeping the stored evidence readable", async () => {
  const fixture = await seed();
  const result = await campaignResults({ ...fixture, context: { ...context, traceId: "" } });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
  const retry = value({ result: await campaignResults(fixture) });
  expect(retry.observations.map(row => row.syncId)).toEqual(["sync-1", "sync-1"]);
});

it("cancels when a timed-out day read returns an invalid partition", async () => {
  const fixture = await seed();
  const signal = AbortSignal.timeout(15);
  const expired = new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
  const repo: MetricsRepoPort = { ...fixture.repo, async readDays(input, options) {
    const result = await fixture.repo.readDays(input, options);
    await expired;
    return result.ok ? { ok: true, value: [...result.value, result.value[0]!] } : result;
  } };
  expect(await campaignResults({ ...fixture, repo }, { signal })).toEqual(cancellation);
  expect(signal.reason.name).toBe("TimeoutError");
});

it("rejects an invalid persisted sync identity even when its data is otherwise valid", async () => {
  const fixture = await seed();
  const repo = alterDays({ fixture, change: ({ days }) => days.map(row => ({ ...row, previousSyncId: "" })) });
  const result = await campaignResults({ ...fixture, repo });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});

it("rejects a reach observation with an invalid sync identity", async () => {
  const fixture = await seed();
  const repo: MetricsRepoPort = { ...fixture.repo, async readReach(input, options) {
    const result = await fixture.repo.readReach(input, options);
    return result.ok ? { ok: true, value: result.value.map(row => ({ ...row, syncId: "" })) } : result;
  } };
  const result = await campaignResults({ ...fixture, repo });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});

it("rejects fractional cohort evidence instead of treating it as verified leads", async () => {
  const cohorts = namedCohort({ batch: metricsBatch, campaigns: [campaign], result: {
    ok: true, value: { counts: [{ campaign, count: 0.5 }], unattributed: 0 },
  } });
  const fixture = await seed({ cohorts });
  const result = await campaignResults(fixture);
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});
