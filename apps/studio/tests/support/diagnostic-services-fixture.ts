/** Runs in a real browser: the Settings panel with one service whose card uses every field kind. */
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import type { CredentialCard } from '@open-marketing/contracts';
import { DiagnosticServices } from '../../src/app/shell/DiagnosticServices.js';
import type { StudioApiPort } from '../../src/shared/api/index.js';
import { TestStudioUi, testStudio } from './studio.js';

const card: CredentialCard = { pluginId: 'collector', target: 'collector', title: 'Connect Collector', label: 'Collector', category: 'ops',
  intro: 'Sends timing data.', usedFor: [], helpUrl: 'https://example.test/setup', helpLabel: 'Get a key', baseUrl: 'https://example.test', actionSupported: true,
  saveKind: 'app-credentials', fields: [{ name: 'endpoint', label: 'Endpoint', required: true, type: 'string', hint: 'The base address of the collector.' },
    { name: 'auth', label: 'Authentication', type: 'string', default: 'bearer', options: [{ value: 'bearer', label: 'Token only' }] }],
  secretFields: [{ name: 'token', label: 'Token', required: true }] };

const host = testStudio();
const api: StudioApiPort = { ...host.props.api, addons: { ...host.props.api.addons!,
  oauthStatus: async () => ({ ok: true, value: { configured: false, connectionsCursor: null, connections: [], credentialCards: [card] } }),
  list: async () => ({ ok: true, value: { cursor: null, items: [{ id: 'collector', name: 'collector', enabled: true, kind: 'agent-plugin',
    version: '1', revision: '1', description: '', provides: ['observability'] }] } }) } };

createRoot(document.querySelector('main')!).render(createElement(TestStudioUi, null,
  createElement(DiagnosticServices, { api, runtime: host.props.runtime })));
