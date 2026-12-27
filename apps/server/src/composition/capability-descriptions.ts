import type { CapabilityId } from '@open-marketing/contracts';

/** Assistant-facing wording for plugin capability tools. It names no vendor: every plugin that offers one shares it. */
export const capabilityDescriptions: Partial<Record<CapabilityId, { description: string; arguments: string }>> = {
    'organic.publish-image.v1': { arguments: 'Exact caption, saved image ID and digest. The connection and account select the destination.',
        description: `Publish one approved still image with a caption.
Use when: The user wants to post one saved image to this connected account.
Don't use when: The user wants to publish at a future time. Schedule the post with this publisher instead.
Returns: The publication status and any verified receipt.
Side effects: Creates a public post after exact owner approval.
Fails when: The saved image changed (conflict) or the destination cannot publish (unavailable).` },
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
    'setup.check.v1': { arguments: 'Pass an empty object, or pageId if setup needs a selected page.',
        description: `Check launch readiness on a linked ad account.
Use when: The user wants to see which account setup steps need attention.
Returns: Checks with pass, blocked or unknown status and a fix for each unfinished step.
Side effects: None; read-only.
Fails when: The selected connection or account cannot be used (forbidden or unavailable).` },
    'ad.choices.list.v1': { arguments: 'Which list to read from the bound ad account: audience or campaign.',
        description: `List the audiences or campaigns of a connected ad account by name.
Use when: You need the ID of an audience or campaign the person named, or want to offer them the choices.
Returns: Items with an ID and a name, and hasMore when the account has more than are listed.
Side effects: None; read-only.
Fails when: Reading the list is refused (forbidden), or the ad platform cannot be reached (unavailable).` },
};

/** Several plugins share one wording, so each description ends by naming its own plugin and capability. */
export function providedDescription(required: { description: string; pluginId: string; capabilityId: CapabilityId }): string {
    return `${required.description}\nProvided by the ${required.pluginId} plugin as ${required.capabilityId}.`;
}
