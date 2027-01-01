function dateParts({ value }: { value: string }): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  if (date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day) return date;
}

/** Format ticks only. The raw categories remain available in tooltips and data. */
export function dateLabels({ categories, locale }: { categories: string[]; locale?: string }) {
  const dates = categories.map(value => dateParts({ value }));
  const years = new Set(dates.flatMap(date => date ? [date.getUTCFullYear()] : []));
  if (!years.size) return;
  const options: Intl.DateTimeFormatOptions = { timeZone: 'UTC', month: 'short', day: 'numeric', year: years.size > 1 ? 'numeric' : undefined };
  let format: Intl.DateTimeFormat;
  try { format = new Intl.DateTimeFormat(locale ?? 'en-US', options); }
  catch { /* Unsupported chart locales use the default date format. */ format = new Intl.DateTimeFormat('en-US', options); }
  const labels = new Map(categories.map((value, index) => [value, dates[index] ? format.format(dates[index]) : value]));
  return ({ value }: { value: string }) => labels.get(value) ?? value;
}

function commonStart({ first, last }: { first: string; last: string }): number {
  let index = 0;
  while (index < first.length && first[index] === last[index]) index++;
  return index;
}

const tokenKinds = [/\p{N}/u, /[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}]/u];

/** A tick may drop whole words, never part of a word or a number: "Dec 10" must not read "…0". */
function tokenStart({ value, index }: { value: string; index: number }): number {
  let start = index;
  while (start > 0 && start < value.length && tokenKinds.some(kind => kind.test(value[start - 1]!) && kind.test(value[start]!))) start--;
  return start;
}

export function categoryLabels({ categories, width }: { categories: string[]; width: number }) {
  const visibleCharacters = Math.max(4, Math.floor(width / 7) - 1);
  const byStart = new Map<string, string[]>();
  for (const value of new Set(categories)) {
    const start = value.slice(0, visibleCharacters);
    const group = byStart.get(start) ?? [];
    group.push(value);
    byStart.set(start, group);
  }
  const shortened = new Map<string, string>();
  for (const group of byStart.values()) {
    if (group.length < 2) continue;
    group.sort();
    group.forEach((value, index) => {
      const before = commonStart({ first: value, last: group[index - 1] ?? '' });
      const after = commonStart({ first: value, last: group[index + 1] ?? '' });
      const start = tokenStart({ value, index: Math.max(before, after) });
      const ending = value.slice(start).trimStart();
      // A label that fits whole stays whole.
      if (value.length > visibleCharacters + 2 && start && ending) shortened.set(value, '…' + ending);
    });
  }
  return ({ value }: { value: string }) => shortened.get(value) ?? value;
}
