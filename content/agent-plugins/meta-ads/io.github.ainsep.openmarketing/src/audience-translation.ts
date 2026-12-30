import { createDeadlineSignal } from "@jini-ai/platform/fetch-with-timeout";
import type { CallContext, CallOptions, Outcome } from "@open-marketing/contracts";
import { z } from "zod";
import { digest } from "./boundary.js";
import { adsGraphVersion } from "./instagram-fetch.js";
import type { MetaInstagramDispatch } from "./ports.js";

/** A guarded, account-bound reader for Meta's targeting search. */
export interface TargetingSearch { dispatch: MetaInstagramDispatch; context: CallContext; connectionId: string; accountId: string }

const audienceSubtypeSchema = z.object({ subtype: z.string().min(1).max(100) });
/** Meta lets these categories exclude a custom audience, but not a lookalike one.
 * @complexity <=10 sequential GETs, <=15 s each.
 */
export async function refuseLookalikes(required: TargetingSearch & { audienceIds: readonly string[] }, optional?: CallOptions): Promise<Outcome<void>> {
  const { context, connectionId, accountId, dispatch } = required;
  for (const id of required.audienceIds) {
    const response = await dispatch({ context, connectionId, operationId: context.correlationId,
      effect: { operationId: context.correlationId, connectionId, accountId, effects: ["read"], argumentsDigest: digest({ value: { audience: id } }), moneyExposure: null, requiredLimit: null },
      request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/${id}`, parameters: { fields: "subtype" } }, timeoutMs: 15000,
    }, optional);
    if (!response.ok) return response;
    const audience = audienceSubtypeSchema.safeParse(response.value);
    if (!audience.success) return refused({ message: `Meta did not say what kind of audience ${id} is` });
    if (audience.data.subtype === "LOOKALIKE") {
      return refused({ message: `Meta does not allow lookalike audiences in housing, job and financial ads. Remove ${id} from excludedAudienceIds.` });
    }
  }
  return { ok: true, value: undefined };
}

const interestSearchSchema = z.object({ data: z.array(z.object({ id: z.string().regex(/^[1-9][0-9]{0,31}$/), name: z.string().max(200) })).max(100) });
/** Meta's gender codes; leaving the field out reaches everyone. */
export const metaGenders = { male: 1, female: 2 } as const;

/** Resolve every name to exactly one Meta interest with that name; near matches are never substituted.
 * @complexity <=10 sequential GETs, <=30 s, <=100 rows per response.
 */
export async function resolveInterests(required: TargetingSearch & { names: readonly string[] }, optional?: CallOptions): Promise<Outcome<{ id: string; name: string }[]>> {
  const { signal, dispose } = createDeadlineSignal({ waitMs: 30000 }, { signal: optional?.signal });
  try {
    const interests: { id: string; name: string }[] = [];
    for (const name of required.names) {
      const found = await resolveInterest({ ...required, name }, { signal });
      if (!found.ok) return found;
      interests.push(found.value);
    }
    return { ok: true, value: interests.sort((a, b) => (a.id < b.id ? -1 : 1)) };
  } finally { dispose(); }
}

async function resolveInterest(required: TargetingSearch & { name: string }, optional?: CallOptions): Promise<Outcome<{ id: string; name: string }>> {
  const { context, connectionId, accountId, name } = required;
  const response = await required.dispatch({ context, connectionId, operationId: context.correlationId,
    effect: { operationId: context.correlationId, connectionId, accountId, effects: ["read"], argumentsDigest: digest({ value: { interest: name } }), moneyExposure: null, requiredLimit: null },
    request: { method: "GET", endpoint: `https://graph.facebook.com/${adsGraphVersion}/search`, parameters: { type: "adinterest", q: name, limit: "100" } }, timeoutMs: 15000,
  }, optional);
  if (!response.ok) return response;
  const result = interestSearchSchema.safeParse(response.value);
  if (!result.success) return refused({ message: "Invalid Meta targeting search response" });
  const matches = result.data.data.filter(row => row.name.trim().toLowerCase() === name.toLowerCase());
  if (matches.length === 0) return refused({ message: `Meta has no interest named "${name}"${suggestions({ rows: result.data.data, name, lead: "Closest" })}` });
  if (matches.length !== 1) return refused({ message: `Meta interest "${name}" is ambiguous: several interests have that name${suggestions({ rows: result.data.data, name, lead: "Use a more specific one, such as" })}` });
  return { ok: true, value: { id: matches[0].id, name: matches[0].name.trim() } };
}

/** Up to five other names Meta returned, for the caller to choose from; one is never picked for them. */
function suggestions({ rows, name, lead }: { rows: readonly { name: string }[]; name: string; lead: string }): string {
  const others = rows.map(row => row.name.trim()).filter(other => other.length <= 80 && other.toLowerCase() !== name.toLowerCase());
  const names = [...new Set(others)].slice(0, 5);
  return names.length === 0 ? "" : `. ${lead}: ${names.join(", ")}. Use one exactly.`;
}

function refused({ message }: { message: string }): Outcome<never> {
  return { ok: false, error: { code: "invalid_input", message, retryable: false } };
}
