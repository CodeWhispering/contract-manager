import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createContracts } from '../server/contracts.js';
import { createContractsServer } from '../server/app.js';

process.emitWarning = () => {};
const KEY = 'chave-de-teste-123456';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let dir, contracts, server, base;
const call = async (method, path, { body, key = KEY, type, raw } = {}) => {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = type ?? 'application/json';
  const res = await fetch(base + path, { method, headers, body: body === undefined ? undefined : type ? body : JSON.stringify(body) });
  if (raw) return res;
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: res.status, headers: res.headers, body: parsed };
};
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'contratos-teste-'));
  contracts = createContracts(':memory:', { now: () => new Date('2026-12-10T15:00:00Z'), attachmentsDir: dir });
  server = createContractsServer({ contracts, apiKey: KEY, rateLimit: { limit: 10_000, windowMs: 60_000 }, now: () => new Date('2026-12-10T15:00:00Z') });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(async () => {
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
});

describe('API', () => {
  let id;
  it('exige a chave em todas as rotas', async () => {
    expect((await call('GET', '/api/contratos', { key: '' })).status).toBe(401);
    expect((await call('GET', '/api/resumo', { key: 'errada-errada-errada' })).body.error.code).toBe('invalid_key');
    expect((await call('GET', '/api/config')).body.today).toBe('2026-12-10');
  });
  it('cria, lista, filtra e detalha', async () => {
    const r = await call('POST', '/api/contratos', { body: { title: 'Suporte', kind: 'receita', partyName: 'Padaria Estrela', valueCents: 50000, billing: 'mensal', startDate: '2026-01-10', endDate: '2027-01-10', adjustmentIndex: 'IPCA' } });
    expect(r.status).toBe(201);
    id = r.body.id;
    expect(r.body).toMatchObject({ number: 'CT-2026-0001', status: 'vigente', daysLeft: 31 });
    expect((await call('POST', '/api/contratos', { body: { title: '' } })).body.error.details.title).toBeTruthy();
    expect((await call('GET', '/api/contratos?situacao=vigente&tipo=receita&q=padaria')).body).toHaveLength(1);
    expect((await call('GET', '/api/contratos?tipo=despesa')).body).toHaveLength(0);
    expect((await call('GET', `/api/contratos/${id}`)).body.events[0].type).toBe('criacao');
    expect((await call('GET', '/api/contratos/999')).status).toBe(404);
  });
  it('reajuste, aditivo, renovação e edição bloqueada de valor', async () => {
    expect((await call('POST', `/api/contratos/${id}/reajustes`, { body: { percent: 4.5 } })).body.valueCents).toBe(52250);
    expect((await call('PATCH', `/api/contratos/${id}`, { body: { endDate: '2030-01-01' } })).status).toBe(409);
    expect((await call('POST', `/api/contratos/${id}/aditivos`, { body: { description: 'Mais horas', valueCents: 60000 } })).body.valueCents).toBe(60000);
    const ren = await call('POST', `/api/contratos/${id}/renovacao`, { body: { months: 6 } });
    expect(ren.body).toMatchObject({ endDate: '2027-07-10', status: 'vigente' });
  });
  it('anexos: só PDF de verdade, download e remoção', async () => {
    const bad = await call('POST', `/api/contratos/${id}/anexos?nome=foto.pdf`, { body: Buffer.from('\x89PNG....'), type: 'application/pdf' });
    expect(bad.body.error.details.file).toBe('Só arquivos PDF.');
    expect((await call('POST', `/api/contratos/${id}/anexos`, { body: PDF, type: 'image/png' })).status).toBe(415);
    const ok = await call('POST', `/api/contratos/${id}/anexos?nome=${encodeURIComponent('Contrato assinado ç.pdf')}`, { body: PDF, type: 'application/pdf' });
    expect(ok.status).toBe(201);
    const a = ok.body.attachments[0];
    expect(a).toMatchObject({ name: 'Contrato assinado ç.pdf', size: PDF.length });
    const res = await call('GET', `/api/contratos/${id}/anexos/${a.id}`, { raw: true });
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''Contrato%20assinado%20%C3%A7.pdf");
    expect(Buffer.from(await res.arrayBuffer()).equals(PDF)).toBe(true);
    expect((await call('GET', `/api/contratos/${id}/anexos/../../etc`)).status).toBe(404);
    expect(await readdir(dir)).toHaveLength(1);
    expect((await call('DELETE', `/api/contratos/${id}/anexos/${a.id}`)).body.attachments).toEqual([]);
    expect(await readdir(dir)).toHaveLength(0);
    const big = await call('POST', `/api/contratos/${id}/anexos`, { body: Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]), type: 'application/pdf' });
    expect(big.status).toBe(413);
  });
  it('CSV, calendário, encerramento e exclusão (apaga os PDFs)', async () => {
    const csv = await call('GET', '/api/contratos.csv');
    expect(csv.headers.get('content-disposition')).toContain('contratos.csv');
    expect(csv.body).toContain('CT-2026-0001;Suporte;Receita (cliente);Padaria Estrela');
    const ics = await call('GET', '/api/contratos.ics');
    expect(ics.headers.get('content-type')).toContain('text/calendar');
    await call('POST', `/api/contratos/${id}/anexos?nome=a.pdf`, { body: PDF, type: 'application/pdf' });
    expect((await call('POST', `/api/contratos/${id}/encerramento`, { body: { reason: 'Fim da parceria' } })).body.status).toBe('encerrado');
    expect((await call('POST', `/api/contratos/${id}/reajustes`, { body: { percent: 1 } })).status).toBe(409);
    expect((await call('DELETE', `/api/contratos/${id}`)).status).toBe(200);
    expect(await readdir(dir)).toHaveLength(0);
    expect((await call('GET', '/api/resumo')).body.active).toBe(0);
  });
});
