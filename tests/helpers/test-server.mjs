// Sobe a API real (SQLite em memória) com os contratos de exemplo para os testes de interface.
// Processo separado porque o jsdom não carrega node:sqlite.
process.emitWarning = () => {};
const { mkdtemp, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');
const { createContracts } = await import('../../server/contracts.js');
const { createContractsServer } = await import('../../server/app.js');
const { seed } = await import('../../scripts/exemplos.mjs');

const dir = await mkdtemp(join(tmpdir(), 'contratos-ui-'));
const contracts = createContracts(':memory:', { attachmentsDir: dir });
seed(contracts);
const server = createContractsServer({ contracts, apiKey: process.env.TEST_API_KEY ?? '', rateLimit: { limit: 10_000, windowMs: 60_000 } });
server.listen(0, '127.0.0.1', () => console.log(`PORT=${server.address().port}`));
process.on('SIGTERM', () => server.close(() => rm(dir, { recursive: true, force: true }).then(() => process.exit(0))));
