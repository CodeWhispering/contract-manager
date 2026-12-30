![Gestão de contratos](.github/banner.png)

# Gestão de contratos

[![Testes](https://github.com/CodeWhispering/contract-manager/actions/workflows/testes.yml/badge.svg)](https://github.com/CodeWhispering/contract-manager/actions/workflows/testes.yml)

Controle dos contratos com clientes e fornecedores num só lugar:
- quando vence cada contrato;
- até quando dá para avisar que não quer renovar (aviso prévio);
- quando aplicar o reajuste;
- quanto entra e sai por mês;
- os PDFs assinados.

Tudo o que muda o valor ou o prazo vira **aditivo, reajuste ou renovação** e fica no histórico.

![Painel com alertas e lista de contratos](screenshots/desktop.png)

## O que faz

- **Cadastro**
  - Objeto, outra parte (com **CPF ou CNPJ validado**, inclusive o CNPJ alfanumérico de 2026) e responsável.
  - Valor e periodicidade (mensal, trimestral, semestral, anual ou pagamento único), início e término.
  - Renovação automática, aviso prévio e índice de reajuste (IPCA, IGP-M, INPC ou percentual fixo).
  - Numeração automática por ano de início: `CT-2026-0001`.
- **Situação calculada a cada consulta**
  - *Vigente*.
  - *Vencendo*: dentro do aviso prévio ou dos últimos 30 dias.
  - *Vencido*.
  - *Renovação a registrar*: venceu, mas renova sozinho.
  - *Encerrado*.
  - *Ainda não começou*.
- **Precisa de atenção**, do mais urgente para o menos:
  - contratos vencidos;
  - contratos vencendo;
  - o **último dia para avisar que não quer renovar**;
  - renovações automáticas a registrar;
  - aniversários de reajuste.
- **Histórico imutável**: valor, início e término não se editam direto.
  - Um **aditivo** muda valor e/ou término, com descrição.
  - O **reajuste** aplica o percentual informado e mostra a prévia antes (R$ 3.437,77 → R$ 3.603,81). O sistema não inventa o índice: você informa o acumulado divulgado pelo IBGE (IPCA, INPC) ou pela FGV (IGP-M).
  - A **renovação** soma meses ao término respeitando o fim do mês (31/01 + 1 mês = 28/02).
  - O **encerramento** exige motivo e bloqueia novas alterações.
- **PDFs anexos** de até 10 MB. A assinatura do arquivo (`%PDF-`) é conferida, não só a extensão. Os arquivos ficam em disco e o banco guarda só o nome.
- **Resumo**: contratos ativos, **receita e despesa mensal recorrente** (contratos trimestrais e anuais entram pelo equivalente mensal) e quantos vencem em 60 dias.
- **Exportações**:
  - **Planilha CSV** que abre direto no Excel em português (`;`, BOM UTF-8). Valores começando com `=`, `+`, `-` ou `@` são neutralizados, contra injeção de fórmula.
  - **Calendário `.ics`** com término, prazo de aviso prévio e reajuste de cada contrato, com lembrete 7 dias antes. Funciona no Google Agenda, no Outlook e no calendário do celular.

| Contrato com histórico e reajuste | Celular |
|---|---|
| ![Contrato](screenshots/contrato.png) | ![Celular](screenshots/mobile.png) |

## Como rodar

> **No Windows:** dois cliques em `iniciar.bat` instalam as dependências (só na primeira vez) e abrem o projeto com os dados de demonstração.

Requer **Node.js 22.13 ou mais novo**. O banco é o SQLite embutido no Node, sem dependências de produção.

```bash
npm install
npm run build && npm start      # http://127.0.0.1:3032
# desenvolvimento: npm run dev  (API + Vite em http://localhost:5173)
```

| `.env` | Padrão | |
|---|---|---|
| `HOST` / `PORT` | `127.0.0.1` / `3032` | fora do localhost exige `API_KEY` |
| `API_KEY` | — | 16+ caracteres. Exigida em **todas** as rotas, porque contratos têm dados de terceiros. O painel pede a chave e a guarda só na aba |
| `FUSO` | `-03:00` | define o "hoje" dos vencimentos |
| `DATABASE_FILE` / `PASTA_ANEXOS` | `data/contratos.db` / `data/anexos` | |

### Demonstração

```bash
npm run build && npm run demo   # http://127.0.0.1:3032
```

Usa um banco em memória com oito contratos de exemplo, de empresas e pessoas inventadas, com datas relativas a hoje. Assim cada situação e cada alerta aparecem. Os únicos documentos são os exemplos públicos usados em documentação (CPF 529.982.247-25 e CNPJ 11.222.333/0001-81). Tudo é apagado ao sair.

## API

| Método | Rota | |
|---|---|---|
| GET | `/api/resumo` | totais e alertas |
| GET/POST | `/api/contratos` | lista (`?situacao=ativos\|vigente\|vencendo\|…&tipo=receita\|despesa&q=`) / cadastra |
| GET/PATCH/DELETE | `/api/contratos/:id` | detalhe com histórico e anexos / dados cadastrais / exclusão |
| POST | `/api/contratos/:id/aditivos` · `/reajustes` · `/renovacao` · `/encerramento` | |
| POST | `/api/contratos/:id/anexos?nome=` | corpo `application/pdf` |
| GET/DELETE | `/api/contratos/:id/anexos/:arquivo` | |
| GET | `/api/contratos.csv` · `/api/contratos.ics` | |

Os valores trafegam em centavos (`valueCents`) e as datas em `AAAA-MM-DD`. Erros de validação voltam com `422` e um campo por erro em `error.details`, e o painel mostra cada um embaixo do campo.

## Testes

```bash
npm test
```

São 30 testes:

- dinheiro no formato brasileiro e internacional, e soma de meses (fim de mês, ano bissexto);
- cada situação e o aviso prévio;
- numeração, validação de todos os campos e CPF/CNPJ (inclusive alfanumérico);
- histórico de reajuste, aditivo e renovação, e o bloqueio depois de encerrado;
- alertas dos exemplos e CSV com proteção contra fórmulas;
- iCalendar com linhas de no máximo 75 octetos;
- a API completa, com chave, anexos (PDF falso recusado, limite de 10 MB, nome acentuado, arquivo apagado do disco), CSV e exclusão;
- o painel em jsdom contra o servidor real.

## Estrutura

```
server/contracts.js  regras: situação, aditivos, reajustes, renovação, anexos, alertas
server/exports.js    CSV e iCalendar        server/app.js   API      server/db.js  SQLite + migrações
server/shared/       dinheiro, datas, CPF, CNPJ (também usados pelo painel)
src/                 painel (Vite, sem framework)
scripts/exemplos.mjs dados de exemplo      scripts/demo.mjs
```

## Licença

MIT
