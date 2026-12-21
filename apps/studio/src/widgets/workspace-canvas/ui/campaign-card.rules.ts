/** The server appends " · References: <ad platform IDs>" to a sent campaign's summary. */
const references = /(?:^|\s·\s)References:\s*(.+)$/;

/** Split the card summary from the ad platform IDs, so the card shows words and keeps the IDs one click away. */
export function campaignSummary(required: { detail: string }): { summary: string; references?: string } {
  const match = references.exec(required.detail);
  if (!match?.[1]) return { summary: required.detail };
  return { summary: required.detail.slice(0, match.index).trim(), references: match[1].trim() };
}
