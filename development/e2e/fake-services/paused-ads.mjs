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
    /** The owner switches a deployed entity on in the ad platform's own manager, outside OM. */
    resume({ id }) {
      const row = entities.get(id);
      if (!row) throw new Error('Fixture entity ' + id + ' was never deployed');
      entities.set(id, { ...row, configured_status: 'ACTIVE', effective_status: 'ACTIVE' });
    },
    /** The fake platform's own record of an entity, for assertions on remote state. */
    state({ id }) { return entities.get(id) && { ...entities.get(id) }; },
    read({ path, fields }) {
      if (path === '/903/adsets') return { data: [...entities.values()].filter(row => row.campaign_id === '903') };
      if (path === '/904/ads') return { data: [...entities.values()].filter(row => row.adset_id === '904') };
      if (path === '/act_123/campaigns') return { data: [...entities.values()].filter(row => row.id === '903') };
      // Account edges carry each ad's campaign, as the status read filters on campaign.id.
      if (path === '/act_123/ads') return { data: [...entities.values()].filter(row => row.id === '905').map(row => ({ ...row, campaign_id: '903' })) };
      // The status read asks here for the budget of a campaign that has none of its own.
      if (path === '/act_123/adsets') return { data: [...entities.values()].filter(row => row.id === '904').map(row => project({ row, fields })) };
      return project({ row: entities.get(path.slice(1)), fields });
    },
    write({ path, body, image }) {
      const entity = /^\/(\d+)$/.exec(path)?.[1];
      if (authorized && entity) return updateStatus({ body, entity, entities });
      const collection = collections.exec(path)?.[1];
      // Like the real API, a validate-only campaign call checks the fields and creates nothing, so it needs no card.
      if (collection === 'campaigns' && decode({ body }).execution_options?.includes('validate_only'))
        return { code: 200, value: { success: true }, checked: true };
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


/** Graph node reads return only the requested fields, like the real API. */
function project({ row, fields }) {
  if (!row || !fields) return row;
  const projected = {};
  for (const name of fields.split(',')) if (Object.hasOwn(row, name)) projected[name] = row[name];
  return projected;
}

/** A halt-stop update may only pause an existing entity; readback then observes the new status. */
function updateStatus({ body, entity, entities }) {
  const row = entities.get(entity);
  if (!row) return { code: 404 };
  const input = decode({ body });
  if (input.status !== 'PAUSED') return { code: 422 };
  entities.set(entity, { ...row, configured_status: 'PAUSED', effective_status: 'PAUSED' });
  return { code: 200, value: { success: true } };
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
