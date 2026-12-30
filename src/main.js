import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/500.css';
import '@fontsource/ibm-plex-sans/700.css';
import '@fontsource/ibm-plex-mono/400.css';
import './style.css';
import { $, $$, h, fill, toast } from './dom.js';
import { formatMoney, moneyInput, parseMoney, applyPercent } from '../server/shared/money.js';
import { formatDate } from '../server/shared/dates.js';

const KIND = { receita: 'Receita', despesa: 'Despesa' };
const BILLING = { mensal: 'Mensal', trimestral: 'Trimestral', semestral: 'Semestral', anual: 'Anual', unico: 'Pagamento único' };
const EVENT = { criacao: 'Cadastro', aditivo: 'Aditivo', reajuste: 'Reajuste', renovacao: 'Renovação', encerramento: 'Encerramento' };
const LEVEL = { alto: { label: 'Urgente', icon: '!!' }, medio: { label: 'Atenção', icon: '!' }, info: { label: 'Lembrete', icon: 'i' } };
let config = null;
let openId = null;

// ───────────────────────────────────────── API (chave só nesta aba)
let key = '';
try {
  key = sessionStorage.getItem('contratos:chave') ?? '';
} catch {
  /* sem armazenamento */
}
class ApiError extends Error {
  constructor(status, body) {
    super(body?.error?.message ?? `Erro ${status}`);
    this.status = status;
    this.details = body?.error?.details ?? null;
  }
}
async function api(path, { method = 'GET', body, raw, type } = {}) {
  const headers = {};
  if (key) headers['X-Api-Key'] = key;
  if (body !== undefined) headers['Content-Type'] = type ?? 'application/json';
  const res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : type ? body : JSON.stringify(body) });
  if (res.status === 401) {
    $('#keybar').hidden = false;
    $('#key-msg').textContent = key ? 'Chave recusada.' : 'Este painel exige chave de acesso.';
    $('#key').focus();
  }
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => null));
  return raw ? res : res.json();
}
async function download(path, fallbackName) {
  try {
    const res = await api(path, { raw: true });
    const name = /filename\*=UTF-8''([^;]+)/.exec(res.headers.get('content-disposition') ?? '')?.[1];
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: name ? decodeURIComponent(name) : fallbackName });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch (err) {
    toast(err.message);
  }
}

// ───────────────────────────────────────── painel
const badge = (status) => h('span', { class: `badge badge--${status}` }, config.statuses[status]);
const daysText = (c) => (c.status === 'encerrado' ? `encerrado em ${formatDate(c.terminatedAt)}` : c.daysLeft < 0 ? `venceu há ${-c.daysLeft} d` : c.daysLeft === 0 ? 'vence hoje' : `em ${c.daysLeft} d`);

async function loadSummary() {
  const s = await api('/resumo');
  const tile = (label, value, sub, cls = '') => h('div', { class: `tile ${cls}` }, h('span', { class: 'tile__label' }, label), h('strong', {}, value), sub ? h('span', { class: 'tile__sub' }, sub) : null);
  fill(
    $('#tiles'),
    tile('Contratos ativos', String(s.active), `${s.counts.vigente} vigentes · ${s.counts.vencendo} vencendo`),
    tile('Receita mensal recorrente', formatMoney(s.monthlyRevenueCents), 'contratos com clientes', 'tile--in'),
    tile('Despesa mensal recorrente', formatMoney(s.monthlyExpenseCents), 'contratos com fornecedores', 'tile--out'),
    tile('Vencem em 60 dias', String(s.expiringSoon), s.counts.vencido ? `${s.counts.vencido} já vencido(s)` : 'nenhum vencido', s.counts.vencido ? 'tile--warn' : ''),
  );
  fill(
    $('#alerts'),
    s.alerts.length
      ? s.alerts.map((a) => h('li', {}, h('button', { type: 'button', class: `alert alert--${a.level}`, onclick: () => openContract(a.contractId) }, h('span', { class: 'alert__lvl' }, h('i', { 'aria-hidden': 'true' }, LEVEL[a.level].icon), LEVEL[a.level].label), h('span', {}, h('b', {}, a.title), h('span', { class: 'alert__text' }, a.text)))))
      : h('li', { class: 'muted' }, 'Nada pendente. Todos os contratos estão em dia.'),
  );
}

function filters() {
  const p = new URLSearchParams();
  if ($('#q').value.trim()) p.set('q', $('#q').value.trim());
  if ($('#f-status').value) p.set('situacao', $('#f-status').value);
  if ($('#f-kind').value) p.set('tipo', $('#f-kind').value);
  return p.toString();
}
async function loadList() {
  const list = await api(`/contratos?${filters()}`);
  fill(
    $('#table'),
    h('thead', {}, h('tr', {}, h('th', {}, 'Contrato'), h('th', {}, 'Outra parte'), h('th', { class: 'num' }, 'Valor'), h('th', {}, 'Término'), h('th', {}, 'Situação'))),
    h(
      'tbody',
      {},
      list.length
        ? list.map((c) =>
            h(
              'tr',
              { class: 'row', tabindex: '0', dataset: { id: String(c.id) }, onclick: () => openContract(c.id), onkeydown: (e) => e.key === 'Enter' && openContract(c.id) },
              h('td', {}, h('span', { class: 'mono num-id' }, c.number), h('span', { class: 'row__title' }, c.title)),
              h('td', {}, c.partyName, h('span', { class: `kind kind--${c.kind}` }, KIND[c.kind])),
              h('td', { class: 'num' }, formatMoney(c.valueCents), h('span', { class: 'row__sub' }, BILLING[c.billing].toLowerCase())),
              h('td', {}, formatDate(c.endDate), h('span', { class: 'row__sub' }, daysText(c), c.autoRenew && c.status !== 'encerrado' ? ' · renova sozinho' : '')),
              h('td', {}, badge(c.status)),
            ),
          )
        : h('tr', {}, h('td', { colspan: '5', class: 'empty' }, 'Nenhum contrato com esses filtros.')),
    ),
  );
}
const refresh = () => Promise.all([loadSummary(), loadList()]);

// ───────────────────────────────────────── gaveta
function openDrawer(title) {
  $('#d-title').textContent = title;
  $('#drawer').hidden = false;
  $('#scrim').hidden = false;
}
function closeDrawer() {
  $('#drawer').hidden = true;
  $('#scrim').hidden = true;
  openId = null;
}
$('#d-close').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', closeDrawer);
document.addEventListener('keydown', (e) => e.key === 'Escape' && !$('#drawer').hidden && closeDrawer());

/** Mostra erros de validação embaixo de cada campo. */
function showErrors(form, err) {
  $$('.field__err', form).forEach((n) => n.remove());
  $$('[aria-invalid]', form).forEach((n) => n.removeAttribute('aria-invalid'));
  if (!err.details) return toast(err.message);
  for (const [name, msg] of Object.entries(err.details)) {
    const input = form.elements[name];
    if (!input) {
      toast(msg);
      continue;
    }
    input.setAttribute('aria-invalid', 'true');
    input.closest('label').append(h('span', { class: 'field__err' }, msg));
  }
  form.querySelector('[aria-invalid]')?.focus();
}
const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint ? h('small', {}, hint) : null);

function contractForm(c = null) {
  const editing = Boolean(c);
  openDrawer(editing ? `Editar ${c.number}` : 'Novo contrato');
  const v = c ?? { kind: 'receita', billing: 'mensal', autoRenew: false, renewalMonths: 12, noticeDays: 30, adjustmentIndex: 'IPCA' };
  const sel = (name, opts, value) => h('select', { name }, Object.entries(opts).map(([k, l]) => h('option', { value: k, selected: k === value }, l)));
  const form = h(
    'form',
    { class: 'form', novalidate: true },
    field('Objeto do contrato', h('input', { name: 'title', value: v.title ?? '', required: true, maxlength: '160' })),
    h('div', { class: 'grid2' }, field('Tipo', sel('kind', { receita: 'Receita — contrato com cliente', despesa: 'Despesa — contrato com fornecedor' }, v.kind)), field('Responsável', h('input', { name: 'responsible', value: v.responsible ?? '' }))),
    h('div', { class: 'grid2' }, field('Outra parte', h('input', { name: 'partyName', value: v.partyName ?? '', required: true })), field('CPF ou CNPJ', h('input', { name: 'partyDocument', value: v.partyDocument ?? '', inputmode: 'text' }), 'opcional; CNPJ alfanumérico aceito')),
    field('E-mail da outra parte', h('input', { name: 'partyEmail', type: 'email', value: v.partyEmail ?? '' })),
    h('div', { class: 'grid2' }, field('Valor (R$)', h('input', { name: 'valueCents', value: editing ? moneyInput(v.valueCents) : '', inputmode: 'decimal', disabled: editing, placeholder: '0,00' }), editing ? 'muda por aditivo ou reajuste' : null), field('Periodicidade', sel('billing', BILLING, v.billing))),
    h('div', { class: 'grid2' }, field('Início', h('input', { name: 'startDate', type: 'date', value: v.startDate ?? '', disabled: editing })), field('Término', h('input', { name: 'endDate', type: 'date', value: v.endDate ?? '', disabled: editing }), editing ? 'muda por aditivo ou renovação' : null)),
    h('div', { class: 'grid3' }, h('label', { class: 'check' }, h('input', { name: 'autoRenew', type: 'checkbox', checked: v.autoRenew }), 'Renova automaticamente'), field('Renovação (meses)', h('input', { name: 'renewalMonths', type: 'number', min: '1', max: '120', value: String(v.renewalMonths) })), field('Aviso prévio (dias)', h('input', { name: 'noticeDays', type: 'number', min: '0', max: '365', value: String(v.noticeDays) }))),
    field('Índice de reajuste', sel('adjustmentIndex', Object.fromEntries(config.indexes.map((i) => [i, i === 'nenhum' ? 'Sem reajuste' : i === 'fixo' ? 'Percentual fixo combinado' : i])), v.adjustmentIndex)),
    field('Observações', h('textarea', { name: 'notes', rows: '3' }, v.notes ?? '')),
    h('div', { class: 'form__actions' }, h('button', { class: 'btn' }, editing ? 'Salvar' : 'Cadastrar contrato'), h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => (editing ? openContract(c.id) : closeDrawer()) }, 'Cancelar')),
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = form.elements;
    const body = { title: f.title.value, kind: f.kind.value, responsible: f.responsible.value, partyName: f.partyName.value, partyDocument: f.partyDocument.value, partyEmail: f.partyEmail.value, billing: f.billing.value, autoRenew: f.autoRenew.checked, renewalMonths: Number(f.renewalMonths.value), noticeDays: Number(f.noticeDays.value), adjustmentIndex: f.adjustmentIndex.value, notes: f.notes.value };
    if (!editing) {
      const cents = parseMoney(f.valueCents.value);
      if (cents === null) return showErrors(form, { details: { valueCents: 'Valor inválido (ex.: 1.234,56).' } });
      Object.assign(body, { valueCents: cents, startDate: f.startDate.value, endDate: f.endDate.value });
    }
    try {
      const saved = editing ? await api(`/contratos/${c.id}`, { method: 'PATCH', body }) : await api('/contratos', { method: 'POST', body });
      toast(editing ? 'Contrato atualizado.' : `Contrato ${saved.number} cadastrado.`);
      await refresh();
      openContract(saved.id);
    } catch (err) {
      showErrors(form, err);
    }
  });
  fill($('#d-body'), form);
  form.elements.title.focus();
}

async function openContract(id) {
  let c;
  try {
    c = await api(`/contratos/${id}`);
  } catch (err) {
    return toast(err.message);
  }
  openId = c.id;
  openDrawer(c.number);
  const closed = c.status === 'encerrado';
  const info = (k, v) => (v ? [h('dt', {}, k), h('dd', {}, v)] : null);
  fill(
    $('#d-body'),
    h('div', { class: 'd-top' }, h('h3', {}, c.title), badge(c.status)),
    h(
      'dl',
      { class: 'info' },
      info('Tipo', `${KIND[c.kind]} · ${c.kind === 'receita' ? 'cliente' : 'fornecedor'}`),
      info('Outra parte', [c.partyName, c.partyDocument ? h('span', { class: 'mono muted' }, ` · ${c.partyDocument}`) : null]),
      info('E-mail', c.partyEmail),
      info('Responsável', c.responsible),
      info('Valor', `${formatMoney(c.valueCents)} · ${BILLING[c.billing].toLowerCase()}${c.billing !== 'mensal' && c.billing !== 'unico' ? ` (${formatMoney(c.monthlyCents)}/mês)` : ''}`),
      info('Vigência', `${formatDate(c.startDate)} a ${formatDate(c.endDate)}${closed ? '' : ` (${daysText(c)})`}`),
      info('Renovação', c.autoRenew ? `automática, por ${c.renewalMonths} meses · aviso prévio de ${c.noticeDays} dias (até ${formatDate(c.noticeDeadline)})` : `não renova sozinho · aviso prévio de ${c.noticeDays} dias`),
      info('Reajuste', c.adjustmentIndex === 'nenhum' ? 'sem reajuste' : `${c.adjustmentIndex}${c.nextAdjustment ? ` · próximo aniversário em ${formatDate(c.nextAdjustment)}` : ''}`),
      info('Encerramento', closed ? `${formatDate(c.terminatedAt)} — ${c.terminationReason}` : null),
      info('Observações', c.notes),
    ),
    closed
      ? null
      : h(
          'div',
          { class: 'd-actions' },
          h('button', { type: 'button', class: 'btn btn--sm', onclick: () => actionForm(c, 'reajuste') }, 'Reajustar'),
          h('button', { type: 'button', class: 'btn btn--sm', onclick: () => actionForm(c, 'renovacao') }, 'Renovar'),
          h('button', { type: 'button', class: 'btn btn--sm', onclick: () => actionForm(c, 'aditivo') }, 'Aditivo'),
          h('button', { type: 'button', class: 'btn btn--sm btn--ghost', onclick: () => contractForm(c) }, 'Editar'),
          h('button', { type: 'button', class: 'btn btn--sm btn--danger', onclick: () => actionForm(c, 'encerramento') }, 'Encerrar'),
        ),
    h('div', { id: 'action' }),
    h('section', { class: 'd-sec' }, h('h4', {}, 'Documentos (PDF)'), attachmentsBlock(c)),
    h(
      'section',
      { class: 'd-sec' },
      h('h4', {}, 'Histórico'),
      h(
        'ol',
        { class: 'timeline' },
        c.events.map((e) =>
          h(
            'li',
            { class: `ev ev--${e.type}` },
            h('span', { class: 'ev__date' }, formatDate(e.date)),
            h('span', {}, h('b', {}, EVENT[e.type] ?? e.type), ' — ', e.description, e.newValueCents !== null && e.oldValueCents !== null ? h('span', { class: 'ev__delta' }, ` ${formatMoney(e.oldValueCents)} → ${formatMoney(e.newValueCents)}`) : null, e.newEndDate && e.oldEndDate ? h('span', { class: 'ev__delta' }, ` término ${formatDate(e.oldEndDate)} → ${formatDate(e.newEndDate)}`) : null),
          ),
        ),
      ),
    ),
    h('div', { class: 'd-danger' }, h('button', { type: 'button', class: 'linkbtn', onclick: (e) => removeContract(c, e.currentTarget) }, 'Excluir contrato')),
  );
}

function attachmentsBlock(c) {
  const input = h('input', { type: 'file', accept: 'application/pdf,.pdf', id: 'pdf', class: 'sr-only' });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return toast('O PDF passa de 10 MB.');
    try {
      await api(`/contratos/${c.id}/anexos?nome=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, type: 'application/pdf' });
      toast('PDF anexado.');
      openContract(c.id);
    } catch (err) {
      toast(err.message);
    }
  });
  const kb = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
  return [
    h(
      'ul',
      { class: 'files' },
      c.attachments.length
        ? c.attachments.map((a) => h('li', {}, h('button', { type: 'button', class: 'linkbtn', onclick: () => download(`/contratos/${c.id}/anexos/${a.id}`, a.name) }, a.name), h('span', { class: 'muted' }, kb(a.size)), h('button', { type: 'button', class: 'icon', 'aria-label': `Remover ${a.name}`, onclick: async () => {
              await api(`/contratos/${c.id}/anexos/${a.id}`, { method: 'DELETE' }).catch((err) => toast(err.message));
              openContract(c.id);
            } }, '×')))
        : h('li', { class: 'muted' }, 'Nenhum documento anexado.'),
    ),
    h('label', { class: 'btn btn--ghost btn--sm upload', for: 'pdf' }, input, 'Anexar PDF'),
  ];
}

function actionForm(c, type) {
  const box = $('#action');
  const today = config.today;
  const cfg = {
    reajuste: { title: `Reajuste ${c.adjustmentIndex !== 'nenhum' && c.adjustmentIndex !== 'fixo' ? `pelo ${c.adjustmentIndex}` : ''}`, fields: [field('Percentual (%)', h('input', { name: 'percent', inputmode: 'decimal', placeholder: '4,83', required: true }), c.adjustmentIndex === 'IPCA' || c.adjustmentIndex === 'IGP-M' || c.adjustmentIndex === 'INPC' ? `acumulado de 12 meses do ${c.adjustmentIndex} (divulgado pelo ${c.adjustmentIndex === 'IGP-M' ? 'FGV' : 'IBGE'})` : null), field('Data', h('input', { name: 'date', type: 'date', value: today })), field('Observação', h('input', { name: 'note' }))], path: 'reajustes', button: 'Aplicar reajuste' },
    renovacao: { title: 'Renovação', fields: [field('Por quantos meses', h('input', { name: 'months', type: 'number', min: '1', max: '120', value: String(c.renewalMonths) }))], path: 'renovacao', button: 'Renovar' },
    aditivo: { title: 'Aditivo', fields: [field('Descrição', h('input', { name: 'description', required: true })), h('div', { class: 'grid2' }, field('Novo valor (R$)', h('input', { name: 'valueCents', inputmode: 'decimal', placeholder: moneyInput(c.valueCents) }), 'em branco = mantém'), field('Novo término', h('input', { name: 'endDate', type: 'date' }), 'em branco = mantém')), field('Data do aditivo', h('input', { name: 'date', type: 'date', value: today }))], path: 'aditivos', button: 'Registrar aditivo' },
    encerramento: { title: 'Encerrar contrato', fields: [field('Motivo', h('input', { name: 'reason', required: true })), field('Data', h('input', { name: 'date', type: 'date', value: today }))], path: 'encerramento', button: 'Encerrar' },
  }[type];
  const preview = h('p', { class: 'preview', 'aria-live': 'polite' });
  const form = h('form', { class: 'form action', novalidate: true }, h('h4', {}, cfg.title), ...cfg.fields, preview, h('div', { class: 'form__actions' }, h('button', { class: `btn${type === 'encerramento' ? ' btn--danger-solid' : ''}` }, cfg.button), h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => fill(box) }, 'Cancelar')));
  const f = form.elements;
  if (type === 'reajuste')
    f.percent.addEventListener('input', () => {
      const p = Number(f.percent.value.replace(',', '.'));
      preview.textContent = Number.isFinite(p) && f.percent.value.trim() ? `${formatMoney(c.valueCents)} → ${formatMoney(applyPercent(c.valueCents, p))}` : '';
    });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    let body;
    if (type === 'reajuste') {
      const p = Number(f.percent.value.replace(',', '.'));
      if (!f.percent.value.trim() || !Number.isFinite(p)) return showErrors(form, { details: { percent: 'Informe o percentual (ex.: 4,83).' } });
      body = { percent: p, date: f.date.value || undefined, note: f.note.value };
    } else if (type === 'renovacao') body = { months: Number(f.months.value) };
    else if (type === 'aditivo') {
      body = { description: f.description.value, date: f.date.value || undefined };
      if (f.valueCents.value.trim()) {
        const cents = parseMoney(f.valueCents.value);
        if (cents === null) return showErrors(form, { details: { valueCents: 'Valor inválido.' } });
        body.valueCents = cents;
      }
      if (f.endDate.value) body.endDate = f.endDate.value;
    } else body = { reason: f.reason.value, date: f.date.value || undefined };
    try {
      await api(`/contratos/${c.id}/${cfg.path}`, { method: 'POST', body });
      toast({ reajuste: 'Reajuste aplicado.', renovacao: 'Contrato renovado.', aditivo: 'Aditivo registrado.', encerramento: 'Contrato encerrado.' }[type]);
      await refresh();
      openContract(c.id);
    } catch (err) {
      showErrors(form, err);
    }
  });
  fill(box, form);
  form.querySelector('input').focus();
}

function removeContract(c, btn) {
  if (btn.dataset.armed !== 'true') {
    btn.dataset.armed = 'true';
    btn.textContent = `Confirmar exclusão de ${c.number} (apaga histórico e PDFs)`;
    setTimeout(() => {
      btn.dataset.armed = 'false';
      btn.textContent = 'Excluir contrato';
    }, 5000);
    return;
  }
  api(`/contratos/${c.id}`, { method: 'DELETE' })
    .then(() => {
      toast(`${c.number} excluído.`);
      closeDrawer();
      return refresh();
    })
    .catch((err) => toast(err.message));
}

// ───────────────────────────────────────── eventos
let t;
$('#q').addEventListener('input', () => {
  clearTimeout(t);
  t = setTimeout(loadList, 200);
});
$('#f-status').addEventListener('change', loadList);
$('#f-kind').addEventListener('change', loadList);
$('#new').addEventListener('click', () => contractForm());
$('#dl-csv').addEventListener('click', () => download(`/contratos.csv?${filters()}`, 'contratos.csv'));
$('#dl-ics').addEventListener('click', () => download('/contratos.ics', 'contratos.ics'));
$('#keybar').addEventListener('submit', (e) => {
  e.preventDefault();
  key = $('#key').value;
  try {
    sessionStorage.setItem('contratos:chave', key);
  } catch {
    /* só na memória */
  }
  $('#keybar').hidden = true;
  start();
});

async function start() {
  try {
    config = await api('/config');
    await refresh();
    document.body.dataset.state = 'pronto';
  } catch (err) {
    document.body.dataset.state = 'erro';
    if (err.status !== 401) fill($('#alerts'), h('li', { class: 'error' }, `Servidor indisponível: ${err.message}. Rode npm run dev ou npm start.`));
  }
}
start();
