import type { CallContext, CallOptions, Outcome, ServiceContext } from "@open-marketing/contracts";
import type { Identifier, IdentifierKind, RetainedDigest, Subject, SubjectPage } from "./types.js";

/** Atomic subject/identifier writes. Merges retain the earliest canonical identity and append lineage.
 * @example repo.findByDigest({ context, kind: "email", identifierDigest }) */
export interface ContactRepoPort {
  findByDigest(required: { context: CallContext; kind: IdentifierKind; identifierDigest: string }, optional?: CallOptions): Promise<Outcome<Subject | null>>;
  get(required: { context: CallContext | ServiceContext; subjectId: string }, optional?: CallOptions): Promise<Outcome<Subject | null>>;
  upsert(required: { context: CallContext; subject: Subject; identifiers: readonly Identifier[]; retire?: { kind: "email" | "phone"; digests: readonly string[] } }, optional?: CallOptions): Promise<Outcome<Subject>>;
  merge(required: { context: CallContext; sourceSubjectId: string; targetSubjectId: string; mergedAt: number }, optional?: CallOptions): Promise<Outcome<Subject>>;
  identifiersFor(required: { context: CallContext | ServiceContext; subjectId: string }, optional?: CallOptions): Promise<Outcome<readonly Identifier[]>>;
  /** Digests of every address the person has had, retired and erased ones included.
   * @example repo.retainedDigests({ context, subjectId }) */
  retainedDigests(required: { context: CallContext | ServiceContext; subjectId: string }, optional?: CallOptions): Promise<Outcome<readonly RetainedDigest[]>>;
  /** Surviving contact for each given ID, in one bounded read (at most 500 IDs). An unknown ID keeps itself.
   * @example repo.canonicalIds({ context, subjectIds: ['merged'] }) */
  canonicalIds(required: { context: CallContext | ServiceContext; subjectIds: readonly string[] }, optional?: CallOptions): Promise<Outcome<ReadonlyMap<string, string>>>;
  /** Live canonical roots (not merged, not erased) by creation order; cursor is the last creationOrder.
   * @example repo.list({ context, page: { limit: 50 } }) */
  list(required: { context: CallContext; page: { limit: number; cursor?: string } }, optional?: CallOptions): Promise<Outcome<SubjectPage>>;
  /** Purge canonical addresses/clicks/timezone; keep stable digests and block revival.
   * @example repo.purgeIdentifiers({ context, subjectId }) */
  purgeIdentifiers(required: { context: CallContext; subjectId: string }, optional?: CallOptions): Promise<Outcome<{ purged: number }>>;
}
/** Caller adapts current policy consent/suppression/erasure. Digests remain queryable after address erasure.
 * Missing authority denies. No policy implementation import is permitted here.
 * @example suppression.assess({ context, subjectId, identifierDigests, destination, purpose }) */
export interface ContactSuppressionPort {
  assess(required: { context: CallContext | ServiceContext; subjectId: string; identifierDigests: readonly string[]; destination: string; purpose: string }, optional?: CallOptions): Promise<Outcome<{ readonly allowed: boolean }>>;
}
