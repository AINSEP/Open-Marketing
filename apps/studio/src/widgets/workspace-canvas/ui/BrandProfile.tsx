import { Button, IconButton, TextArea } from '@jini-ai/ui-kit/react';
import { RemixIcon, useI18n, useT } from '@jini-ai/ui';
import { agentHandle } from '@jini-ai/core/agent-handles';
import type { ReactElement } from 'react';
import { ApprovalCard } from '../../../features/approve/index.js';
import { useBrandProfile } from './BrandProfile.hooks.js';
import type { BrandProfileProps, BrandOfferProps, BrandFieldProps } from './BrandProfile.hooks.js';

type BrandProfileViewProps = BrandProfileProps & { creative?: boolean };

/** Creative's compact brand editor; sample workspaces never mount the live hook.
 * @example <BrandProfile api={api} runtime={runtime} sample={false} onOpenChat={openChat} />
 */
export function BrandProfile(props: BrandProfileViewProps): ReactElement {
  const t = useT();
  return props.sample ? <section aria-label={t("Brand profile")}><p>{t("Connect to your workspace server to edit the brand profile")}</p></section> : <BrandProfileEditor {...props} />;
}

/** Native fields and server cards; effects and event binding stay in the hook. */
function BrandProfileEditor(props: BrandProfileViewProps): ReactElement {
  const { t, locale } = useI18n();
  const numbers = new Intl.NumberFormat(locale);
  const brand = useBrandProfile(props);
  return <section className="canvas-card brand-profile" data-shell-surface="card" aria-label={t("Brand profile")}>
    <div className="canvas-card-body">
      <BrandProfileHeader creative={props.creative} refresh={brand.refresh} disabled={brand.busy || !!brand.watchedCard} />
      <form onSubmit={brand.save}>
        <fieldset disabled={brand.disabled}>
          <legend>{t("Business facts and copy guidance")}</legend>
          <p className="muted">{t("Enter one fact or rule per line. The assistant uses the version you confirmed.")}</p>
          <label>{t("Business name")}<input required {...brand.businessName} {...agentHandle({ handle: 'brand-business-name' }, { role: 'field', label: t('Business name') })} /></label>
          {brand.fields.map(renderField)}
          <BrandVisualFields logos={brand.logos} colours={brand.colours} fonts={brand.fonts} swatches={brand.swatches} />
          <fieldset {...agentHandle({ handle: 'brand-offers' }, { role: 'region', label: t('Offers / products and services') })}><legend>{t("Offers / products and services")}</legend>
            {brand.offers.map(renderOffer)}
            <button type="button" data-agent-element="brand-add-offer" data-agent-role="button" onClick={brand.addOffer} disabled={brand.offers.length >= 20}>{t("Add offer")}</button>
          </fieldset>
          {!brand.watchedCard && <button type="submit" className="jini-btn jini-btn-primary" data-watch-submit="brand">{t("Save draft")}</button>}
          {brand.latest?.status === 'draft' && <button type="button" onClick={brand.confirm}>{t('Confirm revision {revision}', { revision: numbers.format(brand.latest.revision) })}</button>}
        </fieldset>
        {brand.watchedCard && <ApprovalCard key={brand.watchedCard.cardId} card={brand.watchedCard} api={props.api} runtime={props.runtime}
        sample={false} humanOnly allowLabel={t('Save draft')} onDecision={brand.onWatchDecision} />}
      </form>
      <section aria-label={t("Latest brand revision")}><h3>{t("Latest revision")}</h3><p>{brand.latest ? t('Revision {revision} · {status} · {date}', { revision: numbers.format(brand.latest.revision), status: t(brand.latest.status === 'draft' ? 'draft' : 'confirmed'), date: new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).format(brand.latest.at) }) : t(props.creative ? 'No draft yet' : 'No revision loaded')}</p></section>
      <section aria-label={t("Confirmed brand revision")}><h3>{t("Confirmed revision")}</h3><p>{brand.confirmed ? t('Revision {revision} · {name}', { revision: numbers.format(brand.confirmed.revision), name: brand.confirmed.kit.business.name }) : t(props.creative ? 'No brand profile yet' : 'No confirmed profile')}</p>
      </section>
      {brand.card && <ApprovalCard key={brand.card.cardId} card={brand.card} api={props.api} runtime={props.runtime} sample={false} humanOnly={brand.card.arguments.tool === 'om_brand_save_draft'} />}
      {brand.error && <p role="alert">{brand.error}</p>}
      <p role="status">{brand.notice}</p>
      <p>{t("Ask the assistant to draft copy variants from the confirmed profile.")}</p>
      <button type="button" onClick={props.onOpenChat}>{t("Ask the assistant")}</button>
    </div>
  </section>;
}

function BrandProfileHeader({ creative, refresh, disabled }: { creative?: boolean; refresh: () => void; disabled: boolean }) {
  const t = useT();
  if (!creative) return <div className="section-heading"><Button variant="secondary" onPress={refresh} disabled={disabled}>{t('Refresh')}</Button></div>;
  return <header className="section-heading">
    <h2>{t('Brand profile')}</h2>
    <IconButton variant="ghost" className="om-icon-button" label={t('Refresh')} onPress={refresh} disabled={disabled}><RemixIcon name="refresh-line" size={18} /></IconButton>
  </header>;
}

/** Native textarea callback renders hook-bound values without introducing component closures. */
function renderField(field: BrandFieldProps): ReactElement {
  return <label key={field.field}>{field.label}<textarea rows={3} value={field.value} onChange={field.onChange} {...agentHandle({ handle: field.handle }, { role: 'field', label: field.label })} /></label>;
}
/** Controlled offer rows keep names and newline-separated facts together. */
function renderOffer(offer: BrandOfferProps): ReactElement {
  return <BrandOffer key={offer.key} offer={offer} />;
}

function BrandOffer({ offer }: { offer: BrandOfferProps }): ReactElement {
  const { t, locale } = useI18n();
  const number = new Intl.NumberFormat(locale).format(offer.index + 1);
  const handle = 'brand-offer-' + offer.key;
  return <fieldset {...agentHandle({ handle }, { role: 'region', label: offer.name || t('Offer {number}', { number }) })}><legend>{t('Offer {number}', { number })}</legend>
    <label>{t("Offer name")}<input required dir="auto" value={offer.name} onChange={offer.onNameChange} {...agentHandle({ handle: handle + '-name' }, { role: 'field', label: t('Offer name') })} /></label>
    <label>{t("Offer facts")}<textarea rows={3} value={offer.facts} onChange={offer.onFactsChange} {...agentHandle({ handle: handle + '-facts' }, { role: 'field', label: t('Offer facts') })} /></label>
    <button type="button" onClick={offer.remove} data-agent-element={handle + '-remove'} data-agent-role="button">{t('Remove offer {number}', { number })}</button>
  </fieldset>;
}

function renderSwatch({ hex, role, index }: ReturnType<typeof useBrandProfile>['swatches'][number]) {
  return <span key={index} className="brand-swatch" role="img" aria-label={(role + ' ' + hex).trim()} title={(role + ' ' + hex).trim()} style={{ backgroundColor: hex }} />;
}

function BrandVisualFields({ logos, colours, fonts, swatches }: Pick<ReturnType<typeof useBrandProfile>, 'logos' | 'colours' | 'fonts' | 'swatches'>) {
  const t = useT();
  return <fieldset>
    <legend>{t('Logo and colours')}</legend>
    <TextArea label={t('Logo IDs from Media')} rows={2} {...logos} />
    <p>{t('Open Media to find the ID of a logo you uploaded. Enter one ID per line.')} <a href="#media-library">{t('Open Media')}</a></p>
    <TextArea label={t('Brand colours')} rows={3} placeholder="#123456 Primary" {...colours} />
    <div className="brand-swatches">{swatches.map(renderSwatch)}</div>
    <p>{t('Enter one colour per line: the colour code, then where to use it. For example: #123456 Primary')}</p>
    <TextArea label={t('Brand fonts')} rows={3} {...fonts} />
    <p>{t('Enter one font per line: the font name, then |, then where to use it. For example: Inter | body')}</p>
  </fieldset>;
}
