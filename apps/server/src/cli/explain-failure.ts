import { explainFailure } from '../observability/reader.js';

const [path, kind, id, ...extra] = process.argv.slice(2);
if (!path || !id || extra.length || !['--trace', '--run', '--job'].includes(kind)) {
    process.stderr.write('Usage: explain-failure STORE (--trace|--run|--job) ID\n');
    process.exitCode = 2;
} else {
    const key = kind === '--run' ? { run: id } : kind === '--job' ? { job: id } : { trace: id };
    const text = explainFailure({ path, ...key, recording: process.env.OM_TRACE !== 'off' });
    process.stdout.write(text + '\n');
    if (text === 'store unreadable') process.exitCode = 1;
}
