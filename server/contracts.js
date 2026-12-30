/**
 * Regras da gestão de contratos: cadastro, situação (vigente, vencendo, vencido…), aditivos,
 * reajustes, renovações, encerramento, anexos em PDF e alertas.
 * Valores em centavos; datas "AAAA-MM-DD".
 */
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openDatabase, transaction } from './db.js';
import { HttpError } from './http.js';
import { addDays, addMonths, daysBetween, isDate, todayAt } from './shared/dates.js';
import { applyPercent } from './shared/money.js';
import * as cpf from './shared/cpf.js';
import * as cnpj from './shared/cnpj.js';

const MIGRATIONS = [
  `CREATE TABLE contracts (
     id INTEGER PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     title TEXT NOT NULL,
     kind TEXT NOT NULL CHECK (kind IN ('receita','despesa')),
     party_name TEXT NOT NULL,
     party_document TEXT,
     party_email TEXT,
     responsible TEXT,
     value_cents INTEGER NOT NULL CHECK (value_cents >= 0),
     billing TEXT NOT NULL CHECK (billing IN ('mensal','trimestral','semestral','anual','unico')),
     start_date TEXT NOT NULL,
     end_date TEXT NOT NULL,
     auto_renew INTEGER NOT NULL DEFAULT 0,
     renewal_months INTEGER NOT NULL DEFAULT 12,
     notice_days INTEGER NOT NULL DEFAULT 30,
     adjustment_index TEXT NOT NULL DEFAULT 'nenhum',
     notes TEXT NOT NULL DEFAULT '',
     terminated_at TEXT,
     termination_reason TEXT,
     last_adjusted_at TEXT,
     created_at TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );
   CREATE TABLE events (
     id INTEGER PRIMARY KEY,
     contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
     date TEXT NOT NULL,
     type TEXT NOT NULL,
     description TEXT NOT NULL,
     old_value_cents INTEGER, new_value_cents INTEGER,
     old_end_date TEXT, new_end_date TEXT,
     percent REAL,
     created_at TEXT NOT NULL
   );
   CREATE INDEX events_contract ON events(contract_id, id);
   CREATE TABLE attachments (
     id TEXT PRIMARY KEY,
     contract_id INTEGER NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
     name TEXT NOT NULL,
     size INTEGER NOT NULL,
     created_at TEXT NOT NULL
   );`,
];

export const BILLING = { mensal: 1, trimestral: 3, semestral: 6, anual: 12, unico: null };
export const INDEXES = ['nenhum', 'IPCA', 'IGP-M', 'INPC', 'fixo'];
export const STATUS_LABEL = { vigente: 'Vigente', vencendo: 'Vencendo', renovar: 'Renovação a registrar', vencido: 'Vencido', encerrado: 'Encerrado', futuro: 'Ainda não começou' };
const MAX_PDF = 10 * 1024 * 1024;

const fail = (details, message = 'Confira os campos destacados.') => {
  throw new HttpError(422, 'validation_failed', message, details);
};
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Valida CPF ou CNPJ (o que tiver o tamanho certo). Vazio é permitido. */
function checkDocument(raw) {
  const s = text(raw, 30);
  if (!s) return null;
  const clean = s.toUpperCase().replace(/[^0-9A-Z]/g, '');
  if (clean.length === 11) {
    if (!cpf.isValid(clean)) return { error: 'CPF inválido (dígitos verificadores não conferem).' };
    return { value: cpf.format(clean) };
  }
  if (clean.length === 14) {
    if (!cnpj.isValid(clean)) return { error: 'CNPJ inválido (dígitos verificadores não conferem).' };
    return { value: cnpj.format(clean) };
  }
  return { error: 'Informe um CPF (11 dígitos) ou CNPJ (14 caracteres).' };
}

/** Valor mensal equivalente, para somar receitas e despesas recorrentes. */
export function monthlyEquivalent(c) {
  const months = BILLING[c.billing];
  return months ? Math.round(c.valueCents / months) : 0;
}

/** Situação do contrato numa data. */
export function statusOf(c, today) {
  if (c.terminatedAt) return 'encerrado';
  if (c.startDate > today) return 'futuro';
  if (c.endDate < today) return c.autoRenew ? 'renovar' : 'vencido';
  const left = daysBetween(today, c.endDate);
  if (left <= Math.max(c.noticeDays, 30)) return 'vencendo';
  return 'vigente';
}

/** Próximo aniversário do contrato (quando o reajuste costuma ser aplicado). */
export function nextAnniversary(c, today) {
  let n = 1;
  let d = addMonths(c.startDate, 12);
  while (d < today) d = addMonths(c.startDate, 12 * ++n);
  return d;
}

export function createContracts(file, { now = () => new Date(), utcOffsetMinutes = -180, attachmentsDir = null } = {}) {
  const db = openDatabase(file, MIGRATIONS);
  const today = () => todayAt(utcOffsetMinutes, now().getTime());
  const stamp = () => now().toISOString();

  const row2contract = (r) => {
    const c = {
      id: r.id,
      number: r.number,
      title: r.title,
      kind: r.kind,
      partyName: r.party_name,
      partyDocument: r.party_document,
      partyEmail: r.party_email,
      responsible: r.responsible,
      valueCents: r.value_cents,
      billing: r.billing,
      startDate: r.start_date,
      endDate: r.end_date,
      autoRenew: Boolean(r.auto_renew),
      renewalMonths: r.renewal_months,
      noticeDays: r.notice_days,
      adjustmentIndex: r.adjustment_index,
      notes: r.notes,
      terminatedAt: r.terminated_at,
      terminationReason: r.termination_reason,
      lastAdjustedAt: r.last_adjusted_at,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
    const t = today();
    c.status = statusOf(c, t);
    c.daysLeft = daysBetween(t, c.endDate);
    c.noticeDeadline = addDays(c.endDate, -c.noticeDays);
    c.monthlyCents = monthlyEquivalent(c);
    c.nextAdjustment = c.adjustmentIndex !== 'nenhum' && !c.terminatedAt ? nextAnniversary(c, t) : null;
    return c;
  };

  const get = (id) => {
    const r = db.prepare('SELECT * FROM contracts WHERE id = ?').get(Number(id));
    if (!r) throw new HttpError(404, 'not_found', 'Contrato não encontrado.');
    return row2contract(r);
  };

  function validate(input, current = null) {
    const d = {};
    const out = {};
    const v = { ...(current ?? {}), ...input };
    out.title = text(v.title, 160);
    if (!out.title) d.title = 'Informe o objeto do contrato.';
    out.kind = v.kind;
    if (!['receita', 'despesa'].includes(out.kind)) d.kind = 'Escolha se é contrato com cliente (receita) ou fornecedor (despesa).';
    out.partyName = text(v.partyName, 160);
    if (!out.partyName) d.partyName = 'Informe a outra parte.';
    const doc = checkDocument(v.partyDocument);
    if (doc?.error) d.partyDocument = doc.error;
    out.partyDocument = doc?.value ?? null;
    out.partyEmail = text(v.partyEmail, 160) || null;
    if (out.partyEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.partyEmail)) d.partyEmail = 'E-mail inválido.';
    out.responsible = text(v.responsible, 80) || null;
    out.valueCents = v.valueCents;
    if (!Number.isSafeInteger(out.valueCents) || out.valueCents < 0) d.valueCents = 'Informe o valor (zero ou mais).';
    out.billing = v.billing;
    if (!(out.billing in BILLING)) d.billing = 'Periodicidade inválida.';
    out.startDate = v.startDate;
    out.endDate = v.endDate;
    if (!isDate(out.startDate)) d.startDate = 'Data de início inválida.';
    if (!isDate(out.endDate)) d.endDate = 'Data de término inválida.';
    else if (isDate(out.startDate) && out.endDate <= out.startDate) d.endDate = 'O término precisa ser depois do início.';
    out.autoRenew = Boolean(v.autoRenew);
    out.renewalMonths = v.renewalMonths ?? 12;
    if (!Number.isInteger(out.renewalMonths) || out.renewalMonths < 1 || out.renewalMonths > 120) d.renewalMonths = 'Renovação de 1 a 120 meses.';
    out.noticeDays = v.noticeDays ?? 30;
    if (!Number.isInteger(out.noticeDays) || out.noticeDays < 0 || out.noticeDays > 365) d.noticeDays = 'Aviso prévio de 0 a 365 dias.';
    out.adjustmentIndex = v.adjustmentIndex ?? 'nenhum';
    if (!INDEXES.includes(out.adjustmentIndex)) d.adjustmentIndex = 'Índice de reajuste inválido.';
    out.notes = text(v.notes, 4000);
    if (Object.keys(d).length) fail(d);
    return out;
  }

  const nextNumber = (date) => {
    const year = date.slice(0, 4);
    const last = db.prepare("SELECT number FROM contracts WHERE number LIKE ? ORDER BY number DESC LIMIT 1").get(`CT-${year}-%`);
    const n = last ? Number(last.number.slice(-4)) + 1 : 1;
    return `CT-${year}-${String(n).padStart(4, '0')}`;
  };
  const addEvent = (id, e) =>
    db
      .prepare('INSERT INTO events (contract_id, date, type, description, old_value_cents, new_value_cents, old_end_date, new_end_date, percent, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(id, e.date ?? today(), e.type, e.description, e.oldValue ?? null, e.newValue ?? null, e.oldEnd ?? null, e.newEnd ?? null, e.percent ?? null, stamp());

  const api = {
    db,
    today,

    create(input) {
      const c = validate(input);
      return transaction(db, () => {
        const ts = stamp();
        const r = db
          .prepare(
            `INSERT INTO contracts (number, title, kind, party_name, party_document, party_email, responsible, value_cents, billing, start_date, end_date, auto_renew, renewal_months, notice_days, adjustment_index, notes, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          )
          .run(nextNumber(c.startDate), c.title, c.kind, c.partyName, c.partyDocument, c.partyEmail, c.responsible, c.valueCents, c.billing, c.startDate, c.endDate, c.autoRenew ? 1 : 0, c.renewalMonths, c.noticeDays, c.adjustmentIndex, c.notes, ts, ts);
        const id = Number(r.lastInsertRowid);
        addEvent(id, { date: c.startDate, type: 'criacao', description: 'Contrato cadastrado.', newValue: c.valueCents, newEnd: c.endDate });
        return get(id);
      });
    },

    /** Edição de dados cadastrais. Valor e término mudam por aditivo (fica no histórico). */
    update(id, input) {
      const cur = get(id);
      if (cur.terminatedAt) throw new HttpError(409, 'terminated', 'Contrato encerrado não pode ser editado.');
      const blocked = ['valueCents', 'endDate', 'startDate'].filter((k) => k in input && input[k] !== cur[k]);
      if (blocked.length) throw new HttpError(409, 'use_amendment', 'Valor, início e término só mudam por aditivo, para ficar no histórico.');
      const c = validate(input, cur);
      db.prepare(
        `UPDATE contracts SET title=?, kind=?, party_name=?, party_document=?, party_email=?, responsible=?, billing=?, auto_renew=?, renewal_months=?, notice_days=?, adjustment_index=?, notes=?, updated_at=? WHERE id=?`,
      ).run(c.title, c.kind, c.partyName, c.partyDocument, c.partyEmail, c.responsible, c.billing, c.autoRenew ? 1 : 0, c.renewalMonths, c.noticeDays, c.adjustmentIndex, c.notes, stamp(), cur.id);
      return get(id);
    },

    get,

    list({ status, kind, q } = {}) {
      let rows = db.prepare('SELECT * FROM contracts ORDER BY end_date, number').all().map(row2contract);
      if (kind) rows = rows.filter((c) => c.kind === kind);
      if (status) rows = rows.filter((c) => (status === 'ativos' ? !['encerrado', 'vencido'].includes(c.status) : c.status === status));
      if (q) {
        const n = (s) => (s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
        const term = n(q);
        rows = rows.filter((c) => [c.number, c.title, c.partyName, c.partyDocument, c.responsible].some((f) => n(f).includes(term)));
      }
      return rows;
    },

    detail(id) {
      const c = get(id);
      const events = db
        .prepare('SELECT * FROM events WHERE contract_id = ? ORDER BY date DESC, id DESC')
        .all(c.id)
        .map((e) => ({ id: e.id, date: e.date, type: e.type, description: e.description, oldValueCents: e.old_value_cents, newValueCents: e.new_value_cents, oldEndDate: e.old_end_date, newEndDate: e.new_end_date, percent: e.percent }));
      const attachments = db.prepare('SELECT id, name, size, created_at AS createdAt FROM attachments WHERE contract_id = ? ORDER BY created_at').all(c.id);
      return { ...c, events, attachments };
    },

    /** Aditivo: muda valor e/ou término, com descrição. */
    amend(id, { date, description, valueCents, endDate }) {
      const c = get(id);
      if (c.terminatedAt) throw new HttpError(409, 'terminated', 'Contrato encerrado não recebe aditivos.');
      const d = {};
      const when = date ?? today();
      if (!isDate(when)) d.date = 'Data inválida.';
      const desc = text(description, 500);
      if (!desc) d.description = 'Descreva o aditivo.';
      if (valueCents !== undefined && (!Number.isSafeInteger(valueCents) || valueCents < 0)) d.valueCents = 'Valor inválido.';
      if (endDate !== undefined && (!isDate(endDate) || endDate <= c.startDate)) d.endDate = 'Término inválido (precisa ser depois do início).';
      if (valueCents === undefined && endDate === undefined && !d.description) d.description = 'Um aditivo precisa mudar o valor, o término, ou ao menos ser descrito.';
      if (Object.keys(d).length) fail(d);
      return transaction(db, () => {
        db.prepare('UPDATE contracts SET value_cents = ?, end_date = ?, updated_at = ? WHERE id = ?').run(valueCents ?? c.valueCents, endDate ?? c.endDate, stamp(), c.id);
        addEvent(c.id, { date: when, type: 'aditivo', description: desc, oldValue: valueCents !== undefined ? c.valueCents : null, newValue: valueCents ?? null, oldEnd: endDate !== undefined ? c.endDate : null, newEnd: endDate ?? null });
        return api.detail(c.id);
      });
    },

    /** Reajuste pelo percentual do índice no período (informado: o sistema não inventa o índice). */
    adjust(id, { percent, date, note }) {
      const c = get(id);
      if (c.terminatedAt) throw new HttpError(409, 'terminated', 'Contrato encerrado não é reajustado.');
      if (typeof percent !== 'number' || !Number.isFinite(percent) || percent <= -50 || percent > 100) fail({ percent: 'Percentual entre -50% e 100% (ex.: 4,83).' });
      const when = date ?? today();
      if (!isDate(when)) fail({ date: 'Data inválida.' });
      const newValue = applyPercent(c.valueCents, percent);
      return transaction(db, () => {
        db.prepare('UPDATE contracts SET value_cents = ?, last_adjusted_at = ?, updated_at = ? WHERE id = ?').run(newValue, when, stamp(), c.id);
        const pct = percent.toLocaleString('pt-BR', { maximumFractionDigits: 4 });
        addEvent(c.id, { date: when, type: 'reajuste', description: `Reajuste de ${pct}%${c.adjustmentIndex !== 'nenhum' && c.adjustmentIndex !== 'fixo' ? ` (${c.adjustmentIndex})` : ''}${text(note, 200) ? ` — ${text(note, 200)}` : ''}.`, oldValue: c.valueCents, newValue, percent });
        return api.detail(c.id);
      });
    },

    /** Renova pelo prazo padrão (ou outro). */
    renew(id, { months } = {}) {
      const c = get(id);
      if (c.terminatedAt) throw new HttpError(409, 'terminated', 'Contrato encerrado não pode ser renovado.');
      const m = months ?? c.renewalMonths;
      if (!Number.isInteger(m) || m < 1 || m > 120) fail({ months: 'Renovação de 1 a 120 meses.' });
      const newEnd = addMonths(c.endDate, m);
      return transaction(db, () => {
        db.prepare('UPDATE contracts SET end_date = ?, updated_at = ? WHERE id = ?').run(newEnd, stamp(), c.id);
        addEvent(c.id, { date: c.endDate < today() ? c.endDate : today(), type: 'renovacao', description: `Renovado por ${m} ${m === 1 ? 'mês' : 'meses'}.`, oldEnd: c.endDate, newEnd });
        return api.detail(c.id);
      });
    },

    terminate(id, { date, reason }) {
      const c = get(id);
      if (c.terminatedAt) throw new HttpError(409, 'terminated', 'Contrato já está encerrado.');
      const when = date ?? today();
      const d = {};
      if (!isDate(when)) d.date = 'Data inválida.';
      else if (when < c.startDate) d.date = 'O encerramento não pode ser antes do início.';
      const why = text(reason, 500);
      if (!why) d.reason = 'Informe o motivo.';
      if (Object.keys(d).length) fail(d);
      return transaction(db, () => {
        db.prepare('UPDATE contracts SET terminated_at = ?, termination_reason = ?, updated_at = ? WHERE id = ?').run(when, why, stamp(), c.id);
        addEvent(c.id, { date: when, type: 'encerramento', description: `Encerrado: ${why}` });
        return api.detail(c.id);
      });
    },

    async remove(id) {
      const c = get(id);
      const files = db.prepare('SELECT id FROM attachments WHERE contract_id = ?').all(c.id);
      db.prepare('DELETE FROM contracts WHERE id = ?').run(c.id);
      if (attachmentsDir) await Promise.all(files.map((f) => rm(join(attachmentsDir, `${f.id}.pdf`), { force: true })));
      return { removed: c.id };
    },

    // ───── anexos (PDF)
    async attach(id, { name, data }) {
      const c = get(id);
      if (!attachmentsDir) throw new HttpError(503, 'no_storage', 'Anexos desativados neste servidor.');
      if (!data?.length) fail({ file: 'Arquivo vazio.' });
      if (data.length > MAX_PDF) throw new HttpError(413, 'payload_too_large', 'O PDF passa de 10 MB.');
      // confere a assinatura do arquivo, não só a extensão
      if (data.subarray(0, 5).toString('latin1') !== '%PDF-') fail({ file: 'Só arquivos PDF.' });
      const clean = text(name, 120).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_') || 'documento.pdf';
      const fileId = randomUUID();
      await mkdir(attachmentsDir, { recursive: true });
      await writeFile(join(attachmentsDir, `${fileId}.pdf`), data);
      db.prepare('INSERT INTO attachments (id, contract_id, name, size, created_at) VALUES (?,?,?,?,?)').run(fileId, c.id, clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`, data.length, stamp());
      return api.detail(c.id);
    },
    async attachment(id, fileId) {
      const a = db.prepare('SELECT * FROM attachments WHERE id = ? AND contract_id = ?').get(String(fileId), Number(id));
      if (!a || !attachmentsDir) throw new HttpError(404, 'not_found', 'Anexo não encontrado.');
      return { name: a.name, data: await readFile(join(attachmentsDir, `${a.id}.pdf`)) };
    },
    async detach(id, fileId) {
      const r = db.prepare('DELETE FROM attachments WHERE id = ? AND contract_id = ?').run(String(fileId), Number(id));
      if (!r.changes) throw new HttpError(404, 'not_found', 'Anexo não encontrado.');
      if (attachmentsDir) await rm(join(attachmentsDir, `${fileId}.pdf`), { force: true });
      return api.detail(id);
    },

    /** Painel: totais e alertas do que precisa de ação. */
    summary({ horizonDays = 60 } = {}) {
      const t = today();
      const all = api.list();
      const active = all.filter((c) => ['vigente', 'vencendo', 'renovar'].includes(c.status));
      const alerts = [];
      for (const c of all) {
        if (c.status === 'encerrado') continue;
        if (c.status === 'vencido') alerts.push({ level: 'alto', contractId: c.id, date: c.endDate, title: `${c.number} venceu`, text: `${c.title} — ${c.partyName}. Venceu há ${-c.daysLeft} dia(s) e não tem renovação automática: renove ou encerre.` });
        else if (c.status === 'renovar') alerts.push({ level: 'medio', contractId: c.id, date: c.endDate, title: `${c.number} renovou automaticamente`, text: `Terminou em ${c.endDate.split('-').reverse().join('/')}; registre a renovação para atualizar o prazo.` });
        else if (c.daysLeft <= horizonDays && c.status !== 'futuro') {
          const noticeLeft = daysBetween(t, c.noticeDeadline);
          if (c.autoRenew && noticeLeft >= 0) alerts.push({ level: noticeLeft <= 15 ? 'alto' : 'medio', contractId: c.id, date: c.noticeDeadline, title: `Aviso prévio de ${c.number} até ${c.noticeDeadline.split('-').reverse().join('/')}`, text: `Renova sozinho em ${c.endDate.split('-').reverse().join('/')}. Para não renovar, avise ${c.partyName} em até ${noticeLeft} dia(s).` });
          else alerts.push({ level: c.daysLeft <= 15 ? 'alto' : 'medio', contractId: c.id, date: c.endDate, title: `${c.number} vence em ${c.daysLeft} dia(s)`, text: `${c.title} — ${c.partyName}.${c.autoRenew ? ' O prazo de aviso prévio já passou: vai renovar.' : ' Sem renovação automática.'}` });
        }
        if (c.nextAdjustment && daysBetween(t, c.nextAdjustment) <= 30 && c.lastAdjustedAt !== c.nextAdjustment && !(c.lastAdjustedAt && daysBetween(c.lastAdjustedAt, c.nextAdjustment) < 60))
          alerts.push({ level: 'info', contractId: c.id, date: c.nextAdjustment, title: `Reajuste de ${c.number} (${c.adjustmentIndex})`, text: `Aniversário em ${c.nextAdjustment.split('-').reverse().join('/')}: aplique o ${c.adjustmentIndex === 'fixo' ? 'percentual combinado' : `${c.adjustmentIndex} acumulado de 12 meses`}.` });
      }
      const order = { alto: 0, medio: 1, info: 2 };
      alerts.sort((a, b) => order[a.level] - order[b.level] || a.date.localeCompare(b.date));
      return {
        today: t,
        counts: Object.fromEntries(Object.keys(STATUS_LABEL).map((s) => [s, all.filter((c) => c.status === s).length])),
        active: active.length,
        monthlyRevenueCents: active.filter((c) => c.kind === 'receita').reduce((s, c) => s + c.monthlyCents, 0),
        monthlyExpenseCents: active.filter((c) => c.kind === 'despesa').reduce((s, c) => s + c.monthlyCents, 0),
        expiringSoon: active.filter((c) => c.daysLeft >= 0 && c.daysLeft <= horizonDays).length,
        alerts,
      };
    },

    close: () => db.close(),
  };
  return api;
}
