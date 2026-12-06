import { createHash } from 'node:crypto';

const names = { adimages: '901', adcreatives: '902', campaigns: '903', adsets: '904', ads: '905' };
const collections = /^\/act_123\/(adimages|adcreatives|campaigns|adsets|ads)$/;
const decode = ({ body }) => Object.fromEntries([...new URLSearchParams(body)].map(([key, value]) => [
  key, /^[\[{]/.test(value) ? JSON.parse(value) : value,
]));

export function pausedAds({ creativeDigest }) {
  const entities = new Map();
  let authorized = false;
  return {
    authorize() { authorized = true; },
    read({ path }) {
      if (path === '/903/adsets') return { data: [...entities.values()].filter(row => row.campaign_id === '903') };
      if (path === '/904/ads') return { data: [...entities.values()].filter(row => row.adset_id === '904') };
      return entities.get(path.slice(1));
    },
    write({ path, body, image }) {
      const collection = collections.exec(path)?.[1];
      if (!authorized || !collection) return { code: 405 };
      const id = names[collection];
      if (entities.has(id)) return { code: 409 };
      if (collection === 'adimages') {
        const digest = createHash('sha256').update(image ?? Buffer.alloc(0)).digest('hex');
        if (digest !== creativeDigest) return { code: 422 };
        entities.set(id, { id });
        return { code: 200, value: { images: { bytes: { hash: 'fixture-paused-image' } } } };
      }
      return writePausedEntity({ collection, body, id, entities });
    },
  };
}


function writePausedEntity({ collection, body, id, entities }) {
  const input = decode({ body });
  if (collection !== 'adcreatives' && input.status !== 'PAUSED') return { code: 422 };
  const row = { ...input, id, account_id: '123', configured_status: 'PAUSED', effective_status: 'PAUSED' };
  if (row.creative) row.creative = { id: row.creative.creative_id };
  if (collection === 'adsets' && row.campaign_id !== '903') return { code: 422 };
  if (collection === 'ads' && (row.adset_id !== '904' || row.creative?.id !== '902')) return { code: 422 };
  entities.set(id, row);
  // The final ad is durable even though the provider loses the response.
  return { code: 200, value: { id }, lost: collection === 'ads' };
}
