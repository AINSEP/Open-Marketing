import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { capabilityEnvelopeSchema } from "@open-marketing/contracts";
import { pluginDigest } from "./fixtures.js";

const root = new URL("../../", import.meta.url);
type Manifest = { $schema: string; name: string; extensions: Record<string, { version: number; enabled: boolean; admitted: boolean; capabilities: readonly unknown[] }> };
const manifest = JSON.parse(readFileSync(new URL("plugin.json", root), "utf8")) as Manifest;
const mcp = JSON.parse(readFileSync(new URL("mcp.json", root), "utf8")) as unknown;
const liveControls = {
  "campaign.activate-exact.v1": ["ad_spend"],
  "campaign.cut.v1": ["write"],
  "campaign.stop-only.v1": ["halt_stop"],
};

describe("actual packaged Meta manifests and evidence", () => {
  it("binds admitted advertising discovery to its handler source", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/account-discovery.ts", root))).digest("hex");
    expect(manifest.extensions["io.github.ainsep.openmarketing"].capabilities.find(value => (value as { capabilityId: string }).capabilityId === "accounts.discover.v1"))
      .toEqual({ capabilityId: "accounts.discover.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] });
  });
  it("binds the admitted read-only token diagnostic to its handler source", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/token-access.ts", root))).digest("hex");
    expect(manifest.extensions["io.github.ainsep.openmarketing"].capabilities.find(value => (value as { capabilityId: string }).capabilityId === "token.access.v1"))
      .toEqual({ capabilityId: "token.access.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] });
  });
  it("binds closed deployment to its executable schema while admitting paused creation only", () => {
    const declarations = JSON.parse(readFileSync(new URL("io.github.ainsep.openmarketing/capabilities.json", root), "utf8"));
    expect(declarations.deployment).toMatchObject({ capabilityId: "campaign.create-paused.v1", admitted: true, read: "readCampaignDeployment" });
    const actual = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/campaign-deployment.ts", root))).digest("hex");
    expect(manifest.extensions["io.github.ainsep.openmarketing"].capabilities.find(value => (value as { capabilityId: string }).capabilityId === declarations.deployment.capabilityId)).toMatchObject({ schemaFingerprint: actual });
  });
  it("uses portable v1.0 with no unverified MCP server configuration", () => {
    expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    expect(manifest.name).toBe("meta-ads");
    expect(mcp).toEqual({ $schema: "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json", mcpServers: {} });
  });
  it("admits the declared Meta capabilities under the exact namespace", () => {
    expect(Object.keys(manifest.extensions)).toEqual(["io.github.ainsep.openmarketing"]);
    const extension = manifest.extensions["io.github.ainsep.openmarketing"];
    expect(extension.enabled).toBe(true); expect(extension.admitted).toBe(true);
    const envelopes = extension.capabilities.map(value => capabilityEnvelopeSchema.parse({ ...(value as object), pluginDigest }));
    expect(envelopes).toHaveLength(23);
    expect(envelopes.every(value => value.admitted && value.pluginId === "meta-ads")).toBe(true);
    expect(new Set(envelopes.map(value => value.capabilityId)).size).toBe(envelopes.length);
  });
  it("binds the four organic Instagram effects to their handler source", () => {
    const extension = manifest.extensions["io.github.ainsep.openmarketing"];
    const capabilities = JSON.parse(readFileSync(new URL("io.github.ainsep.openmarketing/capabilities.json", root), "utf8"));
    expect(capabilities.capabilities).toEqual(extension.capabilities);
    const envelopes = extension.capabilities.map(value => capabilityEnvelopeSchema.parse({ ...(value as object), pluginDigest }));
    expect(envelopes.filter(value => value.capabilityId.startsWith("instagram.")).map(value => [value.capabilityId, value.effects])).toEqual([
      ["instagram.accounts.v1", ["read"]], ["instagram.publish-post.v1", ["publish"]],
      ["instagram.post-status.v1", ["read"]], ["instagram.media-insights.v1", ["read"]],
    ]);
    expect(envelopes.filter(value => !value.capabilityId.startsWith("instagram."))).toHaveLength(19);
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/instagram.ts", root))).digest("hex");
    expect(envelopes.filter(value => value.capabilityId.startsWith("instagram.")).every(value => value.schemaFingerprint === fingerprint)).toBe(true);
  });
  it("declares the exact picture publisher with a publish-only effect", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/page-image-post.ts", root))).digest("hex");
    expect(manifest.extensions["io.github.ainsep.openmarketing"].capabilities).toContainEqual({
      capabilityId: "organic.publish-image.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["publish"],
    });
  });
  it("binds the admitted controls and private evidence to their handler sources", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/campaign-controls.ts", root))).digest("hex");
    const extension = manifest.extensions["io.github.ainsep.openmarketing"];
    const evidence = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/campaign-activation-evidence.ts", root))).digest("hex");
    expect(extension.capabilities.find(value => (value as { capabilityId: string }).capabilityId === "campaign.activation-evidence.v1"))
      .toMatchObject({ schemaFingerprint: evidence, admitted: true, effects: ["read"] });
    expect(extension.capabilities.some(value => (value as { capabilityId: string }).capabilityId === "campaign.limit-readback.v1")).toBe(false);
    const declarations = extension.capabilities.filter(value => Object.hasOwn(liveControls, (value as { capabilityId: string }).capabilityId));
    expect(declarations).toEqual(Object.entries(liveControls).map(([capabilityId, effects]) => ({
      capabilityId, version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects,
    })));
  });
  it("declares the dry run and the three frozen read capabilities with matching source fingerprints", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/read-capabilities.ts", root))).digest("hex");
    const ids = ["campaign.validate.v1", "report.metrics.v1", "campaign.status.v1", "tracking.tag.v1"];
    const declarations = manifest.extensions["io.github.ainsep.openmarketing"].capabilities;
    const reads = declarations.filter(value => ids.includes((value as { capabilityId: string }).capabilityId));
    expect(reads).toEqual(ids.map(capabilityId => ({ capabilityId, version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] })));
  });
  it("declares both lead form reads bound to their handler source", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/lead-forms.ts", root))).digest("hex");
    const declarations = manifest.extensions["io.github.ainsep.openmarketing"].capabilities;
    expect(declarations.filter(value => (value as { capabilityId: string }).capabilityId.startsWith("lead."))).toEqual(
      ["lead.forms-list.v1", "lead.submissions-read.v1"].map(capabilityId => ({ capabilityId, version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] })));
  });
  it("declares audience membership as one admitted write bound to its handler source", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/audiences.ts", root))).digest("hex");
    const declarations = manifest.extensions["io.github.ainsep.openmarketing"].capabilities;
    expect(declarations.filter(value => (value as { capabilityId: string }).capabilityId === "audience.member.add.v1")).toEqual([
      { capabilityId: "audience.member.add.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["write"] },
    ]);
  });
  it("declares the name lists as one admitted read bound to their handler source", () => {
    const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/ad-choices.ts", root))).digest("hex");
    const declarations = manifest.extensions["io.github.ainsep.openmarketing"].capabilities;
    expect(declarations.filter(value => (value as { capabilityId: string }).capabilityId === "ad.choices.list.v1")).toEqual([
      { capabilityId: "ad.choices.list.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] },
    ]);
  });
  it("does not disguise proposed schemas as a captured actual tools/list", () => {
    const evidence = JSON.parse(readFileSync(new URL("io.github.ainsep.openmarketing/evidence/actual-tools-list.json", root), "utf8"));
    expect(evidence).toMatchObject({ status: "unavailable", toolsList: null, schemaFingerprint: null, admission: "denied" });
  });
});

it("binds the admitted stateless doctor to its exact handler bytes and read-only effect", () => {
  const fingerprint = createHash("sha256").update(readFileSync(new URL("io.github.ainsep.openmarketing/src/connection-doctor.ts", root))).digest("hex");
  expect(manifest.extensions["io.github.ainsep.openmarketing"].capabilities.filter(value => (value as { capabilityId: string }).capabilityId === "setup.check.v1"))
    .toEqual([{ capabilityId: "setup.check.v1", version: 1, pluginId: "meta-ads", schemaFingerprint: fingerprint, admitted: true, effects: ["read"] }]);
});
