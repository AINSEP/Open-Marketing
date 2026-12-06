import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

export async function fixtureTls({ base }) {
  const keyPath = join(base, 'loopback.key');
  const certPath = join(base, 'loopback.pem');
  await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-subj', '/CN=127.0.0.1', '-days', '1', '-keyout', keyPath, '-out', certPath], { timeout: 10_000 });
  const [key, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
  return { key, cert };
}
