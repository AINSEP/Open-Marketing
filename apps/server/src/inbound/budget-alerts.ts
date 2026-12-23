/** Owner-only budget-alert settings. The saved link is write-only: no response carries it. */
import { budgetAlertLinkSchema, budgetAlertSwitchSchema, callContextSchema, parseBoundary } from '@open-marketing/contracts';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { ZodType } from 'zod';
import type { bindBudgetPause } from '../composition/budget-pause.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

export type BudgetAlertSettingsPort = Pick<ReturnType<typeof bindBudgetPause>, 'get' | 'setSwitch' | 'setLink'>;

/** GET reads the switch and whether a link is saved; each POST changes one of them.
 * @example handleBudgetAlertsRequest({ request, context, settings }) */
export async function handleBudgetAlertsRequest(required: { request: HttpRequest; context: CallContext; settings?: BudgetAlertSettingsPort }): Promise<HttpResponse> {
    const { request, settings } = required;
    const context = callContextSchema.safeParse(required.context);
    if (!context.success) return refused({ code: 'invalid_input' });
    if (context.data.principal.kind !== 'owner' || context.data.principal.ownerId !== context.data.scope.ownerId) return refused({ code: 'forbidden' });
    if (!settings) return refused({ code: 'unavailable' });
    const scope = { context: context.data };
    switch (required.request.method + ' ' + required.request.path) {
        case budgetAlertRoutes.read: return respond({ outcome: await settings.get(scope) });
        case budgetAlertRoutes.write: {
            const parsed = await parsedBody({ request, schema: budgetAlertSwitchSchema });
            return respond({ outcome: parsed.ok ? await settings.setSwitch({ ...scope, ...parsed.value }) : parsed });
        }
        case budgetAlertRoutes.link: {
            const parsed = await parsedBody({ request, schema: budgetAlertLinkSchema });
            return respond({ outcome: parsed.ok ? await settings.setLink({ ...scope, ...parsed.value }) : parsed });
        }
        default: return { status: 404, body: { ok: false, error: { code: 'not_implemented', message: 'Budget alert route unavailable', retryable: false } } };
    }
}

async function parsedBody<T>({ request, schema }: { request: HttpRequest; schema: ZodType<T> }): Promise<Outcome<T>> {
    const body = await readBody({ request });
    return body.ok ? parseBoundary({ schema, input: body.value }) : body;
}

/** Body errors must not echo input, which may hold the link. */
async function readBody(required: { request: HttpRequest }): Promise<Outcome<unknown>> {
    try {
        const result = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
        if (result.ok) return result;
    } catch { /* Fall through to the redacted error. */ }
    return { ok: false, error: { code: 'invalid_input', message: 'Invalid budget alert request', retryable: false } };
}

function respond(required: { outcome: Outcome<unknown> }): HttpResponse {
    const headers = { 'cache-control': 'no-store' };
    if (required.outcome.ok) return { status: 200, body: required.outcome, headers };
    const status = { invalid_input: 400, unauthenticated: 401, forbidden: 403, expired: 409, conflict: 409,
        limit_exceeded: 413, unavailable: 503, not_implemented: 503, cancelled: 409, protocol_mismatch: 502 }[required.outcome.error.code];
    return { status, body: required.outcome, headers };
}

function refused(required: { code: 'forbidden' | 'invalid_input' | 'unavailable' }): HttpResponse {
    return respond({ outcome: { ok: false, error: { code: required.code, message: 'Budget alert settings are not available for this request', retryable: false } } });
}

export const budgetAlertRoutes = {
    read: 'GET /api/addons/v1/budget-alerts',
    write: 'POST /api/addons/v1/budget-alerts',
    link: 'POST /api/addons/v1/budget-alerts/link',
} as const;
