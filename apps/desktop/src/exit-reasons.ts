/** Each way the app leaves names itself in the desktop log, so an exit with status 0 can be traced. */
type Report = (required: { message: string }) => void;

/** Claim the single-instance lock, and say so when another copy already holds it.
 * @example const owns = claimOrReport({ claim: () => true, report: log.info });
 */
export function claimOrReport({ claim, report }: { claim(): boolean; report: Report }): boolean {
  const owns = claim();
  if (!owns) report({ message: "closing: another copy of the app is already running" });
  return owns;
}

/** @example const onClosed = namedQuit({ reason: "the window was closed", quit, report: log.info }); */
export function namedQuit({ reason, quit, report }: { reason: string; quit(): void; report: Report }): () => void {
  return () => {
    report({ message: `quit asked: ${reason}` });
    quit();
  };
}
