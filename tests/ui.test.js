// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawnTestServer } from './helpers/spawn-server.js';

const KEY = 'chave-dos-contratos-123';
const nodeFetch = globalThis.fetch;
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const text = (el) => (typeof el === 'string' ? $(el) : el)?.textContent.replace(/\s+/g, ' ').trim();
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = fn();
      if (v) return v;
    } catch {}
    if (Date.now() > end) throw new Error('tempo esgotado');
    await new Promise((r) => setTimeout(r, 15));
  }
};
const type = (el, v) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
let server;
beforeAll(async () => {
  server = await spawnTestServer(path.resolve(__dirname, 'helpers/test-server.mjs'), { TEST_API_KEY: KEY });
  globalThis.fetch = (u, o) => nodeFetch(server.base + u, o);
  document.documentElement.innerHTML = readFileSync(path.resolve(__dirname, '../index.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  await import('../src/main.js');
});
afterAll(async () => {
  globalThis.fetch = nodeFetch;
  await server?.stop();
});

describe('painel', () => {
  it('sem chave pede a chave; com ela carrega o resumo', async () => {
    await until(() => !$('#keybar').hidden);
    expect(text('#key-msg')).toBe('Este painel exige chave de acesso.');
    $('#key').value = KEY;
    $('#keybar').requestSubmit();
    await until(() => document.body.dataset.state === 'pronto');
    expect($$('.tile strong').map(text)).toEqual(['6', 'R$ 2.555,75', 'R$ 4.137,67', '2']);
    expect($$('.alert').map((a) => a.className)).toEqual(['alert alert--alto', 'alert alert--alto', 'alert alert--medio', 'alert alert--medio', 'alert alert--info']);
  });

  it('lista com filtros e busca', async () => {
    expect($$('#table tbody tr')).toHaveLength(6);
    $('#f-status').value = '';
    $('#f-status').dispatchEvent(new Event('change'));
    await until(() => $$('#table tbody tr').length === 8);
    type($('#q'), 'clinica');
    await until(() => $$('#table tbody tr').length === 1);
    expect(text($('#table tbody tr td:nth-child(2)'))).toBe('Clínica Vida PlenaReceita');
    type($('#q'), '');
    await until(() => $$('#table tbody tr').length === 8);
  });

  it('novo contrato: validação no campo e cadastro', async () => {
    $('#new').click();
    const form = $('#d-body form');
    form.elements.title.value = 'Treinamento da equipe';
    form.elements.partyName.value = 'Escola Aprender';
    form.elements.partyDocument.value = '111.111.111-11';
    form.elements.valueCents.value = '2.500,00';
    form.elements.startDate.value = '2026-12-01';
    form.elements.endDate.value = '2027-06-01';
    form.requestSubmit();
    await until(() => $('.field__err'));
    expect(text('.field__err')).toBe('CPF inválido (dígitos verificadores não conferem).');
    expect(form.elements.partyDocument.getAttribute('aria-invalid')).toBe('true');
    form.elements.partyDocument.value = '';
    form.requestSubmit();
    await until(() => text('#d-title')?.startsWith('CT-2026'));
    expect(text('.d-top h3')).toBe('Treinamento da equipe');
    expect(text('#toast')).toMatch(/Contrato CT-2026-\d{4} cadastrado\./);
  });

  it('reajuste com prévia do novo valor', async () => {
    $$('.d-actions button').find((b) => b.textContent === 'Reajustar').click();
    const f = $('#action form');
    type(f.elements.percent, '4,83');
    expect(text('.preview')).toBe('R$ 2.500,00 → R$ 2.620,75');
    f.requestSubmit();
    await until(() => $$('.timeline li').length === 2);
    expect(text($('.timeline li'))).toMatch(/Reajuste — Reajuste de 4,83% \(IPCA\)\. R\$ 2\.500,00 → R\$ 2\.620,75$/);
  });

  it('alerta abre o contrato; encerrar pede motivo', async () => {
    $$('.alert')[0].click();
    await until(() => text('#d-title') === 'CT-2025-0003');
    expect(text('.badge')).toBe('Vencido');
    $$('.d-actions button').find((b) => b.textContent === 'Encerrar').click();
    $('#action form').requestSubmit();
    await until(() => $('#action .field__err'));
    expect(text('#action .field__err')).toBe('Informe o motivo.');
    $('#action form').elements.reason.value = 'Licenças substituídas por outro fornecedor.';
    $('#action form').requestSubmit();
    await until(() => text('.d-top .badge') === 'Encerrado');
    expect($('.d-actions')).toBeNull();
    await until(() => !$$('.alert b').some((b) => b.textContent === 'CT-2025-0003 venceu'));
  });

  it('exclusão pede confirmação', async () => {
    const btn = $('.d-danger .linkbtn');
    btn.click();
    expect(text(btn)).toBe('Confirmar exclusão de CT-2025-0003 (apaga histórico e PDFs)');
    btn.click();
    await until(() => $('#drawer').hidden);
    expect(text('#toast')).toBe('CT-2025-0003 excluído.');
  });
});
