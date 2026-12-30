// Contratos de exemplo (empresas e pessoas inventadas) com datas relativas a "hoje", para a
// demonstração e os testes mostrarem cada situação. Os únicos documentos são os exemplos
// públicos de CPF/CNPJ usados em documentação (529.982.247-25 e 11.222.333/0001-81).
import { addDays, addMonths } from '../server/shared/dates.js';

export function seed(contracts) {
  const t = contracts.today();
  const mk = (data, after) => {
    const c = contracts.create(data);
    after?.(c);
    return c;
  };
  mk({ title: 'Suporte e manutenção do sistema de vendas', kind: 'receita', partyName: 'Padaria Estrela Ltda', partyDocument: '11.222.333/0001-81', partyEmail: 'financeiro@padaria-estrela.exemplo', responsible: 'Ana', valueCents: 89000, billing: 'mensal', startDate: addMonths(t, -23), endDate: addDays(t, 40), autoRenew: true, renewalMonths: 12, noticeDays: 45, adjustmentIndex: 'IPCA' });
  mk({ title: 'Hospedagem e backup em nuvem', kind: 'receita', partyName: 'Clínica Vida Plena', responsible: 'Bruno', valueCents: 45000, billing: 'mensal', startDate: addMonths(t, -11), endDate: addMonths(t, 13), autoRenew: true, adjustmentIndex: 'IGP-M' }, (c) => contracts.adjust(c.id, { percent: 3.5, date: addMonths(t, -11), note: 'valor de tabela 2025' }));
  mk({ title: 'Desenvolvimento do aplicativo de pedidos', kind: 'receita', partyName: 'Mercadinho Bom Preço', responsible: 'Ana', valueCents: 1800000, billing: 'unico', startDate: addMonths(t, -2), endDate: addDays(t, 12), adjustmentIndex: 'nenhum', notes: 'Pagamento em 3 parcelas conforme entregas.' });
  mk({ title: 'Consultoria de LGPD', kind: 'receita', partyName: 'Marina Duarte', partyDocument: '529.982.247-25', responsible: 'Bruno', valueCents: 360000, billing: 'trimestral', startDate: addMonths(t, -6), endDate: addMonths(t, 18), adjustmentIndex: 'fixo' });
  mk({ title: 'Locação da sala comercial', kind: 'despesa', partyName: 'Imobiliária Centro', responsible: 'Ana', valueCents: 320000, billing: 'mensal', startDate: addMonths(t, -36), endDate: addMonths(t, 24), autoRenew: false, noticeDays: 90, adjustmentIndex: 'IGP-M' }, (c) => {
    contracts.adjust(c.id, { percent: 4.2, date: addMonths(t, -24) });
    contracts.adjust(c.id, { percent: 3.1, date: addMonths(t, -12) });
    contracts.amend(c.id, { date: addMonths(t, -1), description: 'Prorrogação por mais 24 meses com desconto de carência.', endDate: addMonths(t, 24) });
  });
  mk({ title: 'Internet dedicada 500 Mbps', kind: 'despesa', partyName: 'Provedor Rede Rápida', responsible: 'Bruno', valueCents: 69990, billing: 'mensal', startDate: addMonths(t, -12), endDate: addDays(t, -5), autoRenew: true, renewalMonths: 12, noticeDays: 30 });
  mk({ title: 'Licenças do pacote de escritório', kind: 'despesa', partyName: 'Distribuidora Soft Brasil', responsible: 'Ana', valueCents: 540000, billing: 'anual', startDate: addMonths(t, -12), endDate: addDays(t, -20), adjustmentIndex: 'nenhum' });
  mk({ title: 'Contabilidade', kind: 'despesa', partyName: 'Escritório Contábil Exato', responsible: 'Bruno', valueCents: 120000, billing: 'mensal', startDate: addMonths(t, -30), endDate: addMonths(t, 6), adjustmentIndex: 'INPC' }, (c) => contracts.terminate(c.id, { date: addDays(t, -10), reason: 'Troca de escritório de contabilidade.' }));
}
