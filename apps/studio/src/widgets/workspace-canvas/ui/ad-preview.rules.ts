import type { AdCallToAction } from '@open-marketing/contracts';
import type { I18nContextValue } from '@jini-ai/ui';

type ButtonText = I18nContextValue['t'];

/** English source labels for the neutral call-to-action values; each ad-network plugin maps the value to its own button. */
export const callToActionLabels = {
  learn_more: 'Learn more', shop_now: 'Shop now', sign_up: 'Sign up', contact_us: 'Contact us',
  book_now: 'Book now', download: 'Download', subscribe: 'Subscribe', get_quote: 'Get quote',
} as const satisfies Record<AdCallToAction, string>;

export function knownCallToAction({ value }: { value: string }): AdCallToAction | undefined {
  return Object.hasOwn(callToActionLabels, value) ? value as AdCallToAction : undefined;
}

export function callToActionOptions({ t }: { t: ButtonText }) {
  return [{ value: '', label: t('No button') },
    ...Object.entries(callToActionLabels).map(([value, label]) => ({ value, label: t(label) }))];
}

/** The short site name an ad shows under its picture; an unparsable link shows as written. */
export function linkHost({ url }: { url: string }): string {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { /* Keep the supplied text when there is no hostname to display. */ return url; }
}
