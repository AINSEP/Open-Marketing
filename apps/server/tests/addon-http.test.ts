import { expect, it, vi } from 'vitest';
import type { AppError, CallContext } from '@open-marketing/contracts';
import { handleAddonRequest, type InspectableAddons } from '../src/inbound/addons.js';
import type { OmTools } from '../src/om-tool-types.js';
import type { HttpRequest } from '../src/ports.js';

const context: CallContext = { scope: { ownerId: 'fixture-owner', workspaceId: 'fixture-workspace' },
    principal: { kind: 'owner', ownerId: 'fixture-owner' }, correlationId: 'fixture-correlation', traceId: 'fixture-trace' };

const addonFailureRequests: HttpRequest[] = [
    { method: 'GET', path: '/api/addons/v1/packages' },
    { method: 'GET', path: '/api/addons/v1/package-files', query: { kind: 'plugin', id: 'fixture' } },
    { method: 'POST', path: '/api/addons/v1/set-enabled', body: { kind: 'plugin', id: 'fixture', enabled: false } },
];

it.each(addonFailureRequests)('keeps the typed add-on error for $path', async request => {
    const error: AppError = { code: 'unavailable', message: 'Add-on revision could not be read', retryable: true, retryAfterSeconds: 7 };
    const reject = vi.fn(async () => ({ ok: false as const, error }));
    const addons: InspectableAddons = { list: reject, packageFiles: reject, install: reject,
        setEnabled: reject, uninstall: reject, describe: reject };
    expect(await handleAddonRequest({ context, addons, request })).toMatchObject({ status: 503, body: { ok: false, error } });
    expect(reject).toHaveBeenCalledTimes(1);
});

const uninstall: HttpRequest = { method: 'POST', path: '/api/addons/v1/uninstall', headers: { 'idempotency-key': 'request-1' }, body: { kind: 'plugin', id: 'fixture' } };
function withoutDirectAccess(): InspectableAddons {
    const direct = async () => { throw new Error('The route must not remove an add-on itself'); };
    return { list: direct, packageFiles: direct, install: direct, setEnabled: direct, uninstall: direct, describe: direct };
}

it('uninstalls through the same reviewed tool as a request from the chat', async () => {
    const pending = { status: 'pending' as const, operationId: 'request-1', cardId: 'card' };
    const dispatch = vi.fn<OmTools['dispatch']>(async () => ({ ok: true, value: pending }));
    expect(await handleAddonRequest({ context, addons: withoutDirectAccess(), tools: { dispatch }, request: uninstall }))
        .toMatchObject({ status: 200, body: { ok: true, value: pending } });
    expect(dispatch).toHaveBeenCalledExactlyOnceWith({ context, signal: undefined,
        call: { name: 'addons_uninstall', input: { kind: 'plugin', id: 'fixture' }, operationId: 'request-1' } });
});

it('keeps the tool failure of an uninstall, and removes nothing when the tools are missing or the body is wrong', async () => {
    const error: AppError = { code: 'conflict', message: 'Add-on is in use', retryable: false };
    const dispatch = vi.fn<OmTools['dispatch']>(async () => ({ ok: false, error }));
    const addons = withoutDirectAccess();
    expect(await handleAddonRequest({ context, addons, tools: { dispatch }, request: uninstall })).toMatchObject({ status: 409, body: { ok: false, error } });
    expect(await handleAddonRequest({ context, addons, request: uninstall })).toMatchObject({ status: 503, body: { ok: false } });
    expect(await handleAddonRequest({ context, addons, tools: { dispatch }, request: { ...uninstall, body: { id: 'fixture' } } })).toMatchObject({ status: 400 });
    expect(dispatch).toHaveBeenCalledTimes(1);
});
