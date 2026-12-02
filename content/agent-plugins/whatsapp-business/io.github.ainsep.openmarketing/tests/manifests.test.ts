import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { tools } from "../src/index.js";

it("keeps portable declarations, fingerprints and public exports consistent", () => {
  const root = new URL("../../", import.meta.url);
  const manifest = JSON.parse(readFileSync(new URL("plugin.json", root), "utf8"));
  const capabilities = JSON.parse(readFileSync(new URL("io.github.ainsep.openmarketing/capabilities.json", root), "utf8"));
  const extension = manifest.extensions["io.github.ainsep.openmarketing"];
  expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
  expect(extension).toMatchObject({ enabled: true, admitted: true });
  expect(capabilities).toMatchObject({ enabled: true, admitted: true });
  expect(extension.capabilities).toEqual(capabilities.capabilities);
  const fingerprint = ({ file }: { file: string }) => createHash("sha256").update(readFileSync(new URL(file, import.meta.url))).digest("hex");
  expect(capabilities.capabilities).toEqual([
    { capabilityId: "accounts.discover.v1", version: 1, pluginId: manifest.name, schemaFingerprint: fingerprint({ file: "../src/account-discovery.ts" }), admitted: true, effects: ["read"] },
    { capabilityId: "whatsapp.read.v1", version: 1, pluginId: manifest.name, schemaFingerprint: fingerprint({ file: "../src/commands.ts" }), admitted: false, effects: ["read"] },
  ]);
  expect(capabilities.tools).toEqual(expect.arrayContaining(tools.map(({ name, capabilityId, effects, connectionOnly }) => ({
    name, capabilityId, effects, ...(connectionOnly ? { connectionOnly } : {}),
  }))));
  expect(capabilities.tools).toHaveLength(tools.length);
  expect(JSON.parse(readFileSync(new URL("mcp.json", root), "utf8")).mcpServers).toEqual({});
  expect(Object.keys(JSON.parse(readFileSync(new URL("package.json", root), "utf8")).exports)).toEqual(["."]);
});
