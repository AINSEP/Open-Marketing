export function orderedTokens({ template, values }: { template: string; values: Readonly<Record<string, unknown>> }) {
  return Object.keys(values).sort((left, right) => template.indexOf(left) - template.indexOf(right));
}
