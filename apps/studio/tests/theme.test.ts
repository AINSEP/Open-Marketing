import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

// CSS named and system colors. transparent and currentColor deliberately remain legal.
const namedColors = `aliceblue antiquewhite aqua aquamarine azure beige bisque black
  blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral
  cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen
  darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon
  darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink
  deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro
  ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo
  ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
  lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen
  lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen
  magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen
  mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
  mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid
  palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum
  powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown
  seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
  steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen
  accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext
  field fieldtext graytext highlight highlighttext linktext mark marktext selecteditem
  selecteditemtext visitedtext activeborder activecaption appworkspace background buttonhighlight
  buttonshadow captiontext inactiveborder inactivecaption inactivecaptiontext infobackground
  infotext menu menutext scrollbar threeddarkshadow threedface threedhighlight threedlightshadow
  threedshadow window windowframe windowtext`.trim().split(/\s+/).join("|");
const rawColor = new RegExp(
  `#[\\da-f]{3,8}\\b|\\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\\s*\\(|(?<![-\\w])(?:${namedColors})(?![-\\w])`,
  "gi",
);

/** Return raw colors from declaration values, including gradients and var() fallbacks.
 * Comments, strings, URLs and selector names are not colors. This cheap source guard
 * handles authored CSS, not escaped/obfuscated CSS or runtime plugin styles.
 * @complexity Linear in stylesheet length; no runtime or external I/O.
 */
function rawColors({ css }: { css: string }): string[] {
  const declarations = css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/url\([^)]*\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gi, "")
    .matchAll(/(?:^|[;{])\s*[-\w]+\s*:\s*([^;{}]+)/g);
  const colors: string[] = [];
  for (const declaration of declarations) colors.push(...((declaration[1] ?? "").match(rawColor) ?? []));
  return colors;
}

it.each([
  ".card { color: #fff; border-color: #00c89680 }",
  ".card { background: rgb(0 0 0 / .5) }",
  ".card { background: rgba(0, 0, 0, .5) }",
  ".card { color: hsl(150deg 50% 50%) }",
  ".card { color: hsla(150, 50%, 50%, .5) }",
  ".card { color: hwb(150deg 10% 10%) }",
  ".card { color: lab(50% 10 10) }",
  ".card { color: lch(50% 20 150deg) }",
  ".card { color: oklab(50% .1 .1) }",
  ".card { color: oklch(50% .1 150) }",
  ".card { color: color(display-p3 0 1 0) }",
  ".card { border: 1px solid ReBeCcApUrPlE }",
  ".card { background: linear-gradient(90deg, var(--om-bg), red) }",
  ".card { color: var(--om-text, white) }",
  ".card { box-shadow: 0 1px 2px ButtonFace }",
])("rejects raw colors in component declarations: %s", css => {
  expect(rawColors({ css })).not.toEqual([]);
});

it("allows token colors and CSS keywords without mistaking selectors, comments or assets for colors", () => {
  expect(rawColors({ css: `
    /* color: #fff */
    .red, #fff { color: var(--om-text); background: transparent; border-color: currentColor }
    .card { background: linear-gradient(90deg, var(--om-accent-soft), transparent) }
    .card { color: var(--white); content: "red"; background-image: url("icons.svg#fff") }
  ` })).toEqual([]);
});

it("finds raw colors after valid declarations and across nested rules", () => {
  expect(rawColors({ css: `
    .card { color: var(--om-text); padding: 0; background: var(--om-bg, #fff) }
    @media (max-width: 650px) { .card { border-color: red; color: var(--om-text) } }
  ` })).toEqual(["#fff", "red"]);
});

it("keeps raw colors in theme files only across all studio component stylesheets", () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const stylesheets = readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter(path => path.endsWith(".css") && !path.startsWith(`themes${sep}`));
  expect(stylesheets.length).toBeGreaterThan(0);
  const violations: { path: string; colors: string[] }[] = [];
  for (const path of stylesheets) {
    const colors = rawColors({ css: readFileSync(join(root, path), "utf8") });
    if (colors.length > 0) violations.push({ path, colors });
  }
  expect(violations).toEqual([]);
});

it("loads Jini variables before scoped Modernist tokens and imports locally bundled fonts once", () => {
  const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const imports = [...styles.matchAll(/^@import .+;$/gm)].map(([line]) => line);
  expect(imports.slice(0, 2)).toEqual(['@import "./layers.css";', '@import "@jini-ai/ui/styles/variables.css";']);
  expect(styles).not.toContain('ui/styles/admin.css');
  const entry = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  expect(entry.match(/import "@fontsource-variable\/space-grotesk"/g)).toHaveLength(1);
  expect(entry.match(/import "@fontsource-variable\/dm-sans"/g)).toHaveLength(1);
});

it("declares the cascade layer order before any page or plugin stylesheet loads", () => {
  const layers = readFileSync(new URL("../src/layers.css", import.meta.url), "utf8").trim();
  expect(layers).toBe("@layer host-base, jini-plugin, host-match, overrides, custom;");
  const entry = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8");
  expect(entry.match(/^import .+;$/m)?.[0]).toBe('import "./layers.css";');
});

it("uses only Jini tokens outside the one chart compatibility block", () => {
  const styles = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
  const marker = styles.indexOf("/* Transitional chart aliases:"); expect(marker).toBeGreaterThan(0);
  expect(styles.slice(0, marker)).not.toContain("--om-");
  const aliases = [...styles.slice(marker).matchAll(/--om-([\w-]+):var\(--jini-[\w-]+\)/g)].map(match => match[1]);
  expect(aliases).toEqual(["accent-text", "warning", "danger", "text-muted", "border-control", "text", "surface", "border", "font-body", "radius-sm", "shadow-card"]);
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" }).filter(path => path.endsWith(".tsx"))) {
    expect(readFileSync(join(root, path), "utf8")).not.toContain("--om-");
  }
  const css = styles.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const declaration of css.matchAll(/(?:box-shadow|text-shadow)\s*:\s*([^;{}\n]+)/g)) {
    const value = declaration[1]?.trim();
    if (value === 'none') {
      const opening = css.lastIndexOf('{', declaration.index);
      const selector = css.slice(css.lastIndexOf('}', opening) + 1, opening).trim();
      expect(['.settings-card input[type=radio],.settings-card input[type=checkbox]', '.settings-card[data-page=addons-packages]', '.settings-card .package-actions button', '.settings-card .package-expand', '.topbar-button, .topbar .chat-fab', '.operation-review>.approval-card', '.group-toggle', '[role=tab]']).toContain(selector);
    } else expect(value).toMatch(/^var\(--jini-/);
  }
});

it("keeps theme values in exactly two scoped blocks and ships every reviewed material role", () => {
  const theme = readFileSync(new URL("../src/themes/modernist.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  expect(theme).not.toContain("light-dark("); expect(theme).not.toContain("--om-");
  const blocks = [...theme.matchAll(/([^{}]+)\{([^{}]*)\}/g)]; expect(blocks).toHaveLength(2);
  // Roles every theme shares live in the base sheet; the theme holds what it draws differently.
  const base = readFileSync(new URL("../src/themes/base.css", import.meta.url), "utf8");
  for (const [index, block] of blocks.entries()) {
    expect(block[1]?.trim()).toBe(':root[data-admin-theme="modernist"][data-color-scheme="' + (index === 0 ? "light" : "dark") + '"]');
    const declarations = block[2]?.split(";").map(value => value.trim()).filter(Boolean) ?? [];
    expect(declarations.every(value => /^--jini-[\w-]+:/.test(value))).toBe(true);
    for (const role of ["panel-text", "panel-muted", "metric-bg", "metric-border", "nav-active-bg", "nav-active-text", "nav-active-shadow", "nav-active-indicator",
      "tab-bg", "tab-active-bg", "tab-radius", "panel-shadow-inset", "space-gutter", "space-panel", "tracking-heading", "tracking-eyebrow"]) {
      expect(block[2] + base).toContain("--jini-" + role + ":");
    }
  }
  expect(base).toContain("--jini-sidebar-width: 232px"); expect(base).toContain("--jini-sidebar-rail-width: 60px");
  expect(blocks[0]?.[2]).toContain("--jini-theme-light-bg: #ffffff");
  expect(blocks[1]?.[2]).toContain("--jini-theme-dark-bg: #0f1112");
  expect(blocks[1]?.[2]).toContain("--jini-panel-bg: #16181a");
  expect(blocks[1]?.[2]).toContain("--jini-theme-dark-border: #2a2d30");
  expect(blocks[1]?.[2]).toContain("--jini-theme-dark-primary: #00b386");
});

it('connects theme-pack materials, metric colors and pill-tab text through tokens', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  expect(styles).toContain('@import "./themes/index.css";');
  for (const token of ['shell-bg', 'tab-active-text', 'panel-texture']) expect(styles).toContain('var(--jini-' + token + ')');
  expect(styles).toContain('var(--jini-fg-2,var(--jini-text-secondary))');
  expect(styles).toContain('align-items:flex-start');
  expect(styles).not.toMatch(/brief-banner|banner-art|canvas-card-art|canvas-footer/);
  const canvas = readFileSync(new URL('../src/widgets/workspace-canvas/ui/WorkspaceCanvas.tsx', import.meta.url), 'utf8');
  expect(canvas).not.toMatch(/brief-banner|banner-art|canvas-card-art|canvas-footer|Make it meaningful/);
  const shell = readFileSync(new URL('../src/app/shell/Shell.tsx', import.meta.url), 'utf8');
  expect(shell).toContain('strokeWidth={1.75}');
});

it('caps full-page chat tool rows, charts and tables but not the transcript, and gives workspace content a token-based page inset', () => {
  const chat = readFileSync(new URL('../src/widgets/om-chat/chat.css', import.meta.url), 'utf8');
  const shell = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  expect(chat).not.toMatch(/\.jini-message-list > \.jini-message\s*\{[^}]*max-inline-size:/);
  expect(chat).toMatch(/\.chat-page :is\(\.jini-message-assistant, \.jini-message-user\) > \.jini-message-content \{ max-inline-size:80%; \}/);
  expect(chat).toMatch(/\.chat-page :is\(\.jini-message-tools, \.jini-tool-group, \.jini-message-ext-events\) \{ max-inline-size:600px; \}/);
  // Tables use the dock's own table layout on the full page too.
  expect(chat).not.toMatch(/\.chat-page \.jini-message-content table \{/);
  expect(chat).toMatch(/\.chat-page \.jini-message-content > \.jini-md-table-block \{ align-self:flex-start; inline-size:fit-content; max-inline-size:100%; \}/);
  expect(chat).not.toMatch(/\.jini-message-list \{ overflow-wrap:anywhere/);
  expect(shell).toMatch(/\.canvas-content\s*\{[^}]*padding:var\(--jini-space-6\) var\(--jini-space-gutter\)/);
});

it('uses the same theme fill across the whole report total row and limits month event labels to three lines', () => {
  const report = readFileSync(new URL('../src/widgets/om-chat/A2uiSurface.css', import.meta.url), 'utf8');
  const calendar = readFileSync(new URL('../src/pages/calendar/ui/calendar.css', import.meta.url), 'utf8');
  expect(report).toMatch(/\.om-report tfoot :is\(th,td\) \{[^}]*background: var\(--om-chart-surface-2\)/);
  expect(calendar).toMatch(/\[data-view="month"\][^{]+\{[^}]*-webkit-line-clamp: 3[^}]*overflow: hidden/);
});

it('keeps appearance previews on a responsive grid with a visible selected theme', () => {
  const styles = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
  expect(styles).toMatch(/\.appearance-theme-grid \{[^}]*display:grid/);
  expect(styles).toMatch(/\.appearance-theme-choice:has\(input:checked\) \{[^}]*outline/);
});

it('lets a month day grow so a second event and "+1 more" are never clipped', () => {
  const calendar = readFileSync(new URL('../src/pages/calendar/ui/calendar.css', import.meta.url), 'utf8');
  expect(calendar).toMatch(/\[data-view="month"\] \.jini-calendar__day \{[^}]*block-size: auto[^}]*overflow: visible/);
});
