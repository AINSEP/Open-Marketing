/** The one date format: the person's language, and their own time zone unless one is given (the long time style names it). */
export function formatDate({ value, locale }: { value: number; locale: string }): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(value);
}

export function formatDateTime({ value, locale, timeZone }: { value: number; locale: string; timeZone?: string }): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'long', timeZone }).format(value);
}
