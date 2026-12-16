/** The full content event Jini's kernel outbox wrapper hands to its host. */
export interface CollectionOutboxEvent {
    id: string;
    workspaceId: string;
    name: string;
    occurredAt: string;
    payload: Record<string, unknown>;
    actorId?: string;
    actor?: { id: string; kind: string };
}

/** Durable sink for Jini content events. No OM consumer is bound yet. */
export interface CollectionOutbox {
    enqueue(event: CollectionOutboxEvent): Promise<void>;
}

export interface MemoryCollectionOutbox extends CollectionOutbox {
    events(): readonly CollectionOutboxEvent[];
}

export function createMemoryCollectionOutbox(): MemoryCollectionOutbox {
    const recorded: CollectionOutboxEvent[] = [];
    return {
        async enqueue(event) { recorded.push(structuredClone(event)); },
        events: () => recorded.map(event => structuredClone(event)),
    };
}
