/** What the scripted assistant answers to each seeded prompt: one entry per model step of that run. */
import { arabic, japanese, longName, longText } from './data.mjs';

const call = (toolId, input, name = 'execute_delegated_tool') => ({ calls: [{ name, input: { toolId, input } }] });
const say = (...text) => ({ text });
const weeks = [['Nov 2', 86.75, 1024], ['Nov 9', 0, 0], ['Nov 16', 105.75, 1102], ['Nov 23', 999999.99, 1234]];
const chart = (id, kind, title) => ({ id, component: 'chart.spec', spec: { kind, title, categoryKey: 'week',
  axes: { x: { label: 'Week' } }, format: { locale: 'en-US' },
  series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }],
  data: weeks.map(([week, spend, clicks]) => ({ week, spend, clicks })) } });
const drawn = (...parts) => call('assistant_render_ui', { components: [
  { id: 'root', component: 'Column', children: parts.map(part => part.id) }, ...parts] });

export const chatTurns = {
  'Show this month as charts and a table': [drawn({ id: 'title', component: 'Text', text: longName },
    chart('bars', 'bar', 'Weekly spend'), chart('lines', 'line', 'Weekly clicks'), chart('table', 'table', 'Weekly breakdown')),
  say('Here are the charts and the table. ', japanese, ' ', arabic)],
  'Write me the long version of the plan': [say('# Plan\n\n' + longText + '\n\n| Channel | Spend |\n|---|---|\n| Search | 0 |\n| Social | |\n\n' +
    '```\n' + longName + longName + '\n```\n\n- ' + arabic + '\n- ' + japanese)],
  'List my media and reminders': [call('om_media_list', {}, 'execute_readonly_delegated_tool'),
    call('om_scheduler_list', {}, 'execute_readonly_delegated_tool'), say('Those are your files and reminders.')],
  'Open a document that does not exist': [call('om_doc_read', { id: 'missing-document' }, 'execute_readonly_delegated_tool'),
    say('I could not find that document.')],
  'Break while answering': [{ error: true }],
};

const publication = (n, label) => ({ publication: { publicationId: 'chat-publication-' + n, formDefinitionId: 'chat-form-' + n,
  slug: 'chat-form-' + n, version: 1, consent: [], publishedAt: Date.UTC(2026, 10, n),
  fields: Array.from({ length: n === 3 ? 20 : 2 }, (_, i) => ({ id: 'field' + i, type: 'text', label: label + ' ' + i, required: false })) } });

/** Card prompts in run order. `after` says what happens to the card once it shows. */
export const cardRuns = [
  { prompt: 'Publish the signup form', after: 'cancel', label: 'Name' },
  { prompt: 'Publish last week\'s form', after: 'expire', label: 'Name' },
  { prompt: 'Publish the very long form', after: 'keep', label: longName },
  { prompt: 'Publish the short form', after: 'keep', label: 'Email' },
];
cardRuns.forEach(({ prompt, label }, i) => {
  chatTurns[prompt] = [call('om_forms_publish', publication(i + 1, label)), say('That is the request.')];
});

/** Conversation titles in run order: plain answers first, then the card runs. */
export const transcriptTitles = Object.keys(chatTurns);
