import { expect, vi } from 'vitest';

type Card = Record<'cardId' | 'operationId' | 'argumentsDigest', string>;

/** Allows cards as the owner does: in one signed-in Studio window, the only place a local server takes answers from.
 * The sign-in link works once, so make one of these for a server and keep it. */
export async function signedInStudio({ studioUrl }: { studioUrl: string }) {
    const { origin } = new URL(studioUrl);
    const signedIn = await fetch(studioUrl, { redirect: 'manual' });
    const headers = { origin, cookie: signedIn.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
    const read = async <T>({ path }: { path: string }) => (await (await fetch(origin + path, { headers })).json() as { value: T }).value;
    return {
        /** Resolves once the allowed operation has finished. */
        async allow({ cardId }: { cardId: string }): Promise<void> {
            const { operationId, argumentsDigest } = await read<Card>({ path: '/api/safety/approvals/' + cardId });
            const answered = await fetch(origin + '/api/safety/approvals/' + cardId + '/answer', { method: 'POST', headers,
                body: JSON.stringify({ cardId, operationId, argumentsDigest, choice: 'allow' }) });
            expect(answered.status).toBe(200);
            await vi.waitFor(async () => expect(await read({ path: '/api/tools/operations/' + operationId })).toMatchObject({ status: 'completed' }), { timeout: 15_000 });
        },
    };
}
