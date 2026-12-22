import { useI18n } from '@jini-ai/ui';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import type { StudioApiPort, StudioRow, StudioRuntime } from '../../../shared/api/index.js';
import { dailyAmount } from './CampaignDetail.rules.js';
import { useBrandOffers, useCostPerLead } from './CampaignGoals.hooks.js';

const { Select, TextField } = studioAdminKit.components;
const brandHref = '#creative?tab=brand-profile';
type Reads = { row: StudioRow; api: StudioApiPort; runtime: StudioRuntime };

/** The offer and cost target rows of the campaign facts list. */
export function CampaignGoalFacts({ row, api, runtime }: Reads) {
  const { t, locale } = useI18n();
  const offers = useBrandOffers({ api, runtime, wanted: !!row.offer });
  const cost = useCostPerLead({ row, api, runtime });
  const dropped = !!row.offer && !!offers && !offers.includes(row.offer);
  return <>
    <div><dt>{t('Offer')}</dt><dd>{row.offer ?? t('Not set')}{dropped && <p role="status">{t('This offer is no longer in the brand kit.')}</p>}</dd></div>
    <div><dt>{t('Target cost per lead')}</dt><dd>{row.targetCostPerLead ? dailyAmount({ cap: row.targetCostPerLead, locale }) : t('Not set')}</dd></div>
    {row.targetCostPerLead && <div><dt>{t('Actual cost per lead (last 30 days)')}</dt><dd>{cost
      ? new Intl.NumberFormat(locale, { style: 'currency', currency: cost.currency }).format(cost.amount) : t('Not enough data yet')}</dd></div>}
  </>;
}

type FieldsProps = Reads & { offer: string; targetAmount: string;
  onOffer(required: { value: string }): void; onTargetAmount(required: { value: string }): void };

/** A saved offer stays selectable after the brand kit drops it, so other edits never clear it. */
export function CampaignGoalFields({ row, api, runtime, offer, targetAmount, onOffer, onTargetAmount }: FieldsProps) {
  const { t } = useI18n();
  const offers = useBrandOffers({ api, runtime, wanted: true });
  const names = [...new Set([...(offers ?? []), ...(row.offer ? [row.offer] : [])])];
  return <>
    <Select label={t('Offer')} value={offer} onValueChange={onOffer}
      options={[{ value: '', label: t('No offer') }, ...names.map(name => ({ value: name, label: name }))]} />
    {offers?.length === 0 && <p>{t('The confirmed brand kit has no offers yet.')} <a href={brandHref}>{t('Open Brand')}</a></p>}
    <TextField label={t('Target cost per lead')} value={targetAmount} onValueChange={onTargetAmount} />
  </>;
}
