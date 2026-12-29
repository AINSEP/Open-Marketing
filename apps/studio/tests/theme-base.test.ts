import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const themes = new URL("../src/themes/", import.meta.url);
const read = ({ name }: { name: string }) => readFileSync(new URL(name, themes), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
/** Each rule of one stylesheet as its selector and its custom properties. */
const rules = ({ name }: { name: string }) => [...read({ name }).matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(rule => ({
  selector: rule[1]!.trim(),
  values: new Map([...rule[2]!.matchAll(/(--jini-[\w-]+)\s*:\s*([^;]+)/g)].map(found => [found[1]!, found[2]!.trim()])),
}));

it("gives layout and component roles a value when no theme is selected", () => {
  const base = rules({ name: "base.css" });
  // Stronger than Jini's own :root defaults, weaker than every theme block, and it selects no theme.
  // Installed packs keep the starting values they had: :where() adds no strength over graphite or daybreak.
  expect(base.map(rule => rule.selector)).toEqual([':root:root:not(:where([data-admin-theme^="pack-"]))']);
  expect(read({ name: "base.css" })).not.toMatch(/#[\da-f]{3,8}\b|rgba?\(/i);
  const roles = ["space-panel", "space-gutter", "sidebar-width", "sidebar-rail-width", "radius-circle", "radius-nav",
    "panel-text", "panel-muted", "panel-shadow-inset", "font-weight-heading", "tracking-heading", "tracking-eyebrow",
    "focus-width", "tab-bg", "tab-active-bg", "tab-active-text", "rail-text", "rail-muted", "fg-2", "nav-active-bg",
    "nav-active-text", "nav-active-shadow", "nav-active-indicator"];
  expect(roles.filter(role => !base[0]!.values.has("--jini-" + role))).toEqual([]);
});

it("loads the base sheet before the sheets that only win by order", () => {
  const order = [...read({ name: "index.css" }).matchAll(/@import "\.\/([\w-]+)\.css"/g)].map(found => found[1]);
  for (const later of ["palette-defaults", "graphite", "daybreak"]) {
    expect(order.indexOf("base")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("base")).toBeLessThan(order.indexOf(later));
  }
});

it("keeps a value every theme agrees on in the base sheet, not in the themes", () => {
  const blocks = readdirSync(themes).filter(name => name.endsWith(".css"))
    .flatMap(name => rules({ name }).filter(rule => /^:root\[data-admin-theme="[\w-]+"\]\[data-color-scheme="(light|dark)"\]$/.test(rule.selector)));
  // graphite and daybreak are partial; a full theme also draws its own control, rail and overlay materials.
  const full = blocks.filter(rule => [...rule.values.keys()].some(token => token.startsWith("--jini-overlay-bg")));
  expect(full.length).toBeGreaterThanOrEqual(4);
  const repeated = [...full[0]!.values].filter(([token, value]) => full.every(rule => rule.values.get(token) === value));
  expect(repeated.map(([token]) => token)).toEqual([]);
});
