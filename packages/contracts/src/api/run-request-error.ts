import type { z } from 'zod';

export const assistantRunFieldMessage = 'Invalid chat request field ({field}). Reload and try again.';

/** Report schema paths, never rejected values, unrecognized property names or raw union errors. */
export function assistantRunRequestError({ error }: { error: z.ZodError }): string {
 const prompt = error.issues.find(issue => issue.path[0] === 'prompt');
 if (prompt) return prompt.message;
 const path = error.issues[0]?.path.map(String).join('.') ?? '';
 const field = /^[a-z][A-Za-z0-9.]{0,79}$/.test(path) ? path : 'request';
 return assistantRunFieldMessage.replace('{field}', field);
}
