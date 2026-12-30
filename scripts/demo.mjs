// Demonstração: banco em memória com os contratos de exemplo. npm run build && npm run demo
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const emitWarning = process.emitWarning;
process.emitWarning = (w, ...a) => (String(w).includes('SQLite') ? undefined : emitWarning.call(process, w, ...a));
const { createContracts } = await import('../server/contracts.js');
const { createContractsServer } = await import('../server/app.js');
const { seed } = await import('./exemplos.mjs');

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const i = process.argv.indexOf('--porta');
const port = Number(i >= 0 ? process.argv[i + 1] : 3032);
const files = await mkdtemp(join(tmpdir(), 'contratos-demo-'));
const contracts = createContracts(':memory:', { attachmentsDir: files });
seed(contracts);
const dist = resolve(root, 'dist');
const server = createContractsServer({ contracts, staticDir: existsSync(dist) ? dist : null, rateLimit: { limit: 2000, windowMs: 60_000 } });
server.listen(port, '127.0.0.1', () => {
  console.log(`Demonstração em http://127.0.0.1:${port} (dados de exemplo, apagados ao sair)`);
  process.send?.({ ready: true, port });
});
const stop = async () => {
  await rm(files, { recursive: true, force: true });
  server.close(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
