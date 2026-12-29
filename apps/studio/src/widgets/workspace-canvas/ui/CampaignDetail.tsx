import { useI18n, useT } from '@jini-ai/ui';
import type { ReactElement } from 'react';
import { studioAdminKit } from '../../../shared/ui/admin-kit.js';
import { CampaignLaunchAction, CampaignStatus } from './CampaignSafetyCanvas.js';
import { campaignDates, campaignsHref, dailyAmount, objectives } from './CampaignDetail.rules.js';
import { imageOptions, useCampaignDetail } from './CampaignDetail.hooks.js';
import { AdPreview } from './AdPreview.js';
import { CampaignGoalFacts, CampaignGoalFields } from './CampaignGoals.js';
import { callToActionOptions } from './ad-preview.rules.js';

const { Badge, Button, ConfirmDialog, Menu, Notice, Select, TextArea, TextField } = studioAdminKit.components;
type Props = Parameters<typeof useCampaignDetail>[0];
type Model = ReturnType<typeof useCampaignDetail>;

export function CampaignDetail({ row, api, runtime, refresh, startEditing }: Props) {
  const { t, locale } = useI18n();
  const model = useCampaignDetail({ row, api, runtime, refresh, startEditing });
  const deployed = !!row.deploymentOperationId;
  const missing = model.missing;
  return <div className="canvas-card-body campaign-detail">
    <a href={campaignsHref}>{t('Back to campaigns')}</a>
    <h3>{row.title}</h3><CampaignStatus status={row.status} deployed={deployed} />
    {deployed && <p>{t('Sent to the ad platform. Duplicate it to make a changed copy.')}</p>}
    {row.localState === 'paused' && !deployed && <p>{t('Nothing was sent or spent.')}</p>}
    {row.detail && row.detail !== row.objective && <p>{row.detail}</p>}
    {missing && <p role="status"><Badge>{missing}</Badge></p>}
    {model.notice && <Notice tone="warning">{t(model.notice)}</Notice>}
    {model.status && <p role="status">{t(model.status)}</p>}
    {model.editor ? <CampaignForm model={model} row={row} api={api} runtime={runtime} /> : <>
      <dl className="domain-facts">
        <div><dt>{t('Daily limit')}</dt><dd>{row.dailySpendCap ? t('{amount} per day', { amount: dailyAmount({ cap: row.dailySpendCap, locale }) }) : t('Not set')}</dd></div>
        <div><dt>{t('Dates')}</dt><dd>{row.schedule ? campaignDates({ schedule: row.schedule, locale }) + ' · ' + row.schedule.timezone : t('Not set')}</dd></div>
        <div><dt>{t('Objective')}</dt><dd>{row.objective ? t(objectives[row.objective]) : t('Not set')}</dd></div>
        <div><dt>{t('Countries')}</dt><dd>{row.countries?.join(', ') || t('Not set')}</dd></div>
        <div><dt>{t('Ad accounts')}</dt><dd>{row.targetAccountIds?.join(', ') || t('No ad account selected')}</dd></div>
        <CampaignGoalFacts row={row} api={api} runtime={runtime} />
      </dl>
      {adPreviews({ row, api })}
      {model.editable && <div className="integration-actions"><Button onPress={model.edit} disabled={model.busy}>{t('Edit campaign')}</Button>
        <Menu label={t('More actions')} items={model.actions} disabled={model.busy} /></div>}
      {model.sent && <div className="integration-actions"><Button variant="secondary" onPress={model.pause} disabled={model.busy}>{t('Pause at ad platform')}</Button>
        <Menu label={t('More actions')} items={model.sentActions} disabled={model.busy} /></div>}
    </>}
    {row.status === 'paused' && row.deploymentOperationId && <CampaignLaunchAction key={row.deploymentOperationId} api={api} runtime={runtime}
      campaignId={row.id} deploymentOperationId={row.deploymentOperationId} />}
    <ConfirmDialog open={model.discard.open} title={t('Discard changes?')} confirmLabel={t('Discard changes')} cancelLabel={t('Keep editing')}
      actionAccessibleNames={{ confirm: t('Discard changes'), cancel: t('Keep editing') }} agentMayConfirm={false}
      onConfirm={model.discard.confirm} onCancel={model.discard.keep} />
  </div>;
}

function adPreviews({ row, api }: Pick<Props, 'row' | 'api'>) {
  const result: ReactElement[] = [];
  for (const [index, ad] of (row.ads ?? []).entries()) result.push(<AdPreview key={index} ad={ad} number={index + 1} media={api.media} />);
  return result.length ? <div className="ad-preview-list">{result}</div> : null;
}

function CampaignForm({ model, row, api, runtime }: Pick<Props, 'row' | 'api' | 'runtime'> & { model: Model }) {
  const t = useT();
  if (!model.editor) return null;
  const { fields } = model.editor;
  return <form onSubmit={model.save}>
    <fieldset disabled={model.busy}>
      <TextField label={t('Campaign name')} value={fields.name} onValueChange={model.change({ key: 'name' })} required />
      <Select label={t('Objective')} value={fields.objective} options={model.objectiveOptions} onValueChange={model.objective} />
      {row.localState === 'paused' && <TextField label={t('Daily limit')} value={fields.amount} onValueChange={model.change({ key: 'amount' })} />}
      <CampaignGoalFields row={row} api={api} runtime={runtime} offer={fields.offer} targetAmount={fields.targetAmount}
        onOffer={model.change({ key: 'offer' })} onTargetAmount={model.change({ key: 'targetAmount' })} />
      <TextField label={t('Currency')} value={fields.currency} onValueChange={model.change({ key: 'currency' })} />
      <div className="integration-actions">
        <label>{t('Start date')} <input type="date" value={fields.start} onChange={model.dateChange({ key: 'start' })} required /></label>
        <label>{t('End date')} <input type="date" value={fields.end} onChange={model.dateChange({ key: 'end' })} required /></label>
      </div>
      <TextField label={t('Time zone')} value={fields.timezone} onValueChange={model.change({ key: 'timezone' })} required />
      {adFields({ model, api, t, ads: fields.ads })}
      <Button variant="secondary" onPress={model.addAd} disabled={fields.ads.length >= 20}>{t('Add an ad')}</Button>
    </fieldset>
    <div className="integration-actions"><Button type="submit" disabled={model.busy || !model.isDirty}>{t('Save changes')}</Button>
      <Button variant="secondary" onPress={model.discard.cancel} disabled={model.busy}>{t('Cancel')}</Button></div>
  </form>;
}

function adFields({ model, api, t, ads }: { model: Model; api: Props['api']; t: ReturnType<typeof useT>; ads: NonNullable<Props['row']['ads']> }): ReactElement[] {
  const result: ReactElement[] = [];
  for (const [index, ad] of ads.entries()) result.push(<fieldset key={index}>
    <legend>{t('Ad {number}', { number: index + 1 })}</legend>
    <Select label={t('Image')} value={ad.creativeId ?? ''} onValueChange={model.changeAd({ index, key: 'creativeId' })}
      options={imageOptions({ items: model.images, selected: ad.creativeId, none: t('No image') })} />
    {ad.creativeId && api.media && <img width={96} src={api.media.contentUrl({ id: ad.creativeId })} alt="" />}
    <TextField type="url" label={t('Landing page link')} value={ad.destinationUrl ?? ''} onValueChange={model.changeAd({ index, key: 'destinationUrl' })} />
    <TextField label={t('Headline')} value={ad.headline ?? ''} onValueChange={model.changeAd({ index, key: 'headline' })} />
    <TextArea label={t('Primary text')} rows={3} value={ad.primaryText ?? ''} onValueChange={model.changeAd({ index, key: 'primaryText' })} />
    <TextField label={t('Link description')} value={ad.description ?? ''} onValueChange={model.changeAd({ index, key: 'description' })} />
    <Select label={t('Button text')} value={ad.callToAction ?? ''} options={callToActionOptions({ t })} onValueChange={model.changeAd({ index, key: 'callToAction' })} />
    <Button variant="secondary" onPress={model.removeAd({ index })}>{t('Remove ad')}</Button>
  </fieldset>);
  return result;
}
