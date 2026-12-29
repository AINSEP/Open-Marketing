import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const css = readFileSync(new URL("../src/themes/modernist.css", import.meta.url), "utf8");

/** WCAG relative luminance of a #rrggbb colour. */
const luminance = ({ hex }: { hex: string }) => [1, 3, 5]
  .map(at => Number.parseInt(hex.slice(at, at + 2), 16) / 255)
  .map(channel => channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4)
  .reduce((sum, channel, index) => sum + channel * [.2126, .7152, .0722][index]!, 0);
const contrast = ({ first, second }: { first: string; second: string }) => {
  const [low, high] = [luminance({ hex: first }), luminance({ hex: second })].sort((a, b) => a - b);
  return (high! + .05) / (low! + .05);
};
const block = ({ mode }: { mode: string }) => css.split(`[data-color-scheme="${mode}"] {`)[1]!.split("\n}")[0]!;
const value = ({ mode, name }: { mode: string; name: string }) => new RegExp(`${name}:\\s*(#[\\da-f]{6})`).exec(block({ mode }))?.[1] ?? "";

// The floor for each mode is the sage-cast border that these greys replaced.
it.each([["light", "#849289"], ["dark", "#6b7277"]])("rests %s controls in a plain grey that reads no weaker", (mode, before) => {
  const border = value({ mode, name: "--jini-control-border" });
  expect(border).toMatch(/^#([\da-f]{2})\1\1$/);
  const backgrounds = [value({ mode, name: `--jini-theme-${mode}-bg` }), value({ mode, name: `--jini-theme-${mode}-surface` }),
    value({ mode, name: "--jini-card-bg" })];
  for (const background of backgrounds) {
    expect(background).not.toBe("");
    expect(contrast({ first: border, second: background })).toBeGreaterThanOrEqual(contrast({ first: before, second: background }));
    // Controls need 3:1 against what they sit on (WCAG 1.4.11).
    expect(contrast({ first: border, second: background })).toBeGreaterThanOrEqual(3);
  }
});
