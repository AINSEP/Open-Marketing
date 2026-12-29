import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const source = new URL("../src/", import.meta.url);
const sheets = readdirSync(source, { recursive: true, encoding: "utf8" })
  .filter(name => name.endsWith(".css") && !name.startsWith("themes/"));

/** Splits at a separator that is not inside parentheses or brackets. */
function split({ text, separator }: { text: string; separator: RegExp }) {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (depth === 0 && separator.test(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map(part => part.trim()).filter(Boolean);
}

/** A card, a tile or a boxed choice; a button or switch inside one is not the card. */
const isCard = ({ selector }: { selector: string }) => /\.overview-media a\b/.test(selector)
  || /(card|tile|theme-choice|batch-choice)(?![\w-])/.test(split({ text: selector, separator: /[\s>+~]/ }).at(-1)!);
const accentEdge = /(?:^|;)\s*(?:border|outline|box-shadow)[\w-]*\s*:[^;]*--jini-(?:accent|accent-strong|accent-hover|primary)(?![\w-])/;

it("outlines no card in the accent, whether resting, hovered or selected", () => {
  expect(sheets.length).toBeGreaterThan(5);
  const found = sheets.flatMap(name => {
    const css = readFileSync(new URL(name, source), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].filter(rule => accentEdge.test(rule[2]!))
      // The keyboard focus ring is not a card outline and stays in the accent.
      .flatMap(rule => split({ text: rule[1]!, separator: /,/ }).filter(selector => isCard({ selector }) && !selector.includes("focus-visible")))
      .map(selector => `${name}: ${selector}`);
  });
  expect(found).toEqual([]);
});
