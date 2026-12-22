import { ESLint } from "eslint";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { webEventInstallSource } from "../index.js";

// The browser script is a string, so the repository lint only sees the TypeScript around it.
// This puts the emitted JavaScript (installer plus embedded collector) through the same gates.
const root = fileURLToPath(new URL("../../../", import.meta.url));

it("emits browser code that passes the repository lint gates", async () => {
  const source = webEventInstallSource({ collectionPath: "/c", tags: [] });
  if (!source.ok) throw new Error("Invalid source fixture");
  const eslint = new ESLint({ cwd: root });
  const filePath = join(root, "features/web-events/src/emitted-install.js");
  const config = await eslint.calculateConfigForFile(filePath);
  expect(config?.rules?.["sonarjs/cognitive-complexity"]).toEqual([2, 10]);
  const [result] = await eslint.lintText(source.value, { filePath });
  expect(result?.messages).toEqual([]);
}, 60_000);
