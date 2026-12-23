import { z } from "zod";
import { callContextSchema, idSchema } from "@open-marketing/contracts";
import type { CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import type { CampaignRepoPort } from "./ports.js";
import type { CampaignRecord, CampaignReceipt, LaunchProposal, ObservedCampaignState } from "./types.js";
import { campaignId, createInputSchema, digest, fail, observationSchema, parseBoundary, proposalSchema, scopedKey, success } from "./rules.js";

import { checkCancelled, existingDraft, existingProposal, getInputSchema, listInputSchema, recentInputSchema, observeInputSchema, proposalInputSchema, proposalGetSchema, proposalForRecord, observationFreshness, withObservation, neutralSaveResult, neutralSaveConflict } from "./repo-rules.js";
import { deleteNeutralSchema, recordSettings, updateNeutralSchema } from "./campaign-edit.schemas.js";
import { revisionConflict } from "./campaign-edit.rules.js";
import { saveLocalCampaignRecordSchema, type NeutralCampaignRecord } from "./neutral-launch.js";

/** Bounded isolated repository double. Copies reads/writes, never grants authority.
 * @example createMemoryCampaignRepo({}) @complexity O(n) DTO bytes; O(1) key lookup.
 */
export function createMemoryCampaignRepo(required: { maxEntries?: number }): CampaignRepoPort {
  const records = new Map<string, CampaignRecord>();
  const neutral = new Map<string, NeutralCampaignRecord>();
  const saveOrder: string[] = [];
  const proposals = new Map<string, LaunchProposal>();
  const observations: ObservedCampaignState[] = [];
  const maxEntries = required.maxEntries ?? 10000;
  return {
    async saveNeutral(input, options) {
      const parsed = parseBoundary({ schema: saveLocalCampaignRecordSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, campaign, ...state } = parsed.value;
      const id = "neutral-" + campaignId({ operationId: campaign.operationId });
      const key = scopedKey({ scope: context.scope, id });
      const existing = neutral.get(key);
      if (existing && digest({ value: existing.campaign }) !== digest({ value: campaign })) return neutralSaveConflict({ saved: existing });
      if (!existing && neutral.size >= maxEntries) return fail({ code: "limit_exceeded", message: "Neutral campaign capacity reached" });
      const record = promotedRecord({ existing, campaign, scope: context.scope, campaignId: id, state });
      const checked = neutralSaveResult({ saved: record, input: parsed.value });
      if (!checked.ok) return checked;
      neutral.set(key, structuredClone(record));
      if (!existing) saveOrder.push(key);
      return success({ value: structuredClone(record) });
    },
    async updateNeutral(input, options) {
      const parsed = parseBoundary({ schema: updateNeutralSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, campaignId, expectedRevision, campaign } = parsed.value;
      const key = scopedKey({ scope: context.scope, id: campaignId });
      const current = neutral.get(key);
      if (!current || (current.revision ?? 0) !== expectedRevision || current.campaign.operationId !== campaign.operationId)
        return revisionConflict();
      const record = { ...current, campaign, revision: expectedRevision + 1 };
      for (const key of recordSettings) {
        const value = parsed.value[key];
        if (value === null) delete record[key];
        else if (value !== undefined) Object.assign(record, { [key]: value });
      }
      neutral.set(key, structuredClone(record));
      return success({ value: structuredClone(record) });
    },
    async deleteNeutral(input, options) {
      const parsed = parseBoundary({ schema: deleteNeutralSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, campaignId, expectedRevision } = parsed.value;
      const key = scopedKey({ scope: context.scope, id: campaignId });
      const current = neutral.get(key);
      if (!current || (current.revision ?? 0) !== expectedRevision) return revisionConflict();
      neutral.delete(key);
      saveOrder.splice(saveOrder.indexOf(key), 1);
      return success({ value: undefined });
    },
    async getNeutral(input, options) {
      const parsed = parseBoundary({ schema: getInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      return success({ value: structuredClone(neutral.get(scopedKey({ scope: parsed.value.context.scope, id: parsed.value.campaignId })) ?? null) });
    },
    /** O(n log n) over the bounded memory double; returned page is a copy, <=100 records. */
    async list(input, options) {
      const parsed = parseBoundary({ schema: listInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, query } = parsed.value;
      const candidates = [...records.values(), ...neutral.values()].map(record => ({ record,
        id: "campaignId" in record ? record.campaignId : record.receipt.campaignId }))
        .filter(({ record, id }) => record.scope.ownerId === context.scope.ownerId
          && record.scope.workspaceId === context.scope.workspaceId && id > (query.cursor ?? ""));
      candidates.sort((left, right) => left.id < right.id ? -1 : 1);
      const page = candidates.slice(0, query.limit);
      return success({ value: structuredClone({ items: page.map(item => item.record), cursor: candidates.length > query.limit ? page.at(-1)!.id : null }) });
    },
    async save(input, options) {
      const parsed = parseBoundary({ schema: createInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, draft } = parsed.value;
      const id = campaignId({ operationId: draft.operationId });
      const key = scopedKey({ scope: context.scope, id });
      const existing = records.get(key);
      if (existing) return existingDraft({ record: existing, draftDigest: digest({ value: draft }) });
      if (records.size >= maxEntries) return fail({ code: "limit_exceeded", message: "Memory campaign capacity reached" });
      const receipt: CampaignReceipt = { campaignId: id, desiredState: "paused", observedState: "unknown" };
      records.set(key, structuredClone({ scope: context.scope, draft, receipt, observation: null }));
      saveOrder.push(key);
      return success({ value: receipt });
    },
    async recent(input, options) {
      const parsed = parseBoundary({ schema: recentInputSchema, input });
      if (!parsed.ok) return parsed;
      const { context } = parsed.value;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const items = saveOrder.toReversed().map(key => records.get(key) ?? neutral.get(key)!)
        .filter(record => record.scope.ownerId === context.scope.ownerId && record.scope.workspaceId === context.scope.workspaceId)
        .slice(0, 5);
      return success({ value: structuredClone(items) });
    },
    async get(input, options) {
      const parsed = parseBoundary({ schema: getInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const record = records.get(scopedKey({ scope: parsed.value.context.scope, id: parsed.value.campaignId })) ?? null;
      return success({ value: structuredClone(record) });
    },
    async observe(input, options) {
      const parsed = parseBoundary({ schema: observeInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, state } = parsed.value;
      const key = scopedKey({ scope: context.scope, id: state.campaignId });
      const record = records.get(key);
      if (!record) return fail({ code: "forbidden", message: "Campaign unavailable in scope" });
      const freshness = observationFreshness({ previous: record.observation, state });
      if (!freshness.ok) return freshness;
      if (observations.length >= maxEntries) return fail({ code: "limit_exceeded", message: "Observation capacity reached" });
      observations.push(structuredClone(state));
      records.set(key, withObservation({ record, state }));
      return success({ value: structuredClone(state) });
    },
    async saveProposal(input, options) {
      const parsed = parseBoundary({ schema: proposalInputSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, proposal } = parsed.value;
      const record = records.get(scopedKey({ scope: context.scope, id: proposal.campaignId }));
      const valid = proposalForRecord({ record: record ?? null, proposal });
      if (!valid.ok) return valid;
      const key = scopedKey({ scope: context.scope, id: proposal.operations[0].operationId });
      const existing = proposals.get(key);
      if (existing) return existingProposal({ existing, proposal });
      if (proposals.size >= maxEntries) return fail({ code: "limit_exceeded", message: "Proposal capacity reached" });
      proposals.set(key, structuredClone(proposal));
      return success({ value: structuredClone(proposal) });
    },
    async getProposal(input, options) {
      const parsed = parseBoundary({ schema: proposalGetSchema, input });
      if (!parsed.ok) return parsed;
      const cancelled = checkCancelled({ options });
      if (!cancelled.ok) return cancelled;
      const { context, operationId } = parsed.value;
      return success({ value: structuredClone(proposals.get(scopedKey({ scope: context.scope, id: operationId })) ?? null) });
    },
  };
}

function promotedRecord({ existing, state, ...identity }: Pick<NeutralCampaignRecord, "scope" | "campaignId" | "campaign"> &
  { existing?: NeutralCampaignRecord; state: Pick<NeutralCampaignRecord, "localState" | "dailySpendCap" | "targetCostPerLead" | "offer"> }): NeutralCampaignRecord {
  if (!existing) return { ...identity, ...state };
  return state.localState && !existing.localState ? { ...existing, ...state, revision: (existing.revision ?? 0) + 1 } : existing;
}
