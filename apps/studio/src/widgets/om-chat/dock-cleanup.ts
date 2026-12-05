import type { ChatCleanupClient } from '@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks';
import type { ConversationSummary } from '@open-marketing/contracts';

type Snapshot = { activeId: string | null; rows: readonly ConversationSummary[] };
type CleanupHost = {
  read(): Promise<Snapshot>;
  remove(required: { id: string }): Promise<void>;
  now(): number;
  nextId(): string;
};

const noPins: ChatCleanupClient['setPinned'] = async () => { throw { code: 'NOT_CONFIGURED' }; };

/** A preview authorizes only its visible, unchanged rows, never a new age query at delete time. */
export function createDockCleanupClient(host: CleanupHost): ChatCleanupClient {
  let pending: { token: string; expiresAt: number; rows: readonly ConversationSummary[] } | undefined;
  async function deleteSelected({ ids, confirm }: Parameters<ChatCleanupClient['deleteSelected']>[0]) {
    if (confirm !== true || ids.length > 100) throw { code: 'VALIDATION_ERROR' };
    const deleted: string[] = [];
    for (const id of new Set(ids)) {
      await host.remove({ id });
      deleted.push(id);
    }
    return { deleted, kept: [] };
  }

  return {
    setPinned: noPins,
    async preview({ before }) {
      pending = undefined;
      const { rows, activeId } = await host.read();
      const candidates = rows.filter(row => row.updatedAt < before && row.conversationId !== activeId).slice(0, 100);
      const previewToken = host.nextId();
      pending = { token: previewToken, expiresAt: host.now() + 300_000, rows: candidates };
      return { count: candidates.length, bytes: 0, kept: [], previewToken };
    },
    async apply({ previewToken }) {
      const preview = pending;
      if (!preview || preview.token !== previewToken || preview.expiresAt <= host.now()) throw { code: 'PREVIEW_EXPIRED' };
      pending = undefined;
      const { rows, activeId } = await host.read();
      const current = new Map(rows.map(row => [row.conversationId, row]));
      const unchanged = preview.rows.filter(row => {
        const live = current.get(row.conversationId);
        return row.conversationId !== activeId && live?.updatedAt === row.updatedAt && live.title === row.title;
      });
      if (unchanged.length !== preview.rows.length) throw { code: 'PREVIEW_EXPIRED' };
      return deleteSelected({ ids: unchanged.map(row => row.conversationId), confirm: true });
    },
    deleteSelected,
  };
}
