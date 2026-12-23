/** Campaigns, posts, emails, reports, forms, calendar and reminders. */
import { amount, body, email, longText, title, when } from './data.mjs';

const objectives = ['traffic', 'leads', 'sales'];

const budget = { minorUnits: 500, currency: 'USD' };
/** A draft must name an ad account; only a plan saved as paused may have none. */
const draftTargets = [{ pluginId: 'meta-ads', connectionId: 'fixture-meta', accountId: '123', dailyBudget: budget,
  expectedExposure: { ...budget, minorUnits: 7000 } }];

function campaignInput({ i }) {
  const start = when({ i, direction: i % 2 ? 1 : -1 }).getTime();
  return { ...(i % 2 ? { state: 'paused' } : {}), ...(i % 4 === 1 ? { dailySpendCap: { minorUnits: 100 + i * 997, currency: 'USD' } } : {}),
    campaign: { schemaVersion: 2, operationId: 'seed-campaign-' + i, name: title({ i }), objective: objectives[i % 3],
      schedule: { window: { start, end: start + 14 * 86_400_000 }, timezone: 'UTC' }, audience: { countries: ['US'] },
      ads: i % 5 ? [{ destinationUrl: 'https://example.com/offer/' + i, headline: title({ i, max: 30 }), primaryText: body({ i }).slice(0, 90) }] : [],
      targets: i % 2 ? [] : draftTargets } };
}

export async function campaigns({ tool, many }) {
  const made = await many({ label: 'campaigns', count: 32, work: ({ i }) => tool({ name: 'om_campaign_save_local', input: campaignInput({ i }) }) });
  return made[1]?.campaignId ?? made[0]?.campaignId;
}

export async function messages({ tool, many }) {
  await many({ label: 'post drafts', count: 32, work: ({ i }) => tool({ name: 'om_posts_draft_save', input: { text: i === 0 ? longText : body({ i }),
    channel: ['Instagram', 'TikTok', 'LinkedIn'][i % 3], ...(i % 2 ? { plannedAt: when({ i, direction: 1 }).getTime(), timeZone: 'UTC' } : {}) } }) });
  await many({ label: 'email drafts', count: 30, work: ({ i }) => tool({ name: 'om_email_draft_save', input: { recipient: i % 4 ? email({ i }) : null,
    subject: title({ i }), body: i === 0 ? longText.slice(0, 4000) : body({ i }) } }) });
}

const chart = ({ i }) => ({ kind: ['bar', 'line', 'area', 'pie'][i % 4], categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }],
  data: Array.from({ length: i === 0 ? 30 : 4 }, (_, n) => ({ campaign: title({ i: n, max: 120 }), ...(amount({ i: n }) === null ? {} : { spend: amount({ i: n }) }) })) });

export async function reports({ tool, many }) {
  await many({ label: 'reports', count: 30, work: ({ i }) => tool({ name: 'om_reports_save', input: { name: title({ i, max: 120 }), spec: chart({ i }) } }) });
}

const fields = [['name', 'text'], ['email', 'email'], ['phone', 'phone'], ['message', 'textarea']]
  .map(([id, type]) => ({ id, type, label: id === 'message' ? title({ i: 0 }) : 'Your ' + id, required: id !== 'phone' }));

export async function forms({ tool, many }) {
  await many({ label: 'published forms', count: 30, work: ({ i }) => tool({ name: 'om_forms_publish', input: { publication: { publicationId: 'seed-publication-' + i,
    formDefinitionId: 'seed-form-' + i, slug: 'seed-form-' + i, version: 1, fields, consent: [], publishedAt: when({ i }).getTime() } } }) });
}

export async function planner({ tool, many }) {
  await many({ label: 'calendar events', count: 32, work: ({ i }) => {
    const start = when({ i, direction: i % 2 ? 1 : -1 });
    return tool({ name: 'om_calendar_create_event', input: { title: title({ i, max: 120 }), start: start.toISOString(),
      end: new Date(start.getTime() + 3_600_000).toISOString() } });
  } });
  const made = await many({ label: 'reminders', count: 30, work: ({ i }) => tool({ name: 'om_scheduler_create', input: { name: title({ i, max: 80 }),
    schedule: { kind: 'weekly', weekday: (i % 7), time: '09:00', timezone: 'UTC' }, job: { kind: 'reminder', input: { text: body({ i }).slice(0, 200) } } } }) });
  await many({ label: 'paused and cancelled reminders', count: Math.min(made.length, 8), work: ({ i }) =>
    tool({ name: i % 2 ? 'om_scheduler_pause' : 'om_scheduler_cancel', input: { id: made[i].saved?.id ?? made[i].id } }) });
}
