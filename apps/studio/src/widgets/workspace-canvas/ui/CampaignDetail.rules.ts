import { formatTimestamp } from '@jini-ai/core/text';
import type { Money } from '@open-marketing/contracts';
import { updateCampaignSchema } from '@open-marketing/campaign-wire';
import type { StudioRow } from '../../../shared/api/index.js';

export const campaignsHref = '#campaigns';
export const campaignHref = ({ id }: { id: string }) => campaignsHref + '?campaign=' + encodeURIComponent(id);
/** Opens the campaign with its editor already open; the detail page drops the flag once it has read it. */
export const campaignEditHref = ({ id }: { id: string }) => campaignHref({ id }) + '&edit=1';
export const objectives = { traffic: 'Website visits', leads: 'Leads', sales: 'Sales' } as const;
type Ad = NonNullable<StudioRow['ads']>[number];
export type EditFields = { name: string; objective: keyof typeof objectives; amount: string; currency: string; start: string; end: string; timezone: string; ads: Ad[]; targetAmount: string; offer: string };

function currencyFormat({ currency, locale }: { currency: string; locale?: string }) {
  return new Intl.NumberFormat(locale, { style: 'currency', currency, minimumFractionDigits: 0 });
}
function currencyUnits({ currency }: { currency: string }) {
  return 10 ** (currencyFormat({ currency }).resolvedOptions().maximumFractionDigits ?? 2);
}
export function dailyAmount({ cap, locale }: { cap: Money; locale: string }): string {
  return currencyFormat({ currency: cap.currency, locale }).format(cap.minorUnits / currencyUnits(cap));
}
export function campaignDates({ schedule, locale }: { schedule: NonNullable<StudioRow['schedule']>; locale: string }) {
  const dates = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: schedule.timezone });
  const { start, end } = schedule.window;
  // The window is half-open: it ends at the midnight that starts the next day, so name the last day it covers.
  return dates.format(start) + ' – ' + dates.format(end > start ? end - 1 : end);
}
function dateValue({ epoch, timezone }: { epoch: number; timezone: string }) {
  return formatTimestamp({ iso: new Date(epoch).toISOString() }, { viewerTimeZone: timezone }).split(' ')[0];
}

function amountText({ money }: { money: Money | null | undefined }) {
  return money ? String(money.minorUnits / currencyUnits(money)) : '';
}

export function editFields({ row }: { row: StudioRow }): EditFields {
  const { dailySpendCap: cap, targetCostPerLead: target, schedule } = row;
  const timezone = schedule?.timezone ?? 'UTC';
  return { name: row.title, objective: row.objective ?? 'traffic', timezone, ads: row.ads ?? [],
    amount: amountText({ money: cap }), currency: cap?.currency ?? target?.currency ?? 'USD',
    targetAmount: amountText({ money: target }), offer: row.offer ?? '',
    start: schedule ? dateValue({ epoch: schedule.window.start, timezone }) : '',
    end: schedule ? dateValue({ epoch: schedule.window.end, timezone }) : '' };
}

/** Calendar dates are midnight in the selected IANA zone. */
function midnight({ day, timezone }: { day: string; timezone: string }) {
  const target = Date.parse(day + 'T00:00:00Z');
  let epoch = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const zoned = formatTimestamp({ iso: new Date(epoch).toISOString() }, { viewerTimeZone: timezone });
    const adjustment = target - Date.parse(zoned.replace(' ', 'T') + ':00Z');
    if (adjustment === 0) return epoch;
    epoch += adjustment;
  }
  throw new Error('Midnight unavailable in this time zone');
}

function schedulePatch({ row, original, fields }: { row: StudioRow; original: EditFields; fields: EditFields }) {
  const sameZone = fields.timezone === original.timezone;
  if (!row.schedule || (fields.start === original.start && fields.end === original.end && sameZone)) return;
  const originalWindow = row.schedule.window;
  return { timezone: fields.timezone, window: {
    start: sameZone && fields.start === original.start ? originalWindow.start : midnight({ day: fields.start, timezone: fields.timezone }),
    end: sameZone && fields.end === original.end ? originalWindow.end : midnight({ day: fields.end, timezone: fields.timezone }),
  } };
}

/** Blank clears, unchanged is left out, and the amount is stored in the currency's minor units. */
function moneyPatch({ original, fields, key }: { original: EditFields; fields: EditFields; key: 'amount' | 'targetAmount' }) {
  const amount = fields[key].trim();
  if (original[key] === fields[key] && (original.currency === fields.currency || !amount)) return;
  if (!amount) return null;
  const scaled = Number(amount) * currencyUnits(fields);
  if (!/^\d+(?:\.\d+)?$/.test(amount) || Math.abs(scaled - Math.round(scaled)) > 1e-7) throw new Error('Invalid amount');
  return { currency: fields.currency, minorUnits: Math.round(scaled) };
}

/** Lets the form name the target when it is the amount that cannot be saved. */
export function validTarget({ original, fields }: { original: EditFields; fields: EditFields }) {
  try { return moneyPatch({ original, fields, key: 'targetAmount' })?.minorUnits !== 0; }
  catch { /* An invalid monetary target needs a field error. */ return false; }
}

/** Cleared fields leave no undefined keys, which the JSON tool boundary refuses; a fully blank ad is dropped. */
function savedAds({ ads }: { ads: Ad[] }): Ad[] {
  return ads.map(ad => Object.fromEntries(Object.entries(ad).filter(([, value]) => value !== undefined)) as Ad)
    .filter(ad => Object.keys(ad).length > 0);
}

export function updateInput({ row, original, fields }: { row: StudioRow; original: EditFields; fields: EditFields }) {
  try {
    const schedule = schedulePatch({ row, original, fields });
    const dailySpendCap = moneyPatch({ original, fields, key: 'amount' });
    const targetCostPerLead = moneyPatch({ original, fields, key: 'targetAmount' });
    return updateCampaignSchema.safeParse({ campaignId: row.id, expectedRevision: row.revision, patch: {
      ...(original.name !== fields.name ? { name: fields.name } : {}),
      ...(original.objective !== fields.objective ? { objective: fields.objective } : {}),
      ...(schedule ? { schedule } : {}),
      ...(dailySpendCap !== undefined ? { dailySpendCap } : {}),
      ...(targetCostPerLead !== undefined ? { targetCostPerLead } : {}),
      ...(original.offer !== fields.offer ? { offer: fields.offer || null } : {}),
      ...(JSON.stringify(original.ads) !== JSON.stringify(fields.ads) ? { ads: savedAds({ ads: fields.ads }) } : {}),
    } }).data;
  } catch { /* An unparseable edit cannot produce a valid save request. */ return undefined; }
}
