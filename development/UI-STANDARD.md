# Open Marketing UI standard (owner approved in chat, 2026-12-28)

Where this file says nothing, follow Apple's Human Interface Guidelines. It applies to every page, tab,
sub-tab, dropdown, popover, menu, modal, drawer, toast, empty state, loading state and error state,
in light and dark.

## Buttons (ranked)
| Importance | Style |
|---|---|
| Main action (one per card, at most two per view) | solid `--jini-accent-strong`, white text |
| Other actions | page-background fill, 1px `--jini-line-soft`, normal text |
| Minor actions (e.g. "Use plugin default") | green underlined text link |
| Destructive | red |

No grey or black buttons. Order of preference is shown by style, never by size.

## Lines
No dark outlines. `--jini-control-border` (3:1) is for the edge of a field only. Buttons, segmented controls,
pills and the chat box use the softer `--jini-line-soft`; dividers use `--jini-border`.

## Cards
One regular card everywhere, no grey cards and no accent outlines. Light: white, 1px `#e3e5e8`, shadow
`0 1px 2px rgba(16,24,40,.06), 0 4px 12px rgba(16,24,40,.06)`. Dark: the neutral match. Use the
`--jini-card-bg`, `--jini-card-border` and `--jini-card-shadow` tokens; a theme without them (Glass,
theme packs) keeps its own panel. Flat sections get no box. Inner sections are transparent.
A selected card has a 2px `--jini-accent-strong` border.
Settings and form cards are no wider than about 640px; no extremely long cards.

## Fields
Text inputs and selects at most about 420px (shorter for short values); textareas at most about 640px.
All single-choice selects use the same chevron. Fields and buttons on a page or in a dialog are one height (`--om-control-height`).

## Tabs
Main tabs: page background, flat solid 3px underline, no curve, no grey bar.
Second-level tabs: boxed segmented control, active segment white.

## Text
Four sizes (12, 14, 16 and 20px, as the `--jini-font-size-*` tokens) and few greys. Red only for errors and destructive actions. Text contrast meets WCAG AA.
A table or list row shows one short line; the full text goes in a tooltip or detail view.

## Sidebar (owner, 2026-12-28)
The left sidebar is deliberately smaller and softer than the page, so do not "fix" it to the rules above.
Menu text is 13px; section names and "Soon" badges are 10px. Its text is `--om-sidebar-text`
(`themes/ink.css`): a softer dark than page text, never the old grey. Row spacing stays as it is.

## How
Theme tokens only, never hard-coded colours. Fix with shared rules and components, not page by page.
Jini components get OM-side overrides; Jini itself is not edited from this repo.
Every page must hold with the assistant chat open and closed and the sidebar open and closed (all four).
That covers tabs, cards and field widths, with no clipping or horizontal scroll. Where a panel changes the
content width, use container-width rules rather than window-width rules.
The shared rules live in `apps/studio/src/ui-standard.css`.
