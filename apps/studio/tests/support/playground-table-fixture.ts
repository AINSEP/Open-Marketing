/** Runs in a real browser: the real Playground page with Jini's data table drawn on its board, as the dock draws it. */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ShadcnDataTable } from '@jini-ai/ui/interactive-ui';
import { Playground } from '../../src/pages/playground/index.js';
import { TestStudioUi } from './studio.js';

const columns = ['Campaign', 'Status', 'Impressions', 'Clicks', 'CTR', 'Spend (USD)', 'Conversions', 'Cost per conversion']
  .map((label, index) => ({ key: 'c' + index, label }));
const rows = [['Winter furnace tune-up — search', 'Active', 316000, 9900, '3.13%', 1234.5, 42, 29.39],
  ['Holiday gift cards retargeting', 'Paused', 88210, 1204, '1.36%', 402.1, 7, 57.44], ['Brand', 'Active', 5012, 611, '12.19%', 96, 31, 3.1]]
  .map(values => Object.fromEntries(values.map((value, index) => ['c' + index, value])));
const count = Number(new URLSearchParams(location.search).get('columns') ?? columns.length);

flushSync(() => createRoot(document.querySelector('.canvas-content')!).render(createElement(TestStudioUi, null,
  createElement(Playground, { onOpenAssistant() {}, onPrompt() {} }))));
const surface = document.querySelector('.playground-render-target')!.appendChild(document.createElement('div'));
surface.className = 'playground-drawn-surface';
createRoot(surface).render(createElement(ShadcnDataTable, { columns: columns.slice(0, count), rows, totals: { c3: 11715 } }));
