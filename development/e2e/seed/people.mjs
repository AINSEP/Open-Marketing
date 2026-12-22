/** Leads, contacts, segments, conversations, memory and brand. */
import { arabic, body, email, japanese, longText, person, title, when } from './data.mjs';

const consents = ['unknown', 'not_granted', 'reported_granted'];
const kinds = ['manual', 'call', 'booking'];
const stages = ['contacted', 'qualified', 'won', 'lost'];

function leadInput(i) {
  const kind = kinds[i % kinds.length];
  return { name: i < 3 ? title(i, 160) : person(i), source: ['Expo', 'Website form', 'Creator referral'][i % 3],
    consent: consents[i % consents.length], email: email(i), kind,
    ...(kind === 'manual' ? {} : { enquiredAt: when(i).toISOString() }) };
}

export async function leads({ tool, many }) {
  const made = await many('leads', 36, i => tool('om_leads_add', leadInput(i)));
  await many('lead stages', Math.min(made.length, 16), i => tool('om_leads_set_stage', { leadId: made[i].leadId,
    expectedRevision: made[i].revision ?? 1, to: stages[i % stages.length], changeId: 'seed-stage-' + i }));
  await many('lead tags', Math.min(made.length, 12), i => tool('om_leads_tag_add', { leadIds: [made[i].leadId],
    tag: ['vip', 'spring', japanese.slice(0, 20)][i % 3], changeId: 'seed-tag-' + i }));
  await many('contacts', 32, i => tool('om_contacts_upsert', { identifiers: [{ kind: 'email', raw: email(100 + i) }] }));
  await many('segments', 30, i => tool('om_audience_segment_save', { name: title(i, 120), rules: { createdWithinDays: 30 + i } }));
}

export async function conversations({ api, tool, many }) {
  await many('conversations', 32, async i => {
    const created = await api({ path: '/api/conversations', body: {} });
    const conversationId = created.id ?? created.conversationId ?? created.conversation?.id;
    return tool('om_conversation_rename', { conversationId, title: title(i, 120) });
  });
}

export async function memory({ tool, many }) {
  await many('memory facts', 30, i => tool('om_memory_save', { name: title(i, 120), fact: i === 0 ? longText.slice(0, 4000) : body(i) }));
}

const kit = () => ({ business: { name: 'Lumen Beauty', facts: ['Makeup brand with a video app called Clipkit.', longText.slice(0, 500), arabic] },
  offers: Array.from({ length: 12 }, (_, i) => ({ name: title(i, 120), facts: [body(i).slice(0, 300)] })),
  audience: { pains: ['Shade matching is hard', japanese], goals: ['Look good on camera'] },
  voice: { use: ['warm', 'plain'], avoid: ['hype'] },
  colours: [{ hex: '#C2416B', role: 'primary' }, { hex: '#111827', role: 'text' }], fonts: [{ family: 'Inter', role: 'body' }],
  logoAssetIds: [], assetIds: [], prohibitedClaims: ['cures anything'] });

export async function brand({ tool, many }) {
  await many('brand kit', 1, async () => {
    const draft = await tool('om_brand_save_draft', { expectedRevision: 0, kit: kit() });
    return tool('om_brand_confirm', { revision: draft.revision });
  });
}
