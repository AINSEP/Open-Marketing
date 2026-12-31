import assert from 'node:assert/strict';
import { ownerTool } from './journeys.mjs';

/** IDs are assigned by the server, so choose the member after reading the actual page boundary. */
export async function audienceMember({ ctx }) {
  for (let index = 0; index < 101; index++) {
    await ownerTool({ ctx, step: { name: 'om_leads_add', input: {
      name: '春 ' + index, email: 'spring' + index + '@example.test', source: '展示会', consent: 'unknown',
    } } });
  }
  await ownerTool({ ctx, step: { name: 'om_leads_list', input: { query: { page: { limit: 100 } } }, save: 'first' } });
  const { cursor } = ctx.values.first;
  assert(cursor);
  await ownerTool({ ctx, step: { name: 'om_leads_list', input: { query: { page: { limit: 100, cursor } } }, save: 'last' } });
  const [lead] = ctx.values.last.items;
  const tag = '夏';
  await ownerTool({ ctx, step: { name: 'om_leads_tag_add', input: { leadIds: [lead.leadId], tag } } });
  await ownerTool({ ctx, step: { name: 'om_audience_segment_save', input: { name: '展示会', rules: { tags: [tag] } }, save: 'segment' } });
  const { segmentId } = ctx.values.segment;
  await ownerTool({ ctx, step: { name: 'om_audience_segment_members', input: { segmentId }, save: 'members' } });
  assert.deepEqual(ctx.values.members.items.map(({ leadId }) => leadId), [lead.leadId]);
  const { page } = ctx.session;
  await page.goto(new URL('#/audience', page.url()).href);
  await page.reload();
  await page.locator('[data-agent-element="audience-segment"]').selectOption(segmentId);
  await page.locator('.audience-person').getByText(lead.manual.name, { exact: true }).waitFor();
}
