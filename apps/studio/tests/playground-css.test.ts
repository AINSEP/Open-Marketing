import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const css = readFileSync(new URL('../src/pages/playground/playground.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const component = readFileSync(new URL('../src/pages/playground/Playground.tsx', import.meta.url), 'utf8');
const hooks = readFileSync(new URL('../src/pages/playground/Playground.hooks.ts', import.meta.url), 'utf8');
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));
const rule = ({ selector }: { selector: string }) => rules.find(entry => entry.selector === selector)?.body ?? '';
const matching = (declaration: RegExp) => rules.filter(entry => declaration.test(entry.body));

it('lets the Playground canvas be the page, without an outer frame', () => {
  const canvas = rule({ selector: '.playground-canvas' });
  expect(canvas).not.toMatch(/border|background|padding/);
});

it('paints the board with the surface token and fills the height the heading leaves', () => {
  const board = rule({ selector: '.playground-board' });
  expect(board).toMatch(/background:\s*var\(--jini-surface\)/);
  expect(board).toMatch(/flex:\s*1/);
  expect(board).not.toMatch(/\bborder\s*:/);
  const page = rule({ selector: '.workspace-main[data-agent-page="playground"] .canvas-content' });
  expect(page).toMatch(/display:\s*flex/);
  expect(page).toMatch(/flex:\s*1/);
});

it('gives Jini content cards a token border and panel paint until Jini colours them', () => {
  expect(rule({ selector: '.playground-render-target [class~="border"]' })).toMatch(/border-color:\s*var\(--jini-border\)/);
  expect(rule({ selector: '.playground-render-target [class~="bg-card"]' })).toMatch(/background:\s*var\(--jini-panel-bg\)/);
});

it('lays two or more sibling text cards in an auto-fit grid and keeps charts and tables on the full row', () => {
  const [set] = matching(/auto-fit/);
  expect(set?.selector).toMatch(/^\.playground-render-target \.a2ui-column:has\(> \.a2ui-text \+ \.a2ui-text\)/);
  expect(set?.body).toMatch(/repeat\(auto-fit,\s*minmax\(min\(100%,\s*16rem\),\s*1fr\)\)/);
  const [span] = matching(/grid-column:/);
  expect(span?.selector).toMatch(/^\.playground-render-target \.a2ui-column:has\(/);
  for (const child of ['.om-report', '.jini-ui-data-table-frame', '.jini-chart-host']) expect(span?.selector).toContain(child);
  expect(span?.body).toMatch(/grid-column:\s*1\s*\/\s*-1/);
});

it('offers Clear canvas and Ask the assistant above the board, clearing through Jini’s own control', () => {
  expect(component).toContain("t('Clear canvas')");
  expect(component).toContain("t('Ask the assistant')");
  expect(component).toContain('onClick={canvas.clear}');
  expect(component).toContain('onClick={onOpenAssistant}');
  expect(hooks).toContain('setPlaygroundRenderTarget({ node })');
  expect(hooks).toContain('.playground-drawn-surface-dismiss');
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
