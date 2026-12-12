import { cliProviderEnvAllowed } from '@open-marketing/contracts';

/** Moves credential-shaped names out of the live environment into a private map at boot, so no later child process inherits them.
 * The login shell still works: it spawns a fresh shell that reads its own profile.
 * @example const source = takeProviderEnvironment({ env: process.env }); source({ names: ['SUBQ_API_KEY'] })
 */
export function takeProviderEnvironment(required: { env: NodeJS.ProcessEnv }): (input: { names: readonly string[] }) => Record<string, string | undefined> {
 const held = new Map<string, string>();
 for (const name of Object.keys(required.env).filter(key => cliProviderEnvAllowed({ name: key }))) {
  const value = required.env[name];
  if (value !== undefined) held.set(name, value);
  delete required.env[name];
 }
 return input => Object.fromEntries(input.names.filter(name => held.has(name)).map(name => [name, held.get(name)]));
}
