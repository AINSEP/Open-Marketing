import { expect, it } from 'vitest';
import { summaryMoney } from '../src/features/approve/model/rules.js';
import { currencyDigits, decimalAmount, formatMoney } from '../src/shared/money/index.js';
import { dailyAmount } from '../src/widgets/workspace-canvas/ui/CampaignDetail.rules.js';
import { formatQuote } from '../src/widgets/workspace-canvas/ui/NewGeneration.hooks.js';
import { costText } from '../src/widgets/workspace-canvas/ui/WorkspaceCanvas.hooks.js';

const plain = ({ text }: { text: string | undefined }) => text?.replaceAll('\u00a0', ' ');

it.each([
  { currency: 'JPY', digits: 0, shown: '¥12,345', decimal: '12345', quote: '12345 JPY' },
  { currency: 'USD', digits: 2, shown: '$123.45', decimal: '123.45', quote: '$123.45' },
  { currency: 'KWD', digits: 3, shown: 'KWD 12.345', decimal: '12.345', quote: '12.345 KWD' },
])('shows 12345 smallest units of $currency with its own $digits decimals everywhere', ({ currency, digits, shown, decimal, quote }) => {
  const money = { currency, minorUnits: 12345 };
  expect(currencyDigits({ currency })).toBe(digits);
  expect(decimalAmount({ money })).toBe(decimal);
  expect(plain({ text: formatMoney({ money, locale: 'en' }) })).toBe(shown);
  expect(plain({ text: summaryMoney({ money, locale: 'en' }) })).toBe(shown);
  expect(plain({ text: costText({ money, locale: 'en', t: key => key }) })).toBe(shown);
  expect(plain({ text: dailyAmount({ cap: money, locale: 'en' }) })).toBe(shown);
  expect(plain({ text: formatQuote({ cost: money }) })).toBe(quote);
});

it('pads an amount below one whole unit, and drops zero decimals only where asked', () => {
  expect(['JPY', 'USD', 'KWD'].map(currency => decimalAmount({ money: { currency, minorUnits: 7 } }))).toEqual(['7', '0.07', '0.007']);
  const money = { currency: 'USD', minorUnits: 800 };
  expect(formatMoney({ money, locale: 'en' })).toBe('$8.00');
  expect(dailyAmount({ cap: money, locale: 'en' })).toBe('$8');
});

it('keeps the amount of a currency code nobody can format, and says when a cost is not known', () => {
  expect(summaryMoney({ money: { currency: 'X1', minorUnits: 1200 }, locale: 'en' })).toBe('1,200 minor units X1');
  expect(costText({ money: null, locale: 'en', t: key => key })).toBe('Unavailable · not confirmed free');
});
