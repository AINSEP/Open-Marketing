import type { SqlSession } from '@open-marketing/contracts';

/** Scoped job reads used by the plugin job projection within one transaction. */
export type PluginJobReads = {
    findInvocation(required: { tenantId: string; operationKey: string }): ReturnType<SqlSession['query']>;
    findDeployments(required: { tenantId: string; drafts: readonly { campaignId: string; draftOperationId: string }[] }): ReturnType<SqlSession['query']>;
    findStopTargets(required: { tenantId: string; campaignId: string | null }): ReturnType<SqlSession['query']>;
    readEvidence(required: { jobId: string; tenantId: string; limit: number }): ReturnType<SqlSession['query']>;
    findActiveJobs(required: { tenantId: string }): ReturnType<SqlSession['query']>;
};
