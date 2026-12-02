import { expect, it } from "vitest";
import {
  abReadoutInputSchema, calculateCreativeFatigue, calculateExperimentSampleSize, creativeFatigueInputSchema,
  readExperiment, sampleSizeInputSchema,
} from "../index.js";
import type { AbReadoutInput, CreativeFatigueInput, Outcome } from "../index.js";

const fullExperiment: AbReadoutInput = {
  baseline: 0.1, absoluteLift: 0.02, currency: "USD", targetCplMicros: "100",
  control: { assignedUnits: 100000, qualifiedLeads: 10000, spend: "1000000" },
  treatment: { assignedUnits: 100000, qualifiedLeads: 12000, spend: "1200001" },
  observationComplete: true, randomizedAssignment: true, guardrailsPassed: true,
};
const baselinePeriod: CreativeFatigueInput["previous"] = {
  days: { start: "2028-02-22", end: "2028-02-29" },
  metrics: { spend: "10000", impressions: "1000", clicks: "100" }, reach: "500", qualifiedLeads: 20, complete: true,
};
const nextPeriod: CreativeFatigueInput["current"] = {
  ...baselinePeriod, days: { start: "2028-02-29", end: "2028-03-07" },
  metrics: { spend: "20000", impressions: "2000", clicks: "100" }, reach: "400",
};
const windows: CreativeFatigueInput = { previous: baselinePeriod, current: nextPeriod, unchangedSetup: true, currency: "USD", targetCplMicros: "500" };

function value<T>({ result }: { result: Outcome<T> }): T {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}

it("rounds the reference sample size up and decreases it as seeded absolute lifts increase", () => {
  const reference = value({ result: calculateExperimentSampleSize({ baseline: 0.1, absoluteLift: 0.02 }) });
  expect(reference.status === "sized" && reference.sampleSizePerArm).toBe(3841);
  let seed = 922;
  for (let index = 0; index < 24; index++) {
    seed = (seed * 48271) % 2147483647;
    const baseline = (5 + seed % 55) / 100;
    const low = value({ result: calculateExperimentSampleSize(sampleSizeInputSchema.parse({ baseline, absoluteLift: 0.02 })) });
    const high = value({ result: calculateExperimentSampleSize(sampleSizeInputSchema.parse({ baseline, absoluteLift: 0.08 })) });
    if (low.status !== "sized" || high.status !== "sized") throw new Error("Expected both seeded designs to be feasible");
    expect(low.sampleSizePerArm).toBeGreaterThan(high.sampleSizePerArm);
  }
});

it("rejects a seeded series whose treatment probability is one or higher", () => {
  let seed = 73;
  for (let index = 0; index < 24; index++) {
    seed = (seed * 48271) % 2147483647;
    const baseline = (1 + seed % 15) / 16;
    const input = { baseline, absoluteLift: 1 - baseline + (index % 2) / 16 };
    expect(calculateExperimentSampleSize(input)).toEqual({
      ok: false, error: { code: "invalid_input", message: "Invalid experiment sizing input", retryable: false },
    });
  }
});

it("withholds a sample plan above one billion units per arm", () => {
  expect(calculateExperimentSampleSize({ baseline: 0.5, absoluteLift: 0.00001 })).toEqual({ ok: true, value: {
    status: "insufficient_data",
    method: "two_proportions_normal_approximation_equal_allocation_alpha_0.05_two_sided_power_0.80_no_continuity_correction",
    reasons: ["required_sample_too_large"],
  } });
});

it("preserves the signed difference and reversed z score when swapping completed seeded allocations", () => {
  let seed = 144;
  for (let index = 0; index < 20; index++) {
    seed = (seed * 48271) % 2147483647;
    const increase = 2000 + seed % 1000;
    const treatment = { ...fullExperiment.treatment, qualifiedLeads: fullExperiment.control.qualifiedLeads + increase };
    const input = abReadoutInputSchema.parse(JSON.parse(JSON.stringify({ ...fullExperiment, treatment })));
    const forward = value({ result: readExperiment(input) });
    const reversed = value({ result: readExperiment({ ...input, treatment: input.control, control: input.treatment }) });
    expect([forward.status, reversed.status, forward.absoluteDifference, reversed.absoluteDifference]).toEqual([
      "treatment_better", "control_better", increase / 100000, -increase / 100000,
    ]);
    expect(reversed.z).toBe(-forward.z!);
  }
});

it("keeps a significant improvement below the planned meaningful lift inconclusive", () => {
  const treatment = { ...fullExperiment.treatment, qualifiedLeads: 11999 };
  const result = value({ result: readExperiment({ ...fullExperiment, treatment }) });
  expect([result.status, result.absoluteDifference, result.reasons]).toEqual(["inconclusive", 0.01999, []]);
  expect(result.z).toBeGreaterThan(1.96);
});

it("withholds the signed comparison and reports each compromised design prerequisite", () => {
  const result = value({ result: readExperiment({
    ...fullExperiment, observationComplete: false, randomizedAssignment: false, guardrailsPassed: false,
  }) });
  expect([result.status, result.reasons, result.absoluteDifference, result.z]).toEqual([
    "insufficient_data", ["observation_incomplete", "assignment_not_randomized", "guardrail_failed"], null, null,
  ]);
});

it("rejects one more qualified lead than assigned units", () => {
  const control = { ...fullExperiment.control, assignedUnits: 20, qualifiedLeads: 21 };
  const result = readExperiment({ ...fullExperiment, control });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});

it("compares exact CPL fractions against the goal on both sides of the one-micro boundary", () => {
  const { control, treatment } = value({ result: readExperiment(fullExperiment) });
  expect([control.cost, treatment.cost]).toEqual([
    { spend: "1000000", cplMicros: { status: "exact", numerator: "1000000", denominator: "10000" }, goal: "meets" },
    { spend: "1200001", cplMicros: { status: "exact", numerator: "1200001", denominator: "12000" }, goal: "exceeds" },
  ]);
});

it("compares adjacent seven-day periods using distinct whole-period reach and exact ratios", () => {
  const input = creativeFatigueInputSchema.parse(JSON.parse(JSON.stringify(windows)));
  const result = value({ result: calculateCreativeFatigue(input) });
  expect([result.status, result.ctrDownFrequencyUp, result.directions]).toEqual([
    "descriptive", true, { ctr: "down", cpmMicros: "equal", frequency: "up", cplMicros: "up" },
  ]);
  expect([result.previous.frequency, result.current.frequency]).toEqual([
    { status: "exact", numerator: "1000", denominator: "500" },
    { status: "exact", numerator: "2000", denominator: "400" },
  ]);
  const next = value({ result: calculateCreativeFatigue({ ...input, current: { ...input.current, reach: "2000" } }) });
  expect([next.directions.frequency, next.ctrDownFrequencyUp]).toEqual(["down", false]);
});

it("withholds the fatigue pattern when seven-day windows overlap but retains exact directions", () => {
  const current = { ...nextPeriod, days: { start: "2028-02-28", end: "2028-03-06" } };
  const result = value({ result: calculateCreativeFatigue({ ...windows, current }) });
  expect([result.status, result.reasons, result.ctrDownFrequencyUp, result.directions.ctr, result.directions.frequency]).toEqual([
    "insufficient_data", ["windows_unequal_or_overlapping"], false, "down", "up",
  ]);
});

it("preserves unavailable frequency when reach is zero, with no fatigue pattern", () => {
  const result = value({ result: calculateCreativeFatigue({ ...windows, current: { ...nextPeriod, reach: "0" } }) });
  expect([result.status, result.current.frequency, result.directions.frequency, result.reasons, result.ctrDownFrequencyUp]).toEqual([
    "insufficient_data", { status: "zero_denominator" }, "unavailable", ["reach_unavailable"], false,
  ]);
});

it("rejects fractional spend before comparing otherwise valid adjacent windows", () => {
  const current = { ...nextPeriod, metrics: { ...nextPeriod.metrics, spend: "2.5" } };
  const result = calculateCreativeFatigue({ ...windows, current });
  expect(result.ok ? result.value : result.error.code).toBe("invalid_input");
});
