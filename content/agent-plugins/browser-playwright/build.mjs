// Bundles the plugin with playwright-core into dist/index.mjs. Installed plugins are copied into the state root without
// node_modules, so nothing may stay external except BiDi and fsevents, which the in-app CDP path never loads.
// playwright-core reads package.json and browsers.json next to its own lib folder at load time; the bundle's __dirname
// points at dist/playwright-core/lib so those two copied files are found.
import { build } from "esbuild";
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const root = import.meta.dirname;
const out = join(root, "io.github.ainsep.openmarketing", "dist");
const playwrightRoot = dirname(createRequire(import.meta.url).resolve("playwright-core/package.json"));
const banner = [
  "import { createRequire as __omCreateRequire } from 'node:module';",
  "import { fileURLToPath as __omFileURLToPath } from 'node:url';",
  "const require = __omCreateRequire(import.meta.url);",
  "const __filename = __omFileURLToPath(import.meta.url);",
  "const __dirname = __omFileURLToPath(new URL('./playwright-core/lib/', import.meta.url));",
].join(" ");

await build({ entryPoints: [join(root, "io.github.ainsep.openmarketing", "src", "index.ts")], outfile: join(out, "index.mjs"), bundle: true,
  platform: "node", format: "esm", target: "node24", external: ["chromium-bidi", "fsevents"], banner: { js: banner }, logLevel: "warning" });
mkdirSync(join(out, "playwright-core"), { recursive: true });
for (const file of ["package.json", "browsers.json", "LICENSE", "NOTICE", "ThirdPartyNotices.txt"]) copyFileSync(join(playwrightRoot, file), join(out, "playwright-core", file));
