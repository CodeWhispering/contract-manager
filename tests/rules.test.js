import { describe, expect, it } from 'vitest';
import { createContracts, statusOf, nextAnniversary, monthlyEquivalent } from '../server/contracts.js';
import { parseMoney, formatMoney, applyPercent } from '../server/shared/money.js';
import { addMonths, parseDate, isDate, todayAt } from '../server/shared/dates.js';
import { contractsCsv, contractsIcs } from '../server/exports.js';
import { seed } from '../scripts/exemplos.mjs';

process.emitWarning = () => {};
const NOW = new Date('2026-12-10T15:00:00Z'); // 12:00 em Brasília
const open = () => createContracts(':memory:', { now: () => NOW });
const base = { title: 'Suporte mensal', kind: 'receita', partyName: 'Padaria Estrela Ltda', valueCents: 100000, billing: 'mensal', startDate: '2026-01-01', endDate: '2027-01-01' };

describe('dinheiro e datas', () => {
  it('lê valores no formato brasileiro e internacional', () => {
    expect(parseMoney('1.234,56')).toBe(123456);
    expect(parseMoney('R$ 1.234')).toBe(123400);
    expect(parseMoney('1234,5')).toBe(123450);
    expect(parseMoney('1234.56')).toBe(123456);
    expect(parseMoney('12.5')).toBe(1250);
    expect(parseMoney(19.99)).toBe(1999);
    expect(parseMoney('-10,00')).toBe(-1000);
    expect(parseMoney('abc')).toBeNull();
    expect(parseMoney('1,2,3')).toBeNull();
    expect(formatMoney(123456)).toBe('R$ 1.234,56');
    expect(applyPercent(100000, 4.83)).toBe(104830);
    expect(applyPercent(33333, 3.333)).toBe(34444);
  });
  it('soma meses respeitando o fim do mês e anos bissextos', () => {
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29');
    expect(addMonths('2026-11-15', 14)).toBe('2028-01-15');
    expect(addMonths('2026-03-31', -1)).toBe('2026-02-28');
    expect(parseDate('05/03/2026')).toBe('2026-03-05');
    expect(parseDate('31/02/2026')).toBeNull();
    expect(isDate('2026-13-01')).toBe(false);
    expect(todayAt(-180, Date.parse('2026-12-11T02:00:00Z'))).toBe('2026-12-10'); // 23h em Brasília
  });
});

describe('situação', () => {
  const c = (o) => ({ startDate: '2026-01-01', endDate: '2027-01-01', noticeDays: 30, autoRenew: false, terminatedAt: null, ...o });
  it.each([
    [c({}), '2026-06-01', 'vigente'],
    [c({}), '2026-12-05', 'vencendo'],
    [c({ noticeDays: 90 }), '2026-10-10', 'vencendo'],
    [c({}), '2027-01-02', 'vencido'],
    [c({ autoRenew: true }), '2027-01-02', 'renovar'],
    [c({ terminatedAt: '2026-05-01' }), '2026-06-01', 'encerrado'],
    [c({}), '2025-12-31', 'futuro'],
  ])('%#: %s em %s → %s', (contract, today, expected) => expect(statusOf(contract, today)).toBe(expected));
  it('aniversário e valor mensal equivalente', () => {
    expect(nextAnniversary({ startDate: '2024-03-15' }, '2026-12-10')).toBe('2027-03-15');
    expect(nextAnniversary({ startDate: '2024-12-10' }, '2026-12-10')).toBe('2026-12-10');
    expect(monthlyEquivalent({ valueCents: 120000, billing: 'anual' })).toBe(10000);
    expect(monthlyEquivalent({ valueCents: 90000, billing: 'trimestral' })).toBe(30000);
    expect(monthlyEquivalent({ valueCents: 5000, billing: 'unico' })).toBe(0);
  });
});

describe('cadastro e histórico', () => {
  it('numera por ano de início e valida cada campo', () => {
    const s = open();
    expect(s.create(base).number).toBe('CT-2026-0001');
    expect(s.create(base).number).toBe('CT-2026-0002');
    expect(s.create({ ...base, startDate: '2025-05-01' }).number).toBe('CT-2025-0001');
    let err;
    try {
      s.create({ title: '', kind: 'x', partyName: '', partyDocument: '111.111.111-11', partyEmail: 'a@', valueCents: -1, billing: 'semanal', startDate: '2026-02-30', endDate: '2026-01-01', noticeDays: 400 });
    } catch (e) {
      err = e;
    }
    expect(err.status).toBe(422);
    expect(Object.keys(err.details).sort()).toEqual(['billing', 'kind', 'noticeDays', 'partyDocument', 'partyEmail', 'partyName', 'startDate', 'title', 'valueCents']);
    expect(() => s.create({ ...base, endDate: '2026-01-01' })).toThrow(/Confira/);
  });
  it('CPF e CNPJ (inclusive alfanumérico) são validados e formatados', () => {
    const s = open();
    expect(s.create({ ...base, partyDocument: '52998224725' }).partyDocument).toBe('529.982.247-25');
    expect(s.create({ ...base, partyDocument: '11222333000181' }).partyDocument).toBe('11.222.333/0001-81');
    expect(s.create({ ...base, partyDocument: '12ABC34501DE35' }).partyDocument).toBe('12.ABC.345/01DE-35');
    expect(() => s.create({ ...base, partyDocument: '11.222.333/0001-82' })).toThrow();
  });
  it('valor e prazo só mudam por aditivo, reajuste ou renovação — tudo no histórico', () => {
    const s = open();
    const c = s.create({ ...base, adjustmentIndex: 'IPCA' });
    expect(() => s.update(c.id, { valueCents: 1 })).toThrow(/aditivo/);
    expect(s.update(c.id, { responsible: 'Ana', notes: 'ok' }).responsible).toBe('Ana');
    s.adjust(c.id, { percent: 4.83, date: '2026-12-01' });
    s.amend(c.id, { description: 'Inclui atendimento aos sábados.', valueCents: 120000 });
    const r = s.renew(c.id, {});
    expect(r).toMatchObject({ valueCents: 120000, endDate: '2028-01-01', lastAdjustedAt: '2026-12-01' });
    expect(r.events.map((e) => e.type)).toEqual(['renovacao', 'aditivo', 'reajuste', 'criacao']);
    expect(r.events[2]).toMatchObject({ oldValueCents: 100000, newValueCents: 104830, percent: 4.83, description: 'Reajuste de 4,83% (IPCA).' });
    expect(r.events[0]).toMatchObject({ oldEndDate: '2027-01-01', newEndDate: '2028-01-01' });
    expect(() => s.adjust(c.id, { percent: 'x' })).toThrow();
    expect(() => s.amend(c.id, { description: '' })).toThrow();
  });
  it('encerrado não recebe mais nada', () => {
    const s = open();
    const c = s.create(base);
    expect(() => s.terminate(c.id, { reason: '' })).toThrow();
    expect(() => s.terminate(c.id, { reason: 'x', date: '2025-01-01' })).toThrow();
    expect(s.terminate(c.id, { reason: 'Cliente fechou a loja.', date: '2026-11-30' }).status).toBe('encerrado');
    for (const fn of [() => s.adjust(c.id, { percent: 1 }), () => s.renew(c.id), () => s.amend(c.id, { description: 'x' }), () => s.update(c.id, { notes: 'x' }), () => s.terminate(c.id, { reason: 'x' })]) expect(fn).toThrow(/encerrado/);
  });
  it('busca sem acento e filtros', () => {
    const s = open();
    seed(s);
    expect(s.list({ q: 'clinica' }).map((c) => c.partyName)).toEqual(['Clínica Vida Plena']);
    expect(s.list({ q: '529.982' })).toHaveLength(1);
    expect(s.list({ kind: 'despesa' }).every((c) => c.kind === 'despesa')).toBe(true);
    expect(s.list({ status: 'ativos' }).map((c) => c.status).sort()).toEqual(['renovar', 'vencendo', 'vencendo', 'vigente', 'vigente', 'vigente']);
  });
});

describe('resumo e alertas (exemplos)', () => {
  it('receita e despesa recorrentes, e alertas em ordem de urgência', () => {
    const s = open();
    seed(s);
    const r = s.summary();
    expect(r).toMatchObject({ today: '2026-12-10', active: 6, monthlyRevenueCents: 89000 + 46575 + 120000, expiringSoon: 2 });
    expect(r.alerts.map((a) => `${a.level}:${a.title}`)).toEqual([
      'alto:CT-2025-0003 venceu',
      'alto:CT-2026-0002 vence em 12 dia(s)',
      'medio:CT-2025-0002 renovou automaticamente',
      'medio:CT-2025-0001 vence em 40 dia(s)',
      'info:Reajuste de CT-2023-0001 (IGP-M)',
    ]);
  });
  it('aviso prévio: alerta antes do prazo de desistir da renovação', () => {
    const s = open();
    s.create({ ...base, startDate: '2026-01-01', endDate: '2027-01-30', autoRenew: true, noticeDays: 30 });
    const a = s.summary().alerts[0];
    expect(a).toMatchObject({ level: 'medio', date: '2026-12-31', title: 'Aviso prévio de CT-2026-0001 até 31/12/2026' });
    expect(a.text).toMatch(/avise Padaria Estrela Ltda em até 21 dia\(s\)/);
  });
});

describe('exportações', () => {
  it('CSV para o Excel com ; e proteção contra fórmulas', () => {
    const s = open();
    s.create({ ...base, title: '=HYPERLINK("http://x")', partyName: 'Empresa; Filial "Sul"' });
    const csv = contractsCsv(s.list(), { vigente: 'Vigente', vencendo: 'Vencendo' });
    const [head, row] = csv.slice(1).split('\r\n');
    expect(csv.startsWith('﻿')).toBe(true);
    expect(head.split(';')).toHaveLength(15);
    expect(row).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(row).toContain('"Empresa; Filial ""Sul"""');
  });
  it('iCalendar com término, aviso prévio e reajuste; linhas dobradas em 75 octetos', () => {
    const s = open();
    s.create({ ...base, title: 'Contrato com um objeto de descrição bem comprida, acentuação e vírgulas', autoRenew: true, adjustmentIndex: 'IPCA' });
    const ics = contractsIcs(s.list(), { stamp: NOW });
    expect(ics).toMatch(/^BEGIN:VCALENDAR\r\n/);
    expect(ics.match(/BEGIN:VEVENT/g)).toHaveLength(3);
    expect(ics).toContain('DTSTART;VALUE=DATE:20261202'); // aviso prévio: 30 dias antes de 01/01/2027
    expect(ics).toContain('SUMMARY:Reajuste IPCA: CT-2026-0001');
    expect(ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    expect(ics).toContain('vírgulas'.slice(0, 3));
    expect(ics).toMatch(/acentuação e\s*\r?\n? ?v/);
  });
});
