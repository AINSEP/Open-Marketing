import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterAll, expect, it } from 'vitest';
import { browserSettingsSuite } from '@open-marketing/browser/testing';
import type { BrowserDriverDescriptor } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { backendValues, createOwnerBrowserSettings } from '../src/composition/browser.js';

const opened: Database.Database[] = [];
afterAll(() => { for (const native of opened) native.close(); });
function ownerSettingsDb() {
    const native = new Database(':memory:');
    opened.push(native);
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    const scope = { ownerId: 'owner', workspaceId: 'workspace' };
    return bindServerDatabase({ native, observer: { observe() {} },
        context: { scope, principal: { kind: 'owner', ownerId: scope.ownerId }, correlationId: 'browser', traceId: 'browser' } }).workspace;
}

browserSettingsSuite({ name: 'om_owner_settings browser settings', create: async () => createOwnerBrowserSettings({ db: ownerSettingsDb() }) });

const descriptor: BrowserDriverDescriptor = { id: 'example_browser', label: 'Example', module: 'x/dist/index.mjs', export: 'createBrowserBackend', contract: 1, hostPorts: ['openChannel'],
    settings: { fields: [{ name: 'companionPath', label: 'Companion', kind: 'string', required: true },
        { name: 'browser', label: 'Browser', kind: 'enum', values: ['chrome', 'firefox'], default: 'chrome' }, { name: 'profile', label: 'Profile', kind: 'string' }] } };

it('checks owner backend values against the declared fields and applies defaults', () => {
    expect(backendValues({ descriptor, input: { companionPath: '/opt/c.mjs', profile: '' } })).toEqual({ ok: true, value: { companionPath: '/opt/c.mjs', browser: 'chrome' } });
    expect(backendValues({ descriptor, input: {} })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(backendValues({ descriptor, input: { companionPath: '/opt/c.mjs', browser: 'safari' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});
