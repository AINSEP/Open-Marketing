import { expect, it } from 'vitest';
import { takeProviderEnvironment } from '../src/composition/provider-env.js';

it('moves only credential-shaped, allowed names out of the live env into a private source', () => {
 const env: NodeJS.ProcessEnv = { SUBQ_API_KEY: 'fake-subq-key-000', OPENAI_API_KEY: 'fake-openai', GH_TOKEN: 'fake-gh', PATH: '/bin', OM_AGENT_CONTROL_TOKEN: 'fake-control' };
 const source = takeProviderEnvironment({ env });
 expect(env).toEqual({ OPENAI_API_KEY: 'fake-openai', GH_TOKEN: 'fake-gh', PATH: '/bin', OM_AGENT_CONTROL_TOKEN: 'fake-control' });
 expect(source({ names: ['SUBQ_API_KEY', 'PATH', 'MISSING_API_KEY', 'OPENAI_API_KEY'] })).toEqual({ SUBQ_API_KEY: 'fake-subq-key-000' });
 expect(JSON.stringify(env)).not.toContain('fake-subq-key-000');
});
