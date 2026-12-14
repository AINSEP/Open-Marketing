import { expect, it, vi } from 'vitest';
import type { AppError, CallContext } from '@open-marketing/contracts';
import { handleAddonRequest, type InspectableAddons } from '../src/inbound/addons.js';
import type { HttpRequest } from '../src/ports.js';

const context: CallContext = { scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'fixture-correlation', traceId: 'fixture-trace' };

const addonFailureRequests: HttpRequest[] = [
    { method: 'GET', path: '/api/addons/v1/packages' },
    { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id: 'fixture' } },
    { method: 'POST', path: '/api/addons/v1/set-enabled', body: { kind: 'plugin', id: 'fixture', enabled: false } },
    { method: 'POST', path: '/api/addons/v1/uninstall', body: { kind: 'plugin', id: 'fixture' } },
];

it.each(addonFailureRequests)('keeps the typed add-on error for $path', async request => {
    const error: AppError = { code: 'unavailable', message: 'Add-on revision could not be read', retryable: true, retryAfterSeconds: 7 };
    const reject = vi.fn(async () => ({ ok: false as const, error }));
    const addons: InspectableAddons = { list: reject, packageFiles: reject, install: reject,
        setEnabled: reject, uninstall: reject, describe: reject };
    expect(await handleAddonRequest({ context, addons, request })).toMatchObject({ status: 503, body: { ok: false, error } });
    expect(reject).toHaveBeenCalledTimes(1);
});
