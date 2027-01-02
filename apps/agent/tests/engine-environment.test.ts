import { expect, it } from 'vitest';
import { engineEnvironment } from '../src/composition/serve.js';

const person = { PATH: 'C:\\Tools', HOME: 'C:\\Users\\owner' };
const windows = { SystemRoot: 'C:\\Windows', TEMP: 'C:\\Temp', USERPROFILE: 'C:\\Users\\owner', APPDATA: 'C:\\Users\\owner\\AppData\\Roaming', PATHEXT: '.COM;.EXE', COMSPEC: 'C:\\Windows\\system32\\cmd.exe' };
const env = { ...person, ...windows, OM_AGENT_CONTROL_TOKEN: 'app-only-control-token', OPENAI_API_KEY: 'fake-openai' };
// The login shell's answer, like the agent's own projection of it, has no Windows variables.
const loginEnvironment = async () => person;

it('gives the engine the Windows variables a process needs to start, and nothing of the app', async () => {
 expect(await engineEnvironment({ env, platform: 'win32', base: person, loginEnvironment })).toEqual({ ...person, ...windows });
});

it.each(['darwin', 'linux'])('adds nothing on %s', async platform => {
 expect(await engineEnvironment({ env, platform, base: person, loginEnvironment })).toEqual(person);
});
