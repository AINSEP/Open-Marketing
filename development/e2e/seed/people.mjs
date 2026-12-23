/** Leads, contacts, segments, conversations, memory and brand. */
import { arabic, body, email, japanese, longText, person, title, when } from './data.mjs';

const consents = ['unknown', 'not_granted', 'reported_granted'];
const kinds = ['manual', 'call', 'booking'];
const stages = ['qualified', 'won', 'disqualified', 'spam'];

function leadInput({ i }) {
  const kind = kinds[i % kinds.length];
  return { name: i < 3 ? title({ i, max: 160 }) : person({ i }), source: ['Expo', 'Website form', 'Creator referral'][i % 3],
    consent: consents[i % consents.length], email: email({ i }), kind,
    ...(kind === 'manual' ? {} : { enquiredAt: when({ i }).toISOString() }) };
}

export async function leads({ tool, many }) {
  const made = await many({ label: 'leads', count: 36, work: ({ i }) => tool({ name: 'om_leads_add', input: leadInput({ i }) }) });
  await many({ label: 'lead stages', count: Math.min(made.length, 16), work: ({ i }) => tool({ name: 'om_leads_set_stage', input: { leadId: made[i].leadId,
    expectedRevision: made[i].revision ?? 1, to: stages[i % stages.length], changeId: 'seed-stage-' + i } }) });
  await many({ label: 'lead tags', count: Math.min(made.length, 12), work: ({ i }) => tool({ name: 'om_leads_tag_add', input: { leadIds: [made[i].leadId],
    tag: ['vip', 'spring', japanese.slice(0, 20)][i % 3], changeId: 'seed-tag-' + i } }) });
  await many({ label: 'contacts', count: 32, work: ({ i }) => tool({ name: 'om_contacts_upsert', input: { identifiers: [{ kind: 'email', raw: email({ i: 100 + i }) }] } }) });
  await many({ label: 'segments', count: 30, work: ({ i }) => tool({ name: 'om_audience_segment_save', input: { name: title({ i, max: 120 }), rules: { createdWithinDays: 30 + i } } }) });
}

export async function conversations({ api, tool, many }) {
  await many({ label: 'conversations', count: 32, work: async ({ i }) => {
    const created = await api({ path: '/api/conversations', body: {} });
    const conversationId = created.id ?? created.conversationId ?? created.conversation?.id;
    return tool({ name: 'om_conversation_rename', input: { conversationId, title: title({ i, max: 120 }) } });
  } });
}

export async function memory({ tool, many }) {
  await many({ label: 'memory facts', count: 30, work: ({ i }) => tool({ name: 'om_memory_save', input: { name: title({ i, max: 120 }), fact: i === 0 ? longText.slice(0, 4000) : body({ i }) } }) });
}

const kit = () => ({ business: { name: 'Lumen Beauty', facts: ['Makeup brand with a video app called Clipkit.', longText.slice(0, 500), arabic] },
  offers: Array.from({ length: 12 }, (_, i) => ({ name: title({ i, max: 120 }), facts: [body({ i }).slice(0, 300)] })),
  audience: { pains: ['Shade matching is hard', japanese], goals: ['Look good on camera'] },
  voice: { use: ['warm', 'plain'], avoid: ['hype'] },
  colours: [{ hex: '#C2416B', role: 'primary' }, { hex: '#111827', role: 'text' }], fonts: [{ family: 'Inter', role: 'body' }],
  logoAssetIds: [], assetIds: [], prohibitedClaims: ['cures anything'] });

export async function brand({ tool, many }) {
  await many({ label: 'brand kit', count: 1, work: async () => {
    const draft = await tool({ name: 'om_brand_save_draft', input: { expectedRevision: 0, kit: kit() } });
    return tool({ name: 'om_brand_confirm', input: { revision: draft.revision } });
  } });
}
