/**
 * A live lane was asked for by name, so a run without its key fails; it never reports success with
 * nothing run. The local CLI lane may use the CLI's own sign-in, so only CI needs SUBQ_API_KEY there.
 * @param {{ options: { live?: boolean, liveCli?: boolean }, env: Record<string, string | undefined> }} input
 * @returns {string | undefined} why the requested live run cannot run
 */
export function liveRunBlocker({ options, env }) {
  const name = options.live && !env.OM_E2E_MODEL_KEY && 'OM_E2E_MODEL_KEY'
    || options.liveCli && env.CI && !env.SUBQ_API_KEY && 'SUBQ_API_KEY';
  return name ? 'Live run requested, but ' + name + ' is missing. No scenario ran.' : undefined;
}
