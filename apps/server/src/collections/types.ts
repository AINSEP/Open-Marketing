import type { CallContext, Outcome } from '@open-marketing/contracts';

/** The dispatcher's own classification of what a collection tool can do. */
export type CollectionToolEffects = 'read' | 'write' | 'destructive';

/** Host-owned review shown on an approval card before a destructive call. */
export interface CollectionReview { readonly title: string; readonly name: string; readonly kind: string }

/** One callable Collections tool: Jini's published catalog entry plus its bound handler. */
export interface CollectionTool {
    readonly name: string;
    readonly description: string;
    readonly inputSchema: unknown;
    readonly effects: CollectionToolEffects;
    review?(required: { context: CallContext; input: unknown; signal?: AbortSignal }): Promise<Outcome<CollectionReview>>;
    invoke(required: { context: CallContext; input: unknown; operationId?: string; signal?: AbortSignal }): Promise<Outcome<unknown>>;
}

export interface CollectionSummaryField { name: string; kind: string; required?: true; queryable?: true }

/** Schema-only projection for `om_data_describe`: never entry row contents. */
export interface CollectionSummary {
    key: string;
    label: string;
    status: 'active' | 'deprecated' | 'tombstone';
    entries: number;
    fields: CollectionSummaryField[];
}

export interface CollectionSummaryReader {
    describe(): Promise<Outcome<readonly CollectionSummary[]>>;
}

export interface CollectionsHost extends CollectionSummaryReader {
    readonly workspaceId: string;
    readonly tools: readonly CollectionTool[];
}
