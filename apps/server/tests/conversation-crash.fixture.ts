import { once } from 'node:events';
import { conversationRuntime, restartTurnContext } from './conversation-runtime.fixture.js';

const filename = process.argv[2];
if (!filename) throw new Error('Expected fixture database');
const runtime = await conversationRuntime({ context: restartTurnContext, filename });
const message = once(process, 'message');
process.send?.('ready');
if ((await message)[0] !== 'send') throw new Error('Expected fixture send');
const result = await runtime.runs.start({ context: restartTurnContext, prompt: 'Restart question', async launch() {
 // Simulate a crash after acceptance, before the agent receives the dispatch.
 process.kill(process.pid, 'SIGKILL');
 throw new Error('Fixture process survived');
} });
throw new Error(result.ok ? 'Expected a crash during dispatch' : result.error.message);
