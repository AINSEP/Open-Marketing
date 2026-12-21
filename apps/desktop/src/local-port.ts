/** Stable loopback ports the desktop server may use; each slot is its own origin, so preferences persist per slot. */
export const localPortFirst = 43120;
export const localPortCount = 10;

export const localPortCandidates = (): number[] => Array.from({ length: localPortCount }, (_, index) => localPortFirst + index);

export const localPortRangeLabel = (): string => `${localPortFirst}-${localPortFirst + localPortCount - 1}`;

/** Pick the first free port in order.
 * @returns The first port whose probe reports free, or undefined when all are taken.
 * @example await pickLocalPort({ ports: [1, 2] }, { isFree: async ({ port }) => port === 2 }) // 2
 */
export async function pickLocalPort(required: { ports: readonly number[] }, optional: { isFree: (required: { port: number }) => Promise<boolean> }): Promise<number | undefined> {
 for (const port of required.ports) {
  if (await optional.isFree({ port })) return port;
 }
 return undefined;
}
