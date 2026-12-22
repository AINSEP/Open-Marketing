/** Campaigns, posts, emails, reports, forms, calendar and reminders. */
import { amount, body, email, longText, title, when } from './data.mjs';

const objectives = ['traffic', 'leads', 'sales'];

function campaignInput(i) {
  const start = when(i, i % 2 ? 1 : -1).getTime();
  return { ...(i % 2 ? { state: 'paused' } : {}), ...(i % 4 === 1 ? { dailySpendCap: { minorUnits: 100 + i * 997, currency: 'USD' } } : {}),
    campaign: { schemaVersion: 2, operationId: 'seed-campaign-' + i, name: title(i), objective: objectives[i % 3],
      schedule: { window: { start, end: start + 14 * 86_400_000 }, timezone: 'UTC' }, audience: { countries: ['US'] },
      ads: i % 5 ? [{ destinationUrl: 'https://example.com/offer/' + i, headline: title(i, 30), primaryText: body(i).slice(0, 90) }] : [],
      targets: [] } };
}

export async function campaigns({ tool, many }) {
  const made = await many('campaigns', 32, i => tool('om_campaign_save_local', campaignInput(i)));
  return made[1]?.campaignId ?? made[0]?.campaignId;
}

export async function messages({ tool, many }) {
  await many('post drafts', 32, i => tool('om_posts_draft_save', { text: i === 0 ? longText : body(i),
    channel: ['Instagram', 'TikTok', 'LinkedIn'][i % 3], ...(i % 2 ? { plannedAt: when(i, 1).getTime(), timeZone: 'UTC' } : {}) }));
  await many('email drafts', 30, i => tool('om_email_draft_save', { recipient: i % 4 ? email(i) : null,
    subject: title(i), body: i === 0 ? longText.slice(0, 4000) : body(i) }));
}

const chart = i => ({ kind: ['bar', 'line', 'area', 'pie'][i % 4], categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }],
  data: Array.from({ length: i === 0 ? 30 : 4 }, (_, n) => ({ campaign: title(n, 120), ...(amount(n) === null ? {} : { spend: amount(n) }) })) });

export async function reports({ tool, many }) {
  await many('reports', 30, i => tool('om_reports_save', { name: title(i, 120), spec: chart(i) }));
}

const fields = [['name', 'text'], ['email', 'email'], ['phone', 'phone'], ['message', 'textarea']]
  .map(([id, type]) => ({ id, type, label: id === 'message' ? title(0) : 'Your ' + id, required: id !== 'phone' }));

export async function forms({ tool, many }) {
  await many('published forms', 30, i => tool('om_forms_publish', { publication: { publicationId: 'seed-publication-' + i,
    formDefinitionId: 'seed-form-' + i, slug: 'seed-form-' + i, version: 1, fields, consent: [], publishedAt: when(i).getTime() } }));
}

export async function planner({ tool, many }) {
  await many('calendar events', 32, i => {
    const start = when(i, i % 2 ? 1 : -1);
    return tool('om_calendar_create_event', { title: title(i, 120), start: start.toISOString(),
      end: new Date(start.getTime() + 3_600_000).toISOString() });
  });
  const made = await many('reminders', 30, i => tool('om_scheduler_create', { name: title(i, 80),
    schedule: { kind: 'weekly', weekday: (i % 7), time: '09:00', timezone: 'UTC' }, job: { kind: 'reminder', input: { text: body(i).slice(0, 200) } } }));
  await many('paused and cancelled reminders', Math.min(made.length, 8), i =>
    tool(i % 2 ? 'om_scheduler_pause' : 'om_scheduler_cancel', { id: made[i].saved?.id ?? made[i].id }));
}
