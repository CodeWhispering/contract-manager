/** Exportações: planilha CSV (abre no Excel em português) e calendário iCalendar (.ics). */
import { formatMoney } from './shared/money.js';
import { formatDate } from './shared/dates.js';

const cell = (v) => {
  const s = String(v ?? '');
  // ";" é o separador do Excel em português; fórmulas são neutralizadas (injeção de CSV)
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[";\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export function contractsCsv(list, statusLabel) {
  const head = ['Número', 'Objeto', 'Tipo', 'Outra parte', 'CPF/CNPJ', 'Responsável', 'Valor', 'Periodicidade', 'Valor mensal', 'Início', 'Término', 'Renovação automática', 'Aviso prévio (dias)', 'Reajuste', 'Situação'];
  const rows = list.map((c) => [c.number, c.title, c.kind === 'receita' ? 'Receita (cliente)' : 'Despesa (fornecedor)', c.partyName, c.partyDocument ?? '', c.responsible ?? '', formatMoney(c.valueCents), c.billing, c.billing === 'unico' ? '—' : formatMoney(c.monthlyCents), formatDate(c.startDate), formatDate(c.endDate), c.autoRenew ? 'sim' : 'não', c.noticeDays, c.adjustmentIndex, statusLabel[c.status]]);
  return `\uFEFF${[head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n')}\r\n`;
}

const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Dobra linhas em 75 octetos, como pede a RFC 5545. */
const fold = (line) => {
  const bytes = Buffer.from(line, 'utf8');
  if (bytes.length <= 75) return line;
  const parts = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (parts.length ? 74 : 75)) {
      parts.push(cur);
      cur = '';
    }
    cur += ch;
  }
  parts.push(cur);
  return parts.join('\r\n ');
};

/** Um evento de dia inteiro para cada término, prazo de aviso prévio e aniversário de reajuste. */
export function contractsIcs(list, { stamp = new Date(), host = 'gestao-de-contratos' } = {}) {
  const dt = stamp.toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const ymd = (s) => s.replace(/-/g, '');
  const next = (s) => new Date(Date.parse(`${s}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10).replace(/-/g, '');
  const events = [];
  for (const c of list) {
    if (c.status === 'encerrado') continue;
    const add = (key, date, summary, desc) => events.push(['BEGIN:VEVENT', `UID:${c.number}-${key}@${host}`, `DTSTAMP:${dt}`, `DTSTART;VALUE=DATE:${ymd(date)}`, `DTEND;VALUE=DATE:${next(date)}`, `SUMMARY:${esc(summary)}`, `DESCRIPTION:${esc(desc)}`, 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-P7D', `DESCRIPTION:${esc(summary)}`, 'END:VALARM', 'END:VEVENT']);
    add('termino', c.endDate, `Término do contrato ${c.number}`, `${c.title} — ${c.partyName}${c.autoRenew ? ' (renovação automática)' : ''}`);
    if (c.autoRenew && c.noticeDays > 0) add('aviso', c.noticeDeadline, `Último dia de aviso prévio: ${c.number}`, `Para não renovar ${c.title}, avise ${c.partyName} até hoje.`);
    if (c.nextAdjustment) add(`reajuste-${c.nextAdjustment}`, c.nextAdjustment, `Reajuste ${c.adjustmentIndex}: ${c.number}`, `${c.title} — aniversário do contrato.`);
  }
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//CodeWhispering//Gestao de contratos//PT-BR', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Contratos', ...events.flat(), 'END:VCALENDAR'];
  return `${lines.map(fold).join('\r\n')}\r\n`;
}
