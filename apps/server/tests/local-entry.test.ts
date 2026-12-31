import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import { runOwnerCli } from '../src/composition/cli.js';
import { serveLocal } from '../src/composition/serve.js';
import { newerDatabaseMessage, newerDatabaseExitCode } from '../src/composition/database-startup.js';
import { createSchedulerPage, handleSchedulerPageRequest } from '../src/inbound/scheduler-page.js';

function host({ args = [], env = {} }: { args?: string[]; env?: NodeJS.ProcessEnv }) {
    const stdout = { write: vi.fn() };
    const stderr = { write: vi.fn() };
    const events = Object.assign(new EventEmitter(), { argv: ['node', 'om', ...args], env, stdout, stderr, stdin: { isTTY: false }, exitCode: 0 });
    return { events, stdout, stderr, process: events as unknown as NodeJS.Process };
}

it('prints help offline and refuses remote commands without explicit credentials', async () => {
    const help = host({ args: ['--help'] });
    await runOwnerCli(help);
    expect(help.stdout.write.mock.calls.flat().join('')).toMatch(/om /);
    expect(help.events.listenerCount('SIGTERM')).toBe(0);
    const remote = host({ args: ['status', '--json'], env: { OM_SERVER_URL: 'https://example.test' } });
    await runOwnerCli(remote);
    expect(remote.events.exitCode).toBe(1);
    expect(JSON.parse(remote.stdout.write.mock.calls[0][0])).toMatchObject({ error: { code: 'unauthenticated' } });
    expect(remote.stderr.write).not.toHaveBeenCalled();
});

const timing = { clock: { now: () => 1000 }, startedAt: 500 };
it('preserves the installed version and returns the dedicated database exit code without leaving listeners', async () => {
    const env = { OM_APP_VERSION: '1.2.3' };
    const f = host({ env });
    const boot = vi.fn<Parameters<typeof serveLocal>[0]['boot']>(async () => ({ ok: false, error: {
        code: 'unavailable', message: newerDatabaseMessage, retryable: false,
    } }));
    await serveLocal({ ...timing, ...f, env, boot });
    expect(boot.mock.calls[0][0].env).toMatchObject(env);
    expect(f.events.exitCode).toBe(newerDatabaseExitCode);
    expect(f.events.eventNames()).toEqual([]);
    expect(f.stdout.write).not.toHaveBeenCalled();
});

it('leaves no signal handlers after rejecting a development URL', async () => {
    const env = { OM_STUDIO_DEV_URL: 'https://example.test' };
    const f = host({ env });
    const boot = vi.fn();
    await serveLocal({ ...timing, ...f, env, boot });
    expect(f.events.exitCode).toBe(1);
    expect(boot).not.toHaveBeenCalled();
    expect(f.events.eventNames()).toEqual([]);
});

it('serves scheduler assets only while the corresponding page remains active', async () => {
    const plugin = {};
    const findVerdict = vi.fn<() => Promise<object | undefined>>().mockResolvedValue(plugin);
    const readAsset = vi.fn(async () => ({ body: Uint8Array.of(1), contentType: 'text/css' }));
    const page = createSchedulerPage({ reader: { findVerdict, readAsset, readFragment: async () => ({ html: 'calendar', assets: ['style.css'] }) } });
    const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, correlationId: 'read', traceId: 'trace' };
    const get = ({ path }: { path: string }) => handleSchedulerPageRequest({ context, observer: { observe() {} }, page, request: { method: 'GET', path } });
    const path = '/api/addons/v1/scheduler-assets/style.css';
    expect(JSON.stringify((await get({ path: '/api/addons/v1/scheduler-page' })).body)).toContain(path);
    expect((await get({ path })).status).toBe(200);
    findVerdict.mockResolvedValue(undefined);
    expect((await get({ path })).status).toBe(404);
    expect(readAsset).toHaveBeenCalledExactlyOnceWith({ plugin, assetPath: 'style.css' });
});
