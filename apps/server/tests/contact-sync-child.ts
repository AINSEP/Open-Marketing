import { openSync } from './contact-sync-host.js';

const [, , file, origin] = process.argv;
const host = await openSync({ file, origin });
try {
    await host.step();
} finally {
    host.native.close();
}
