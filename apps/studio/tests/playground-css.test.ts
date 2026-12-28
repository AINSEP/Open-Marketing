import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/playground/playground.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const component = readFileSync(new URL('../src/pages/playground/Playground.tsx', import.meta.url), 'utf8');
const hooks = readFileSync(new URL('../src/pages/playground/Playground.hooks.ts', import.meta.url), 'utf8');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const rule = ({ selector }: { selector: string }) => rules.find(entry => entry.selector === selector)?.body ?? '';

it('lets the Playground canvas be the page, without an outer frame', () => {
  const canvas = rule({ selector: '.playground-canvas' });
  expect(canvas).not.toMatch(/border|background|padding/);
});

it('draws no board of its own (no fill, no frame) and fills the height the heading leaves', () => {
  const board = rule({ selector: '.playground-board' });
  expect(board).not.toMatch(/background|border/);
  expect(board).toMatch(/flex:\s*1/);
  const page = rule({ selector: '.workspace-main[data-agent-page="playground"] .canvas-content' });
  expect(page).toMatch(/display:\s*flex/);
  expect(page).toMatch(/flex:\s*1/);
});

// Reports used --om-chart-surface-2 (grey) and sat on a grey board; on the page they read as white panels.
it('gives drawn cards and reports a white panel fill with a soft shadow, never grey', () => {
  const panel = rule({ selector: '.playground-render-target :is([class~="bg-card"], .om-report)' });
  expect(panel).toMatch(/background:\s*var\(--jini-panel-bg\)/);
  expect(panel).toMatch(/box-shadow:\s*var\(--jini-shadow-sm\)/);
});

// The shared .canvas-content centres with `margin: auto`; inside a flex parent that shrinks it to its content.
it('keeps the page column full width inside the flex page', () => {
  const page = rule({ selector: '.workspace-main[data-agent-page="playground"] .canvas-content' });
  expect(page).toMatch(/width:\s*100%/);
});

it('gives Jini content cards a token border and panel paint until Jini colours them', () => {
  expect(rule({ selector: '.playground-render-target [class~="border"]' })).toMatch(/border-color:\s*var\(--jini-border\)/);
  expect(rule({ selector: '.playground-render-target [class~="bg-card"]' })).toMatch(/background:\s*var\(--jini-panel-bg\)/);
});

// Jini's shadcn.card renders `rounded-xl border bg-card`, straight inside an unstyled a2ui-row or a2ui-column.
const cardSet = '.playground-render-target :is(.a2ui-row, .a2ui-column):has(> [class~="bg-card"] + [class~="bg-card"])';

it('lays two or more sibling text cards side by side in an auto-fit grid, in a Row or a Column', () => {
  const set = rule({ selector: cardSet });
  expect(set).toMatch(/display:\s*grid/);
  expect(set).toMatch(/repeat\(auto-fit,\s*minmax\(min\(100%,\s*13rem\),\s*1fr\)\)/);
});

it('keeps headings, charts and tables in a card set on the full row', () => {
  expect(rule({ selector: cardSet + ' > :not([class~="bg-card"])' })).toMatch(/grid-column:\s*1\s*\/\s*-1/);
});

it('leads a text card with its title, then the hero line, then a muted body, without p-6 gulfs', () => {
  const card = '.playground-render-target [class~="bg-card"]';
  expect(rule({ selector: card + ' [class~="tracking-tight"]' })).toMatch(/font-size:\s*var\(--jini-font-size-lg\)/);
  expect(rule({ selector: card + ' [class~="text-muted-foreground"]' })).toMatch(/color:\s*var\(--jini-text\)/);
  expect(rule({ selector: card + ' > [class~="pt-0"]' })).toMatch(/color:\s*var\(--jini-muted\)/);
  expect(rule({ selector: card + ' > [class~="p-6"]:not([class~="pt-0"])' })).toMatch(/padding:/);
});

it('offers Clear canvas and Ask the assistant above the board, clearing through Jini’s own control', () => {
  expect(component).toContain("t('Clear canvas')");
  expect(component).toContain("t('Ask the assistant')");
  expect(component).toContain('onClick={canvas.clear}');
  expect(component).toContain('onClick={onOpenAssistant}');
  expect(hooks).toContain('setPlaygroundRenderTarget({ node })');
  expect(hooks).toContain('.playground-drawn-surface-dismiss');
});

// OM-QA-V1: Clear canvas and Ask the assistant stood beside the empty-state starter, so a blank board showed three actions.
it('hides the board toolbar while nothing is drawn, leaving the empty-state starter as the one action', () => {
  expect(rule({ selector: '.playground-canvas:has(.playground-render-target:empty) .playground-toolbar' })).toMatch(/display:\s*none/);
});

it('shows the empty state inside the board only while nothing is drawn', () => {
  expect(rule({ selector: '.playground-render-target, .playground-empty-state' })).toMatch(/grid-area:\s*1\s*\/\s*1/);
  expect(rule({ selector: '.playground-render-target:empty ~ .playground-empty-state' })).toMatch(/display:\s*grid/);
});

it('shows the remove control as an icon in the card corner, not a boxed button above it', () => {
  const dismiss = rule({ selector: '.playground-drawn-surface-dismiss' });
  expect(dismiss).toMatch(/position:\s*absolute/);
  expect(dismiss).toMatch(/font-size:\s*0/);
  expect(dismiss).not.toMatch(/border:\s*var/);
  expect(rule({ selector: '.playground-drawn-surface' })).toMatch(/position:\s*relative/);
});

// bug: a wide table pushed the whole page sideways, because the surface's grid column grew to fit the table.
it('keeps a wide table inside the board, scrolling in its own frame', () => {
  expect(rule({ selector: '.playground-drawn-surface' })).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
});

// bug: a chart squeezed to half the board lost legend entries ("1/2") and turned a funnel into a stick.
it('stacks every drawn surface at the full width of the board', () => {
  expect(rule({ selector: '.playground-render-target' })).toMatch(/grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  expect(rule({ selector: '.playground-drawn-surface' })).not.toMatch(/flex-basis|grid-column/);
});

// bug: Jini's cells never wrap, so the board hid every column after the sixth with no sign of more. Its table styles are
// injected unlayered, so the override did nothing while it sat in the layered page stylesheet.
it('wraps table headings and text from an unlayered sheet, and marks a table that still has to scroll', () => {
  const table = readFileSync(new URL('../src/pages/playground/playground-table.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const tableRules = [...table.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
  const tableRule = ({ selector }: { selector: string }) => tableRules.find(entry => entry.selector === selector)?.body ?? '';
  expect(tableRule({ selector: '.playground-drawn-surface .jini-ui-data-table :is(th, td)' })).toMatch(/white-space:\s*normal/);
  expect(tableRule({ selector: '.playground-drawn-surface .jini-ui-data-table-cell-text' })).toMatch(/white-space:\s*normal/);
  expect(tableRule({ selector: '.playground-drawn-surface .jini-ui-data-table td:first-child .jini-ui-data-table-cell-text' })).toMatch(/min-width:\s*10rem/);
  expect(tableRule({ selector: '.playground-drawn-surface .jini-ui-data-table-frame [class~="overflow-x-auto"]' })).toMatch(/linear-gradient/);
  expect(table).not.toContain('@layer');
  expect(readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')).toContain('@import "./pages/playground/playground-table.css";\n');
});

// The row's own display comes inline from Jini, so headline cards are sized through their flex basis.
it('fits three headline cards beside an open chat, with the number leading', () => {
  expect(rule({ selector: '.playground-render-target .a2ui-surface-card .a2ui-row > [class~="bg-card"]' })).toMatch(/flex-basis:\s*11rem/);
  expect(rule({ selector: '.playground-render-target .a2ui-row > [class~="bg-card"] [class~="tracking-tight"]' })).toMatch(/font-size:\s*var\(--jini-font-size-xl\)/);
});

it('reads a leading line as the surface heading and a line after a chart or table as its caption', () => {
  const heading = rule({ selector: '.playground-drawn-surface .a2ui-column > .a2ui-text:first-child:not(:only-child)' });
  expect(heading).toMatch(/font-weight:\s*var\(--jini-font-weight-heading\)/);
  const caption = rule({ selector: '.playground-drawn-surface .a2ui-column > :is(.om-report, .jini-ui-data-table-frame) ~ .a2ui-text' });
  expect(caption).toMatch(/color:\s*var\(--jini-muted\)/);
  // Lined up with the heading and the cards above it.
  expect(caption).not.toMatch(/padding-inline/);
});
