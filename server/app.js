/**
 * API da gestão de contratos. Com API_KEY definida, toda rota /api exige o cabeçalho X-Api-Key
 * (contratos têm dados de terceiros).
 */
import { createHash, timingSafeEqual } from 'node:crypto';
import { HttpError, createHttpServer, createRouter, readJson, sendJson, sendText } from './http.js';
import { STATUS_LABEL, BILLING, INDEXES } from './contracts.js';
import { contractsCsv, contractsIcs } from './exports.js';

const digest = (s) => createHash('sha256').update(String(s)).digest();
const MAX_PDF = 10 * 1024 * 1024;

async function readBuffer(req, limit) {
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > limit) throw new HttpError(413, 'payload_too_large', 'O PDF passa de 10 MB.');
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'payload_too_large', 'O PDF passa de 10 MB.');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

export function createContractsServer({ contracts, apiKey = '', staticDir = null, corsOrigins = [], rateLimit = { limit: 240, windowMs: 60_000 }, now = () => new Date() }) {
  const expected = apiKey ? digest(apiKey) : null;
  const guard = (handler) => async (ctx) => {
    if (expected) {
      const given = ctx.req.headers['x-api-key'];
      if (!given) throw new HttpError(401, 'missing_key', 'Informe a chave de acesso (cabeçalho X-Api-Key).');
      if (!timingSafeEqual(digest(given), expected)) throw new HttpError(401, 'invalid_key', 'Chave de acesso inválida.');
    }
    return handler(ctx);
  };
  const router = createRouter()
    .get('/api/config', guard(({ res }) => sendJson(res, 200, { statuses: STATUS_LABEL, billing: Object.keys(BILLING), indexes: INDEXES, today: contracts.today() })))
    .get('/api/resumo', guard(({ res }) => sendJson(res, 200, contracts.summary())))
    .get('/api/contratos', guard(({ res, query }) => sendJson(res, 200, contracts.list({ status: query.get('situacao') || undefined, kind: query.get('tipo') || undefined, q: query.get('q') || undefined }))))
    .post('/api/contratos', guard(async ({ req, res }) => sendJson(res, 201, contracts.create(await readJson(req)))))
    .get('/api/contratos.csv', guard(({ res, query }) => sendText(res, 200, contractsCsv(contracts.list({ status: query.get('situacao') || undefined, kind: query.get('tipo') || undefined, q: query.get('q') || undefined }), STATUS_LABEL), 'text/csv; charset=utf-8', { 'Content-Disposition': 'attachment; filename="contratos.csv"' })))
    .get('/api/contratos.ics', guard(({ res }) => sendText(res, 200, contractsIcs(contracts.list(), { stamp: now() }), 'text/calendar; charset=utf-8', { 'Content-Disposition': 'attachment; filename="contratos.ics"' })))
    .get('/api/contratos/:id', guard(({ res, params }) => sendJson(res, 200, contracts.detail(params.id))))
    .patch('/api/contratos/:id', guard(async ({ req, res, params }) => sendJson(res, 200, contracts.update(params.id, await readJson(req)))))
    .delete('/api/contratos/:id', guard(async ({ res, params }) => sendJson(res, 200, await contracts.remove(params.id))))
    .post('/api/contratos/:id/aditivos', guard(async ({ req, res, params }) => sendJson(res, 201, contracts.amend(params.id, await readJson(req)))))
    .post('/api/contratos/:id/reajustes', guard(async ({ req, res, params }) => sendJson(res, 201, contracts.adjust(params.id, await readJson(req)))))
    .post('/api/contratos/:id/renovacao', guard(async ({ req, res, params }) => sendJson(res, 201, contracts.renew(params.id, await readJson(req)))))
    .post('/api/contratos/:id/encerramento', guard(async ({ req, res, params }) => sendJson(res, 201, contracts.terminate(params.id, await readJson(req)))))
    .post(
      '/api/contratos/:id/anexos',
      guard(async ({ req, res, params, query }) => {
        if (!/^application\/pdf\b/i.test(String(req.headers['content-type'] ?? ''))) throw new HttpError(415, 'unsupported_media_type', 'Envie o PDF com Content-Type application/pdf.');
        sendJson(res, 201, await contracts.attach(params.id, { name: query.get('nome') ?? 'documento.pdf', data: await readBuffer(req, MAX_PDF) }));
      }),
    )
    .get(
      '/api/contratos/:id/anexos/:file',
      guard(async ({ res, params }) => {
        const a = await contracts.attachment(params.id, params.file);
        sendText(res, 200, a.data, 'application/pdf', { 'Content-Disposition': `attachment; filename="${a.name.replace(/[^\w.\- ]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(a.name)}`, 'Cache-Control': 'no-store' });
      }),
    )
    .delete('/api/contratos/:id/anexos/:file', guard(async ({ res, params }) => sendJson(res, 200, await contracts.detach(params.id, params.file))));
  return createHttpServer({ router, staticDir, corsOrigins, rateLimit, now });
}
