import type { CapabilityId } from '@open-marketing/contracts';

/** Assistant-facing wording for plugin capability tools. It names no vendor: every plugin that offers one shares it. */
export const capabilityDescriptions: Partial<Record<CapabilityId, { description: string; arguments: string }>> = {
    'lead.forms-list.v1': { arguments: 'No values: pass an empty object. The connection and account select whose forms to list.',
        description: `List the lead forms on a connected ad platform account.
Use when: You need a form ID before reading that form's submissions.
Returns: The forms with their page and status, and whether the list is complete.
Side effects: None; read-only.
Fails when: Listing forms is refused for lack of lead access (forbidden), or the form list cannot be read (unavailable).` },
    'lead.submissions-read.v1': { arguments: 'The form ID from the lead form list and, for later pages, the cursor from the previous reply.',
        description: `Read the answers people sent to one lead form on a connected ad platform.
Use when: You need the submissions of a known lead form.
Returns: One page of submissions and a cursor when more remain.
Side effects: None; read-only.
Fails when: Reading answers is refused for lack of lead access (forbidden), or the submission page cannot be read (unavailable).` },
};
