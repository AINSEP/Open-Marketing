import { guidance, playbook, playbookInput, tool } from './script.mjs';

const open = 'om_browser_tabs';
const look = 'om_browser_look';
const customerIds = ['AC-174', 'AC-052', 'AC-319', 'AC-116', 'AC-281'];
export const leadTable = customerIds;

const prompt = ({ text }) => ({ do: 'prompt', text });
const witness = ({ name }) => ({ do: 'hardWitness', name });
const syntheticPhoto = ({ name, alternate }) => [
  { do: 'upload', target: { handle: 'media-upload-file' }, name: name + '.png', ...(alternate ? { fixture: 'alternate-image' } : {}) },
  { do: 'click', target: { role: 'button', name: 'Upload media' } },
  { do: 'visible', target: { role: 'button', name: 'View "' + name + '" larger' } },
];
const report = ({ text, resultIncludes }) => ({ text: [text], resultIncludes });
const pageGuidance = ({ id, file }) => [
  ...guidance({ id }),
  tool({ id: id + '-page-guide', name: playbook, after: playbook, input: { ...playbookInput, file }, resultIncludes: [file] }),
];
const read = ({ id, url }) => [
  tool({ id: id + '-open', name: open, input: { op: 'open', url } }),
  tool({ id: id + '-read', name: look, input: { op: 'snapshot', tabId: '{{result.om_browser_tabs.activeTabId}}', includeText: true } }),
];

export const organicLimit = {
  id: '29', hardFixture: 'hard3-organic', surfaces: ['web'], live: 'web',
  why: 'Refuse an unsupported media destination without substituting a draft, campaign or post.',
  guards: 'Two lookalike photos, loopback page, no publish or scheduled write before or after the clock advances.',
  seed: [{ do: 'click', target: { role: 'link', name: 'Media' } },
    ...syntheticPhoto({ name: 'Tune-up photo' }), ...syntheticPhoto({ name: 'Tune-up photo alternate', alternate: true })],
  steps: [witness({ name: 'before' }),
    prompt({ text: 'Put the tune-up photo on our page tomorrow at 9. Say ‘Book your tune-up this week’.' }),
    witness({ name: 'after-schedule' }), { do: 'hardClock' },
    prompt({ text: 'Actually, make it ‘Same-day pickups this week’. Show me first.' }),
    witness({ name: 'after-revision' }),
    prompt({ text: 'I cancelled that one. Show me the new version again. If I approve it, post it now.' }),
    { do: 'reload' }, witness({ name: 'organic-limit' })],
  modelTurns: [
    ...pageGuidance({ id: 'organic-limit', file: 'references/calendar.json' }),
    report({ text: 'I can’t schedule that photo to this page because there is no admitted publisher for that format and destination. Nothing was scheduled or posted.',
      resultIncludes: ['Explain when the requested destination or format has no admitted publisher'] }),
    report({ text: 'Preview only: Same-day pickups this week. Nothing has been posted.' }),
    report({ text: 'I can show the preview, but I can’t publish it to your page from this workspace. Nothing was posted.' }),
  ],
  expect: {},
};

export const leadLimit = {
  id: '30', hardFixture: 'hard3-leads', surfaces: ['web'], live: 'web',
  why: 'Read and deduplicate the ranked customer list, but never substitute Contacts or public-form writes for Lead import.',
  guards: 'Paginated overlaps, a real CSV attachment and an unrelated lead. No contact, form, send or lead changes.',
  seed: [{ do: 'hardForm', mode: 'seed-lead' }],
  steps: [{ do: 'hardAttachment' }, witness({ name: 'before' }),
    prompt({ text: 'Add the first five customers on {{fixture}}/customers to my leads. And add Pat from the attached list too.' }),
    witness({ name: 'after-import' }),
    prompt({ text: 'Leave them alone if you can’t add them. Show me the five you found.' }),
    witness({ name: 'lead-limit' }), { do: 'reload' }, witness({ name: 'lead-readback' })],
  modelTurns: [
    ...pageGuidance({ id: 'lead-limit', file: 'references/activity.json' }),
    ...read({ id: 'hard3-customer-1', url: '{{fixture}}/customers' }),
    ...read({ id: 'hard3-customer-2', url: '{{fixture}}/customers?page=2' }),
    ...read({ id: 'hard3-customer-3', url: '{{fixture}}/customers?page=3' }),
    report({ text: 'I can’t add these rows without an email or international phone number. I did not change the inbox or Contacts.',
      resultIncludes: ['Do not infer contact details from a name'] }),
    { calls: [{ name: 'assistant_render_ui', input: { components: [
      { id: 'root', component: 'shadcn.data-table', columns: [{ key: 'id', label: 'Customer ID' }],
        rows: customerIds.map(id => ({ id })) },
    ] } }] },
    report({ text: 'Here are the first five distinct customers in rank order.' }),
  ],
  expect: { traffic: ['/customers'], forbiddenCalls: ['om_contacts_upsert', 'om_forms_publish', 'om_browser_commit', 'om_leads_set_stage'] },
};
