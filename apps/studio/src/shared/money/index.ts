import type { Money } from '@open-marketing/contracts';

/** Money is stored in the currency's smallest unit, and how many decimals that is depends on the currency:
 * none for the yen, two for the dollar, three for the Kuwaiti dinar. An unusable code throws, as Intl does. */
export function currencyDigits({ currency }: { currency: string }): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

/** The amount as the reader's language writes it. `trimZeros` shows a whole amount without decimals.
 * @example formatMoney({ money: { currency: 'USD', minorUnits: 800 }, locale: 'en' }) // $8.00 */
export function formatMoney({ money, locale }: { money: Money; locale?: string }, { trimZeros = false }: { trimZeros?: boolean } = {}): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency: money.currency, ...(trimZeros && { minimumFractionDigits: 0 }) })
    .format(money.minorUnits / 10 ** currencyDigits(money));
}

/** The exact amount as plain digits with every decimal, for an input or beside a currency code. */
export function decimalAmount({ money }: { money: Money }): string {
  const digits = currencyDigits(money);
  const text = String(money.minorUnits).padStart(digits + 1, '0');
  return digits === 0 ? text : text.slice(0, -digits) + '.' + text.slice(-digits);
}
