/** Small hand-checkable fixture: totals are easy to verify by eye. */
export const channels = [
  "date,channel,spend,revenue,clicks",
  "2026-01-05,search,100,300,10",
  "2026-01-06,search,50,100,5",
  "2026-01-06,social,200,200,20",
  "2026-01-13,social,100,500,10",
  "2026-01-13,email,0,40,",
].join("\n");

/** Hillstrom-shaped synthetic data: 3 segments x 10 customers. Mens 3/10 convert, Womens 2/10, control 1/10. */
export function hillstromShaped(): string {
  const rows = ["recency,segment,visit,conversion,spend"];
  const plan: [string, number, number][] = [["Mens E-Mail", 5, 3], ["Womens E-Mail", 4, 2], ["No E-Mail", 2, 1]];
  for (const [segment, visits, conversions] of plan) {
    for (let i = 0; i < 10; i++) {
      const converted = i < conversions;
      rows.push([i + 1, segment, i < visits ? 1 : 0, converted ? 1 : 0, converted ? 50 : 0].join(","));
    }
  }
  return rows.join("\n");
}
