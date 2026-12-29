import { expect, it } from "vitest";
import type { CallContext } from "@open-marketing/contracts";
import { confirmBrandRevision, createMemoryBrandRepo, getBrandRevision, getConfirmedBrand, saveBrandDraft } from "../index.js";
import type { BrandKit, BrandRepoPort } from "../index.js";

const context: CallContext = {
  scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" },
  correlationId: "brand-correlation", traceId: "brand-trace", runId: "brand-run",
};
const kit: BrandKit = {
  business: { name: "Paper Plane", facts: ["Ships recycled notebooks"] }, offers: [],
  audience: { pains: [], goals: [] }, voice: { use: ["plain language"], avoid: [] },
  colours: [], fonts: [], logoAssetIds: [], assetIds: [], prohibitedClaims: ["zero emissions"],
};
const clock = { now: () => 201 };
const evidence = { scope: context.scope, actor: context.principal, at: 201, correlationId: context.correlationId, traceId: context.traceId, runId: context.runId };

function setup() {
  const repo = createMemoryBrandRepo({});
  return { repo, context, clock };
}

it("retires the confirmed view only when the owner confirms the full replacement kit", async () => {
  const input = setup();
  const proposed = { ...kit, business: { name: "Paper Plane Studio", facts: ["Ships recycled notebooks"] }, prohibitedClaims: ["carbon neutral"] };
  await saveBrandDraft({ ...input, kit, expectedRevision: 0 });
  await confirmBrandRevision({ ...input, revision: 1 });
  await saveBrandDraft({ ...input, kit: proposed, expectedRevision: 2 });
  expect(await getConfirmedBrand(input)).toEqual({ ok: true, value: { ...evidence, revision: 2, status: "confirmed", kit } });
  const replacement = { ...evidence, revision: 4, status: "confirmed", kit: proposed };
  expect(await confirmBrandRevision({ ...input, revision: 3 })).toEqual({ ok: true, value: replacement });
  expect(await getConfirmedBrand(input)).toEqual({ ok: true, value: replacement });
});

it("returns the exact historical brand draft after a newer draft is saved", async () => {
  const input = setup();
  await saveBrandDraft({ ...input, kit, expectedRevision: 0 });
  await saveBrandDraft({ ...input, kit: { ...kit, prohibitedClaims: [] }, expectedRevision: 1 });
  expect(await getBrandRevision({ ...input, revision: 1 })).toEqual({
    ok: true, value: { ...evidence, revision: 1, status: "draft", kit },
  });
});

it("redacts an append exception and allows the same draft on retry", async () => {
  const input = setup();
  let offline = true;
  const repo: BrandRepoPort = { ...input.repo, async append(request, options) {
    if (offline && request.context.scope.workspaceId === context.scope.workspaceId) throw new Error("internal storage path");
    return input.repo.append(request, options);
  } };
  const draft = { ...input, repo, kit, expectedRevision: 0 };
  expect(await saveBrandDraft(draft)).toEqual({
    ok: false, error: { code: "unavailable", message: "Brand dependency unavailable", retryable: false, cause: "Error" },
  });
  expect(await getBrandRevision(input)).toEqual({ ok: true, value: null });
  offline = false;
  expect(await saveBrandDraft(draft)).toEqual({
    ok: true, value: { ...evidence, revision: 1, status: "draft", kit },
  });
});

it("stores an owner draft with its trace and without a run identity when none was supplied", async () => {
  const input = setup();
  const { runId: _runId, ...directOwner } = context;
  const { runId: _evidenceRun, ...directEvidence } = evidence;
  const result = await saveBrandDraft({ ...input, context: directOwner, kit, expectedRevision: 0 });
  expect(result).toStrictEqual({ ok: true, value: { ...directEvidence, revision: 1, status: "draft", kit } });
  expect(await getBrandRevision({ context: directOwner, repo: input.repo })).toStrictEqual(result);
});
