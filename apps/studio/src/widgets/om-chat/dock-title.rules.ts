const headerTitleChars = 20;

/** The header label, plus the full title as a tooltip only when the label had to be cut. */
export function headerTitle({ title }: { title: string }): { label: string; tooltip?: string } {
  const chars = Array.from(title);
  if (chars.length <= headerTitleChars) return { label: title };
  return { label: chars.slice(0, headerTitleChars - 1).join('').trimEnd() + '…', tooltip: title };
}
