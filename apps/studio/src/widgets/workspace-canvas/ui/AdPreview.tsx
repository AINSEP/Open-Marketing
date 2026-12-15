import { useT } from '@jini-ai/ui';
import type { StudioApiPort, StudioRow } from '../../../shared/api/index.js';
import { callToActionLabels, linkHost } from './ad-preview.rules.js';
import './ad-preview.css';

type Ad = NonNullable<StudioRow['ads']>[number];

/** One saved ad laid out the way people will see it: text, picture, link line, headline and button. */
export function AdPreview({ ad, number, media }: { ad: Ad; number: number; media?: StudioApiPort['media'] }) {
  const t = useT();
  return <article className="ad-preview" aria-label={t('Ad {number}', { number })}>
    {ad.primaryText && <p className="ad-preview-text">{ad.primaryText}</p>}
    {ad.creativeId && media && <img className="ad-preview-image" src={media.contentUrl({ id: ad.creativeId })} alt="" />}
    <div className="ad-preview-footer">
      <div className="ad-preview-copy">
        {ad.destinationUrl && <span className="ad-preview-host">{linkHost({ url: ad.destinationUrl })}</span>}
        {ad.headline && <strong className="ad-preview-headline">{ad.headline}</strong>}
        {ad.description && <span className="ad-preview-description">{ad.description}</span>}
      </div>
      {ad.callToAction && <span className="ad-preview-cta">{t(callToActionLabels[ad.callToAction])}</span>}
    </div>
    {ad.destinationUrl && <a className="ad-preview-link" href={ad.destinationUrl} target="_blank" rel="noreferrer">{ad.destinationUrl}</a>}
  </article>;
}
