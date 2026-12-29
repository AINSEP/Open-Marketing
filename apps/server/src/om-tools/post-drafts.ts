import { listCopyInput, saveCopyInput, type SavedCopyPort } from '../composition/saved-copy-store.js';
import { draftKey, listDraftsInput, saveDraftInput } from '../composition/post-drafts.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition, workspaceItemReview } from './service-definition.js';

export function postDraftDefinitions({ postDrafts: drafts }: Pick<OmFeatureServices, 'postDrafts'>) {
    if (!drafts) return [];
    return [
        ...savedCopyDefinitions({ copy: drafts.copy }),
        { ...serviceDefinition({ name: 'om_posts_draft_save', capability: `Save a social post as a local draft, with no connected account needed.
Use when: You want to keep captions or a planned post for later, or no publisher is connected yet.
Don't use when: The post should be queued for review with a connected publisher — use om_posts_schedule instead.
Arguments: Give text. channel, mediaAssetIds, plannedAt with timeZone are optional. To change a draft, give its draftId and revision from om_posts_draft_list.
Returns: The saved draft with draftId and revision.
Side effects: Writes a local draft. It never posts. Editing a draft that has a scheduleId does not change the queued post: tell the user, and change that post with om_posts_reschedule or om_posts_cancel.
Fails when: The draft changed or was deleted (conflict) or the text is empty (invalid_input)`,
            policy: 'write', schema: saveDraftInput, invoke: ({ context, value, operationId }) => operationId
                ? drafts.save({ context, request: value, operationId }) : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Draft operation ID is required.' })) }),
            search: { keywords: ['post draft', 'save caption', 'draft for later'],
                queries: ['Save these captions as drafts.', 'Keep this Instagram post for later.'] } },
        { ...serviceDefinition({ name: 'om_posts_draft_list', capability: `List the workspace's saved post drafts.
Use when: You want to find a draft to read, change, schedule or delete.
Don't use when: You want posts already queued for review — use om_posts_list instead.
Arguments: The default page size is 20. Continue using the returned cursor.
Returns: Drafts in items, newest first; pass cursor back for the next page. A draft with scheduleId has been queued.
Side effects: None; read-only.
Fails when: The pagination input is invalid (invalid_input) or the drafts cannot be read (unavailable)`,
            policy: 'read', schema: listDraftsInput, invoke: ({ context, value }) => drafts.list({ context, ...value }) }),
            search: { keywords: ['post drafts', 'saved captions', 'unsent posts'],
                queries: ['Show my post drafts.', 'What captions did we save?'] } },
        { ...serviceDefinition({ name: 'om_posts_draft_delete', policy: 'destructive', schema: draftKey,
            capability: `Delete one saved post draft.
Use when: You want to remove a draft that will not be posted.
Don't use when: You want to take a queued post out of the review schedule — use om_posts_cancel instead.
Arguments: Use draftId and revision from om_posts_draft_list. Confirm the removal as the owner.
Returns: An object with draftId and deleted. Check deleted before reporting success.
Side effects: Removes the local draft. Media and queued posts are kept.
Fails when: The draft changed (conflict) or it cannot be found during review (unavailable)`,
            async prepareReview({ context, value }) {
                const found = await drafts.get({ context, draftId: value.draftId });
                if (!found.ok) return found;
                return found.value ? workspaceItemReview({ title: 'Delete this post draft?', name: found.value.text.slice(0, 80), kind: 'Post draft' })
                    : localFailure({ message: 'This draft no longer exists.' });
            },
            invoke: ({ context, value }) => drafts.remove({ context, key: value }) }),
            search: { keywords: ['delete draft', 'remove caption', 'discard draft'],
                queries: ['Delete that draft.', 'Throw away the Friday caption.'] } },
    ];
}

function savedCopyDefinitions({ copy }: { copy: SavedCopyPort }) {
    return [
        { ...serviceDefinition({ name: 'om_copy_save', capability: `Save one text for later use.
Use when: You want to keep or replace reusable text in this workspace.
Don't use when: You want to plan a post — use om_posts_draft_save instead.
Arguments: Give an ID, title and text. Channel is optional. Use the same ID to edit a saved text.
Returns: The saved text with its ID and last edit time.
Side effects: Writes one saved text in the workspace.
Fails when: The text is empty or too long, the ID belongs to a post draft, or the workspace is full`,
            policy: 'write', schema: saveCopyInput, invoke: ({ context, value }) => copy.save({ context, request: value }) }),
            search: { keywords: ['saved text', 'save copy', 'reuse wording'], queries: ['Save this text for later.', 'Update my welcome template.'] } },
        { ...serviceDefinition({ name: 'om_copy_list', capability: `List reusable texts saved in this workspace.
Use when: You want to find a saved text or its ID.
Don't use when: You want to find a post draft — use om_posts_draft_list instead.
Arguments: Search the title and text with search. Continue using the same search and the returned cursor.
Returns: A page of saved texts, newest first, and a cursor if there are more.
Side effects: None; read-only.
Fails when: The cursor is invalid or saved texts cannot be read`,
            policy: 'read', schema: listCopyInput, invoke: ({ context, value }) => copy.list({ context, ...value }) }),
            search: { keywords: ['find saved text', 'saved copy', 'saved wording'], queries: ['Find my saved welcome text.', 'Show my reusable copy.'] } },
    ];
}
