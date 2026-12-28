import { expect, it } from 'vitest';
import { claimsChart, showsOwnChart, toolDrewChart } from '../src/runtime/chart-claim.js';

it.each([
    "I've drawn a bar chart of spend by campaign.",
    'I have created a line chart showing clicks over the last 7 days.',
    'I rendered the funnel chart for you.',
    'Here is the chart.',
    "Here's a pie chart of your budget split:",
    'The chart below shows spend rising through the week.',
    'The chart has been added to the canvas.',
    'Your heatmap is now on the Playground.',
    'The graph is now visible inline.',
    'Done. I plotted the results in a combo chart above the table.',
    '**Chart drawn** — spend peaked on Friday.',
    'I’ve added the chart to the Playground canvas.',
])('reads a claim that a chart was drawn: %s', text => {
    expect(claimsChart({ text })).toBe(true);
});

it.each([
    'I can draw a chart if you like.',
    'Would you like me to create a bar chart of this?',
    'I could not draw the chart because no rows were returned.',
    'I have not drawn a chart yet.',
    "I haven't created a chart; here are the numbers instead.",
    'The chart was not rendered.',
    "I'll create a chart once the account is connected.",
    'Let me draw a chart of that.',
    'A line chart is the best way to show this trend.',
    'Your Google Ads dashboard already has a chart for this.',
    'Update the organization chart before the meeting.',
    'To see the chart, open Measure.',
    'If the chart shows a drop, pause the ad.',
    'Here are the numbers: Monday 4, Tuesday 9.',
    'Here is a charter for the campaign.',
    'You said "here is the chart" in your last message.',
    'For example:\n```\nHere is the chart\n```',
    '> Here is the chart we sent the client.',
])('leaves an ordinary mention of charts alone: %s', text => {
    expect(claimsChart({ text })).toBe(false);
});

it.each([
    '![Spend chart](/api/media/asset-1)',
    '```mermaid\nxychart-beta\n```',
    'Spend\n```\nMon ████ 4\nTue █████████ 9\n```',
])('counts a chart the reply itself shows: %s', text => {
    expect(showsOwnChart({ text })).toBe(true);
});

const rendered = { status: 'rendered', charts: [{ renderer: 'plugin.echarts' }] };
it.each([
    { label: 'a rendered chart', name: 'assistant_render_ui', input: {}, output: rendered, drew: true },
    { label: 'a render still pending', name: 'assistant_render_ui', input: {}, output: { status: 'sent', charts: [] }, drew: true },
    { label: 'a live chart read', name: 'assistant_chart_surface', input: { action: 'read' }, output: { charts: [{ renderer: 'plugin.chartjs' }] }, drew: true },
    { label: 'a table fallback', name: 'assistant_render_ui', input: {}, output: { status: 'rendered', charts: [{ renderer: 'table fallback' }] }, drew: false },
    { label: 'a text card', name: 'assistant_render_ui', input: {}, output: { status: 'rendered' }, drew: false },
    { label: 'a chart added by another tool', name: 'om_slides_edit', input: { op: 'add', element: { type: 'chart' } }, output: {}, drew: true },
    { label: 'a tool search for charts', name: 'search_tools', input: { query: 'chart' }, output: {}, drew: false },
    { label: 'chart guidance', name: 'addon_agent_plugin_om_playbook_1', input: { page: 'chart' }, output: {}, drew: false },
])('tells whether a tool drew a chart: $label', ({ name, input, output, drew }) => {
    expect(toolDrewChart({ name, input, output })).toBe(drew);
});
