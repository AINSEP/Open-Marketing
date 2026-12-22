import { expect, it } from 'vitest';
import { bootFailureLine } from '../src/composition/boot-failure.js';

it('names why a start failed without repeating the message', () => {
    const error = Object.assign(new TypeError('Bearer secret-value is an invalid header value'), { cause: { code: 'EADDRINUSE' } });
    expect(bootFailureLine({ label: 'Sandbox agent failed', error })).toBe('Sandbox agent failed (TypeError EADDRINUSE)\n');
    expect(bootFailureLine({ label: 'Sandbox agent failed', error: 'secret-value' })).toBe('Sandbox agent failed\n');
});
