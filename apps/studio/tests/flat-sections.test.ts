import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = new URL("../src/", import.meta.url);
/** Every element that asks a theme to paint it as a surface, with the file it is in. */
const surfaces = readdirSync(source, { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".tsx"))
  .flatMap(name => [...readFileSync(new URL(name, source), "utf8").matchAll(/<\w+\b[^\n]*?data-shell-surface=[^\n]*?>/g)]
    .map(found => `${name}: ${found[0]}`));

it("does not ask a theme to paint a section the app draws flat", () => {
  // A painted surface would leave their text flush against a box, since they have no padding of their own.
  expect(surfaces.length).toBeGreaterThan(20);
  expect(surfaces.filter(element => /\b(reports-page|audience-page)\b|data-page="addons-packages"/.test(element))).toEqual([]);
});
