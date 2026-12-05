/** What OM adds under Jini's "Done · time · cost · total" line: only facts that line cannot say.
 * Complete reported cost is already the Done line, so it gets no second line. */
export function usageEvidenceKeys(required: { data: { costBasis?: string; complete?: boolean } | undefined }): { text: string; partial: boolean } | null {
  const { costBasis, complete } = required.data ?? {};
  if (!costBasis || costBasis === 'unavailable') return null;
  const partial = costBasis !== 'estimated' && complete === false;
  if (costBasis === 'reported' && !partial) return null;
  const text = costBasis === 'reported' ? '' : 'Estimated cost / incomplete usage; totals include reported amounts only.';
  return { text, partial };
}
