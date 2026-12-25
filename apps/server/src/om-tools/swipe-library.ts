import { checkedDigest } from './dispatch-operation.js';
import { swipeAddInput, swipeEntryLimit, swipeRemoveInput, swipeSearchInput } from '@open-marketing/workspaces';
import type { SwipeLibrary } from '../composition/swipe-library.js';
import { serviceDefinition } from './service-definition.js';

export function swipeLibraryDefinitions({ library }: { library?: SwipeLibrary }) {
    if (!library) return [];
    return [
        { ...serviceDefinition({ name: 'om_swipe_add', policy: 'write', sideEffects: 'local-record',
            schema: swipeAddInput, capability: `Save a swipe library entry in this workspace.
Use when: The user asks to keep their own note about an example or a competitor gap.
Arguments: Supply the user’s title, source link, note and optional tags. Use only the material the user provided.
Returns: The saved entry and its ID.
Side effects: Stores the supplied fields locally without fetching the link or copying its contents.
Fails when: The entry is invalid or the library exceeds ${swipeEntryLimit} entries or 4 KiB.`, invoke: library.add }),
            search: { keywords: ['swipe library', 'inspiration', 'competitor gap'],
                queries: ['Save my note about this example in the swipe library.'] } },
        { ...serviceDefinition({ name: 'om_swipe_search', policy: 'read',
            schema: swipeSearchInput, capability: `Find the user's saved swipe library entries.
Use when: The user asks to see their saved inspiration or competitor notes.
Arguments: Supply a text query, an exact tag, both, or neither to list entries.
Returns: Matching entries with their IDs, most recently saved first.
Side effects: None. The source links are returned as text.
Fails when: The workspace library cannot be read.`, invoke: library.search }),
            search: { keywords: ['find swipe', 'list inspiration notes', 'search saved examples'],
                queries: ['Find my saved examples with this tag.'] } },
        { ...serviceDefinition({ name: 'om_swipe_remove', policy: 'destructive',
            schema: swipeRemoveInput, capability: `Remove one entry from the swipe library.
Use when: The user asks to delete a specific saved note.
Arguments: Use the entry ID returned by om_swipe_search. The owner reviews each removal.
Returns: The entry ID and a deletion receipt.
Side effects: Removes the saved entry from the current workspace.
Fails when: The entry no longer exists or the owner does not approve.`,
            async prepareReview({ context, value, signal }) {
                const result = await library.get({ context, id: value.id, signal });
                if (!result.ok) return result;
                return { ok: true, value: { entryDigest: checkedDigest({ value: result.value }), reviewTitle: 'Remove', reviewFacts: [
                    { label: 'Name', value: result.value.title },
                    { label: 'Source', value: new URL(result.value.sourceLink).hostname },
                ] } };
            },
            invoke: ({ context, value, signal, reviewedArguments }) => library.remove({ context, id: value.id, signal,
                entryDigest: reviewedArguments?.entryDigest }) }),
            search: { keywords: ['delete swipe entry', 'remove inspiration note'],
                queries: ['Remove this entry from the swipe library.'] } },
    ];
}
