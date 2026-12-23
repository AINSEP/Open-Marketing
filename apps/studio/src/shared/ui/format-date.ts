/** The one date format: the person's language, and their own time zone (which the long time style names). */
export function formatDate({ value, locale }: { value: number; locale: string }): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(value);
}

export function formatDateTime({ value, locale }: { value: number; locale: string }): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long' }).format(value);
}
