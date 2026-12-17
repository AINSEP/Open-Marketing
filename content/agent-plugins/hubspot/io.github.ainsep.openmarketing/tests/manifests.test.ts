import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { z } from "zod";
import { hubspotTools } from "../src/index.js";

it("declares an inert direct plugin with one private-app token card", async () => {
  const root = new URL("../../", import.meta.url);
  const plugin: unknown = JSON.parse(await readFile(new URL("plugin.json", root), "utf8"));
  const manifest = z.looseObject({ name: z.literal("hubspot"), extensions: z.record(z.string(), z.unknown()) }).parse(plugin);
  const extension = z.looseObject({ credentialCards: z.array(z.looseObject({ saveKind: z.literal("api-key"), saveTarget: z.literal("hubspot"), secretFields: z.array(z.looseObject({ name: z.literal("token") })).length(1) })).length(1) })
    .parse(manifest.extensions["io.github.ainsep.openmarketing"]);
  expect(extension.credentialCards[0]).toMatchObject({ baseUrl: "https://api.hubapi.com" });
  expect(JSON.parse(await readFile(new URL("mcp.json", root), "utf8")).mcpServers).toEqual({});
  const capabilities = JSON.parse(await readFile(new URL("io.github.ainsep.openmarketing/capabilities.json", root), "utf8"));
  const fingerprint = createHash("sha256").update(await readFile(new URL("io.github.ainsep.openmarketing/src/commands.ts", root))).digest("hex");
  expect(capabilities.capabilities.every((entry: { schemaFingerprint: string }) => entry.schemaFingerprint === fingerprint)).toBe(true);
  const listed = capabilities.tools.map(({ name, effects, approval }: { name: string; effects: string[]; approval: string }) => ({ name, effects, approval }));
  expect(listed).toHaveLength(hubspotTools.length);
  expect(listed).toEqual(expect.arrayContaining(hubspotTools.map(tool => ({ name: tool.name, effects: [...tool.effects], approval: tool.approval }))));
  expect(extension).toMatchObject({ capabilities: capabilities.capabilities });
});
it("keeps the token flow and approval rules in the skill", async () => {
  const skill = await readFile(new URL("../../skills/hubspot/SKILL.md", import.meta.url), "utf8");
  expect(skill).toMatch(/private app/i);
  expect(skill).toMatch(/browser/i);
  expect(skill).toMatch(/approval card/i);
});
