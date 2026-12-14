# Studio host base cascade

Base commit `e969f46f98d8688a488f6a9538a908921413241d`.

## 5 Whys

1. Why did the Calendar controls look like Studio controls? A plugin-style button in Chromium computed to the Studio radius, `12px`, with `999px` declared by the plugin fixture. [Browser regression](../../apps/studio/tests/host-base.browser.test.ts)
2. Why did the Studio radius apply to a plugin button? Open Marketing's bare `button,select` rule matches buttons anywhere in the shared light DOM. [Base stylesheet](https://github.com/AINSEP/Open-Marketing/blob/e969f46f98d8688a488f6a9538a908921413241d/apps/studio/src/styles.css#L22-L48)
3. Why could a later plugin rule fail to override it? Jini's `:where(...)` has zero specificity. The regression fixture uses the same selector pattern.
4. Why did the `jini-plugin` layer fail to help on the base revision? Normal unlayered author declarations outrank normal declarations in a named layer before specificity is compared. The old Studio button rule was unlayered.
5. Why could Studio defaults take that precedence? The Studio CSS entry had no layer order or low-priority layer for its element defaults. [Base CSS entry](https://github.com/AINSEP/Open-Marketing/blob/e969f46f98d8688a488f6a9538a908921413241d/apps/studio/src/styles.css#L1-L17)

Root: Studio's unlayered element defaults took precedence over light-DOM plugin CSS. The fix is in the Open Marketing application.

## Verification

- The Chromium regression failed at `12px` on main and passed at `999px` after the fix. The Studio button still computes to its `12px` fixture radius. Existing assertions about layered document overflow and heading focus styling now run in Chromium. The theme test checks that the Jini variables sheet remains the first import after the layer order.
- The Studio CSS entry owns the layer names and imports the empty match sheet into `host-match`. Global tab role defaults, file and date inputs, responsive control sizing, and the dock's document scroll rule are included in `host-base`. The Jini imports, Studio root rules, and class-based component rules retain their existing placement in the cascade.
- The screenshot archive contains 26 before/after pairs at 1440 × 900 in Modern Light and Dark. It covers Dashboard, Chat, Campaigns, AI Agents, Settings, hover states, the composer, Chat settings and API keys dialogs, and the connected campaign editor with its Jini Select, date inputs, focus ring and discard dialog. The five page captures used Studio's sample data. The editor used a draft on an isolated loopback server.
- Twenty pairs match pixel for pixel. For each of the six connected editor captures, 9–33 pixels differ by one RGB level at antialiased edges. The visual comparison found no change to layout, controls, focus styling or dialogs.

[Download the before/after PNGs](screenshots.zip)
