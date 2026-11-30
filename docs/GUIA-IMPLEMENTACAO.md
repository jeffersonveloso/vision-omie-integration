# Guia de implementação — Integração Vision ERP ⇄ Omie ERP

Projeto da JFHUB SOFTHOUSE para a **Ecolife Soluções Ambientais**. Este guia transforma o diagrama
[`integration-flow.png`](./integration-flow.png) e a proposta comercial em orientação de implementação,
e documenta como cada parte foi resolvida neste repositório.

> Referências técnicas: [ControllerAPI do Vision](./referencia-api-vision.md) · [API Omie](./referencia-api-omie.md)

---

## 1. Contexto e escopo

| Papel | Sistema | Responsabilidade |
|---|---|---|
| ERP operacional | **Vision** (ControllerAPI) | Origem dos pedidos de venda. Recebe de volta os eventos fiscais e financeiros. |
| Faturamento e financeiro | **Omie** (uma base por CNPJ) | Recebe cliente, pedido de venda e ordem de serviço; emite NF-e/NFS-e; gera e baixa títulos. |
| Middleware | **Esta aplicação** | Coleta, roteia, mapeia, envia, acompanha e devolve. Guarda estado, vínculos e logs. |

**Escopo estendido em relação ao diagrama:** além do Pedido de Venda (NF-e), a integração gera **Ordem de
Serviço** (NFS-e) no Omie quando o pedido do Vision tem `servicos`. Um pedido com produtos e serviços gera
os dois documentos, com as parcelas divididas proporcionalmente.

---

## 2. O fluxo extraído do diagrama

```mermaid
sequenceDiagram
    autonumber
    participant S as Agendador
    participant I as Integração
    participant V as Vision (ControllerAPI)
    participant O as Omie
    S->>I: execução periódica (cron)
    I->>V: GET /api/pedido/busca/atualizados (período, situação, página)
    V-->>I: lista resumida
    I->>V: GET /api/pedido/busca/{codigoPedido}
    V-->>I: pedido completo
    I->>I: roteamento por CNPJ + mapeamento dinâmico
    I->>O: UpsertClienteCpfCnpj
    I->>O: IncluirPedido (produtos) / IncluirOS (serviços)
    O-->>O: faturamento (NF-e / NFS-e, títulos)
    I->>O: StatusPedido / StatusOS / ListarMovimentos
    I->>V: POST nota/autorizacao · nota/rejeicao · nota/cancelamento
    I->>V: POST parcela/baixa · parcela/baixa/cancelar
```

| # (diagrama) | Etapa | Chamada | Onde está no código |
|---|---|---|---|
| 1a | Execução periódica | cron (`*/5` coleta, `*/10` retorno) | `infrastructure/scheduler/integration-scheduler.ts`, `use-cases/jobs.ts` |
| 1–2 | Consulta incremental | `GET /api/pedido/busca/atualizados?dataInicial&dataFinal&codigoStatus&pagina&linhas` | `use-cases/collect-vision-orders.ts` |
| 3–4 | Pedido completo | `GET /api/pedido/busca/{codigoPedido}` | `use-cases/process-order.ts` (sempre busca de novo antes de enviar) |
| 5 | Sincronizar cliente | `geral/clientes › UpsertClienteCpfCnpj` | `application/customer-sync.ts` |
| 6 | Enviar pedido (CNPJ correto) | `produtos/pedido › IncluirPedido` · `servicos/os › IncluirOS` | `process-order.ts` + `omie-payload-builder.ts` |
| 7 | Omie processa | NF-e/NFS-e, títulos | (no Omie) |
| 8 | Retornos | `StatusPedido.ListaNfe` · `StatusOS.ListaRpsNfse` · `financas/mf › ListarMovimentos` | `use-cases/reconcile-order.ts`, `infrastructure/omie/omie-gateway.ts` |
| 9 | Autorização | `POST /api/pedido/nota/autorizacao` | `vision-return-builder.ts › authorization` |
| 10 | Rejeição | `POST /api/pedido/nota/rejeicao` | `vision-return-builder.ts › rejection` |
| 11 | Cancelamento | `POST /api/pedido/nota/cancelamento` | `vision-return-builder.ts › cancellation` |
| 12 | Baixa de parcela | `POST /api/pedido/parcela/baixa` | `vision-return-builder.ts › payment` |
| 13 | Cancelamento de baixa | `POST /api/pedido/parcela/baixa/cancelar` | `vision-return-builder.ts › paymentCancellation` |

### Regras importantes do diagrama → implementação

| Regra | Como foi implementada |
|---|---|
| Consulta incremental por `dataAtualizacao` | Checkpoint `vision.orders.updated` guarda a maior `dataAtualizacao` vista; a próxima janela começa nela menos a sobreposição (padrão 1 dia). Primeira execução: últimos 7 dias. |
| Paginação em lotes | Laço por `pagina` (50 por página, configurável) até o `TotalPaginas` informado pelo Vision (limite de segurança: 500 páginas). |
| Idempotência (empresa + pedido) | Um agregado por `codigoPedido` (índice único). No Omie, códigos de integração determinísticos (`VIS-14100`, `VIS-14100-OS`); cliente pelo CPF/CNPJ (`UpsertClienteCpfCnpj`), com o vínculo guardado no banco: antes de incluir, consulta pelo código; se a inclusão retornar "já cadastrado", vincula o existente. Testado com resposta perdida no meio da inclusão. |
| Dual CNPJ | `AccountRouter`. O pedido real do Vision traz só `CodigoEmpresa`, então a empresa é associada à conta Omie pela tabela "Empresa Vision → CNPJ". Se o Vision passar a mandar o CNPJ, ele tem prioridade. |
| Logs completos | Cada chamada externa vira um registro com request, response, HTTP e duração (segredos removidos, textos grandes truncados). |
| Reprocessamento | Novas tentativas automáticas com espera crescente para falhas temporárias; reenvio manual (individual, selecionados ou por causa). |
| Erros e alertas | Erro classificado (categoria, mensagem, dica, etapa, dados técnicos), visível no pedido, na lista e no painel. |

---

## 3. Arquitetura

Clean Architecture com DDD por contexto delimitado. As dependências apontam para dentro: o domínio não
conhece Next.js, banco nem HTTP.

```mermaid
flowchart LR
  subgraph Apresentação
    UI[Telas Next.js<br/>TanStack Query/Table, shadcn/Radix]
    API[Rotas /api/*<br/>handlers finos]
  end
  subgraph Aplicação
    UC[Casos de uso<br/>Collect · Process · Reconcile · Retry · Preview]
    PORTS[[Portas<br/>VisionGateway · OmieGateway · Repositórios]]
  end
  subgraph Domínio
    AGG[IntegrationOrder · OmieDocument<br/>OmieAccount · FieldRule · ValueMap]
    SVC[MappingEngine · regras de status<br/>pareamento de parcelas]
  end
  subgraph Infraestrutura
    VC[VisionApiClient]
    OC[OmieApiClient + limitador]
    DB[(PostgreSQL / PGlite<br/>Drizzle)]
    CRON[Agendador cron]
  end
  UI --> API --> UC --> AGG
  UC --> PORTS
  VC -.implementa.-> PORTS
  OC -.implementa.-> PORTS
  DB -.implementa.-> PORTS
  CRON --> UC
```

```
src/
├─ app/                      Apresentação (páginas e rotas /api — viram controllers no NestJS)
├─ components/               UI (shadcn/Radix escritos no projeto, trilho do pedido)
└─ server/
   ├─ shared/                Kernel: Result, erros, Cnpj (inclui alfanumérico), datas, portas
   ├─ modules/
   │  ├─ omie-accounts/      Contas Omie (CNPJ, credenciais criptografadas, teste de conexão, listas)
   │  ├─ mappings/           Regras de campo, tabelas de-para, catálogo de campos, MappingEngine
   │  ├─ integration/        Agregado do pedido, documentos Omie, casos de uso, consultas (CQRS-lite)
   │  ├─ settings/           Parâmetros operacionais
   │  ├─ identity/           Usuários, sessões e senhas do login próprio
   │  ├─ audit/              Quem fez o quê
   │  └─ alerts/             Alertas no Slack
   ├─ infrastructure/        Vision, Omie, banco, agendador, HTTP
   └─ container.ts           Composition root (único lugar que conhece as implementações)
```

**SOLID na prática:** cada caso de uso tem uma responsabilidade; gateways e repositórios são interfaces
(substituídos por simuladores nos testes sem mudar uma linha da aplicação); o catálogo de campos e as
regras são dados, então campos novos não exigem código (aberto/fechado).

**Migração para NestJS:** `server/modules/*` e `server/infrastructure/*` são TypeScript puro. No NestJS,
`container.ts` vira os providers dos módulos e cada pasta `app/api/**/route.ts` vira um controller com o
mesmo contrato. O front só precisa de `NEXT_PUBLIC_API_BASE` apontando para o novo backend.

---

## 4. Modelo de domínio

**IntegrationOrder** (agregado raiz, 1 por pedido do Vision) contém 0–2 **OmieDocument** (PV e/ou OS).
O status do pedido é **derivado** das partes, nunca escrito à mão:

| Status | Quando |
|---|---|
| Na fila | Descoberto; algum documento ainda não foi enviado |
| Com erro | Existe erro registrado (envio ou retorno) |
| Aguardando faturamento | Todos os documentos estão no Omie; falta nota ou falta informar o Vision |
| NF rejeitada | Algum documento teve a nota rejeitada (motivo devolvido ao Vision) |
| Concluído | Notas autorizadas e autorização informada ao Vision |
| Cancelado | Documentos cancelados no Omie e cancelamento informado |
| Ignorado | Retirado da integração pelo usuário |

O **trilho** da interface mostra as estações Vision → Roteamento → Mapeamento → Omie → Faturamento →
Retorno; a estação vermelha é derivada da etapa do erro (`error.step`).

Cada evento devolvido ao Vision é marcado com uma assinatura (chave da NF, motivo da rejeição, id da baixa):
nada é retornado duas vezes, e uma baixa que some do Omie depois de informada vira "cancelamento de baixa".

---

## 5. Mapeamento dinâmico

Objetivo: nenhum campo Vision → Omie fixo no código. Tudo é configurável na tela **Mapeamentos**.

* **Regras de campo** — para cada campo do payload Omie (cliente, pedido de venda, OS) define a origem:
  * *Campo do Vision* — caminho (`cliente.cpfcnpj`) ou template (`{cliente.cidade} ({cliente.uf})`).
    Nos itens, caminhos são relativos ao item; `$pedido.` lê o cabeçalho.
  * *Valor fixo* — duas formas: **Escolher do Omie** (lista carregada da base, sem precisar saber o
    código interno; começa no cadastro do campo — categoria, conta corrente, departamento, projeto,
    vendedor, etapa, parcela, cenário — e dá para trocar o cadastro) ou **Digitar** (código conhecido,
    `{{hoje}}`, `{{codigoPedido}}`). Numa regra para todas as contas, escolhe-se a base consultada e a
    tela avisa que o código é daquela base.
  * *Tabela de-para* — traduz o código do Vision pelo de-para da conta (ex.: produto 123 → 4422421).
  * *Não enviar*.
  * Transformações encadeáveis (maiúsculas, só dígitos, data dd/mm/aaaa, número, S/N, DDD...) e valor
    padrão quando vazio ("Valor se vier vazio"), com as mesmas duas formas do valor fixo.
* **Precedência:** regra da conta > regra de todas as contas > padrão do catálogo.
* **Campos personalizados:** qualquer caminho do payload Omie (ex.: `det[].inf_adic.peso_bruto`).
* **Tabelas de-para:** definidas uma vez (chave estável), preenchidas **por conta** (os códigos do Omie
  mudam por base). Importação colando da planilha. Tabelas de sistema: Produtos, Serviços,
  Empresa Vision → CNPJ, Conta corrente (retorno de baixas). As linhas podem ser editadas na aba
  *Tabelas de-para* ou direto na janela da regra (origem "Tabela de-para"), que também cria tabela nova.
  O valor do Omie vem da lista da base ou é digitado (opção "Usar …"); tabelas "Texto livre" não
  consultam o Omie.
* **Campos do Vision disponíveis:** catálogo do Swagger + campos descobertos nos pedidos recebidos,
  sempre em camelCase (o adaptador converte o PascalCase da API: `Cliente.CPFCNPJ` → `cliente.cpfcnpj`).
* **Serviços:** o de-para padrão usa `codigoMaterial`, porque no Vision o `CodigoServico` das linhas
  de serviço chega 0.
* **Condição de pagamento** (`cabecalho.codigo_parcela` / `Cabecalho.cCodParc`): definida em
  *Configurações › Condições de pagamento*, nesta ordem:
  1. pedido com parcelas no Vision → 999 (parcelas informadas), com vencimentos e valores do Vision;
  2. sem parcelas → a condição associada à forma de pagamento do pedido (`codigoFormaPagamento`; a tela
     sugere as formas encontradas nos pedidos já lidos, ex.: `2 — SEM FINANCEIRO`);
  3. forma não configurada → a condição padrão para pedidos sem parcelas;
  4. nada configurado → o pedido para com a pendência "Condição de pagamento".

  A lista de condições é carregada do Omie. Uma regra em Mapeamentos para o campo substitui a
  configuração (por conta ou para todas), mas 999 continua exigindo parcelas. Pedido sem parcelas no
  Vision não tem retorno de baixas.
* **Checagens além do mapeamento** (no envio e na simulação): linha cujo `quantidade × valorUnitario`
  não fecha o `valorTotal` e condição de pagamento ausente ou 999 em pedido sem parcelas.
* **Simular mapeamento** (no pedido): mostra o payload final, a origem de cada campo e as pendências,
  sem chamar o Omie.

O motor (`MappingEngine`) é puro e testado: valida obrigatórios, tipos (inteiro, decimal, data, S/N),
trunca textos acima do limite do Omie com aviso, e devolve pendências com mensagem e dica para o usuário.
Todo o mapeamento é validado **antes** de qualquer chamada ao Omie.

---

## 6. Rastreabilidade de erros e reenvio

* Categorias: Roteamento por CNPJ, Mapeamento, Dados do pedido, Recusado pelo Omie, Credenciais do Omie,
  Limite de consumo do Omie, Omie indisponível, Recusado pelo Vision, Autenticação no Vision,
  Vision indisponível, Erro interno.
* Cada erro traz **mensagem**, **dica de correção**, **etapa**, **tentativas**, **próxima tentativa** e
  **dados técnicos** (resposta do Omie/Vision).
* Linha do tempo do pedido: todas as etapas e chamadas, com request/response. Reenvio e "ignorar"
  registram quem fez.
* Reenvio: no pedido, em lote (selecionados) ou "Reenviar todos" de uma causa no Painel.
* Retentativa automática só para falhas temporárias (padrão 2, 10, 30, 60, 180 min).

### Fila dos webhooks do Omie

O Omie espera resposta 2xx em **até 7 s**; sem ela refaz o POST 3 vezes (1 a 4 s) e depois manda o
evento para a fila de reprocessamento dele (DLQ), com uma tentativa a cada 10 min por até 5 dias. Os
eventos de cada aplicativo são entregues **em ordem, um por vez**: um POST lento ou com erro segura todos
os seguintes. A recomendação do Omie é gravar o evento e processar depois. Por isso:

```mermaid
flowchart LR
  O[Omie] -- POST webhook --> R[Rota /api/webhooks/omie<br/>grava e responde 200]
  R -- evento --> DB[(webhook_events)]
  R -- id do evento --> Q[[Redis · BullMQ<br/>fila omie-webhooks]]
  Q --> W[Worker<br/>até 6 tentativas]
  W -- StatusPedido/StatusOS --> O
  W -- autorização, rejeição, baixas --> V[Vision]
  S[Varredura a cada minuto] -- reenfileira pendentes --> Q
```

* **Recebimento:** valida o token, grava o evento (o `messageId` do Omie evita processar o mesmo evento
  duas vezes), coloca o id na fila e responde. Com o Redis fora do ar, a fila falha em menos de 1 s, o
  evento fica gravado como *Recebido* e a resposta ao Omie continua sendo 200.
* **Worker:** confere a App Key (evento de outra empresa é descartado), acha o pedido pelo id do
  pedido/OS e faz a mesma consulta da rotina de retorno, devolvendo ao Vision o que mudou. Falha
  temporária volta para a fila com espera crescente (15 s, 30 s, 1 min…); esgotadas as 6 tentativas, o
  evento fica *Falhou*, com o erro.
* **Varredura (a cada minuto):** reenfileira o que não chegou à fila. O id do job é o id do evento, então
  reenfileirar não duplica.
* **Tela:** *Execuções › Webhooks do Omie* mostra o estado da fila, cada evento (tópico, pedido, situação,
  tentativas, erro, conteúdo recebido) e o botão **Reprocessar falhas** (fica na auditoria).
* **Sem `REDIS_URL`:** fila em memória com o mesmo comportamento, só para desenvolvimento (não sobrevive a
  reinício nem é dividida entre instâncias; os eventos continuam no banco e a varredura os recupera).
* **Redis em produção:** com persistência (AOF) e `maxmemory-policy noeviction` — o `docker/compose.yaml`
  já sobe assim. No NestJS a mesma fila vira um `@Processor` do `@nestjs/bullmq`.

### Login e usuários

| O quê | Como |
|---|---|
| Perfis | **Administrador** (tudo, inclusive *Usuários*) e **Operador** (todo o resto). |
| Primeiro acesso | `AUTH_ADMIN_EMAIL`/`AUTH_ADMIN_PASSWORD` criam o primeiro administrador se não houver usuários; ou `npm run users:create` (também redefine a senha de quem perdeu o acesso). |
| Cadastro | *Usuários › Novo usuário*: a aplicação gera uma senha temporária, mostrada uma vez; a pessoa troca no primeiro acesso (a API recusa o resto até a troca). |
| Senha | Hash scrypt; mínimo de 10 caracteres, sem o próprio e-mail. |
| Tentativas erradas | 5 seguidas bloqueiam 15 min (também para e-mail inexistente). *Gerar senha temporária* desbloqueia. Tudo vai para a auditoria. |
| Sessão | Cookie `httpOnly`, `SameSite=Lax`, `Secure` em HTTPS; no banco só o SHA-256 do token. Expira em 12 h sem uso e 7 dias no total. Desativar, trocar ou redefinir a senha encerra as sessões. |
| Proteção das rotas | Toda rota `/api` exige login (exceto login, `health` e webhook do Omie, que tem token próprio); `proxy.ts` manda quem está sem sessão para `/login`; alteração vinda de outro site é recusada. |
| Scripts e cron | `Authorization: Bearer <AUTH_API_TOKEN>` (32+ caracteres); não acessa o cadastro de usuários. |

No NestJS o mesmo módulo (`server/modules/identity`) vira um guard global com as mesmas regras.

### Logs, auditoria e alertas

| O quê | Onde | Retenção padrão |
|---|---|---|
| Linha do tempo (etapas e chamadas às APIs) e webhooks recebidos | Pedido › Linha do tempo · Execuções | 90 dias (erros: 365) |
| Execuções das rotinas | Execuções | 365 dias |
| Auditoria: alterações de contas, regras, de-para e configurações; reenvios, ignorar, sincronizar agora, recomeçar a coleta | Auditoria | 730 dias |
| Logs do servidor (JSON por linha, com `requestId`) | saída padrão → Loki/CloudWatch/Datadog | do coletor |

* **Correlação:** toda resposta da API traz `x-request-id` (ou reaproveita o recebido). Erro inesperado
  devolve só esse código ao usuário; a mensagem técnica e a pilha vão para o log estruturado.
* **Autor:** o e-mail do usuário logado (login próprio) ou "token de API". Com `AUTH_MODE=proxy`, o
  usuário do cabeçalho do proxy (`AUTH_USER_HEADER`, ou X-Forwarded-Email, Remote-User...).
* **Retenção:** *Configurações › Retenção de logs*; limpeza diária às 03:17. O erro atual de cada pedido
  fica no próprio pedido, então a limpeza não esconde pendências.
* **Alertas no Slack** (*Configurações › Alertas no Slack*, webhook em `SLACK_WEBHOOK_URL`):
  * rotina com falha (Vision/Omie fora do ar, credencial recusada), no máximo um aviso igual por intervalo
    (padrão 60 min);
  * pedidos que entraram em erro: uma mensagem por execução, agrupada por causa, com link para cada
    pedido (`APP_BASE_URL`); novas tentativas do mesmo erro não repetem o aviso;
  * nota rejeitada, com o motivo;
  * do vigia, a cada 5 minutos: webhooks do Omie que esgotaram as tentativas, webhooks parados na fila
    há mais de 15 minutos (worker ou Redis fora do ar) e rotina parada (sem executar há mais que
    max(30 min, 3 × o intervalo do agendamento), ou em andamento além do prazo da trava). Os dois
    últimos respeitam o intervalo mínimo entre avisos. Com cron externo o vigia não roda: monitore
    `/api/health` por fora.
* **Dados pessoais:** o ocultamento é por nome de campo (chaves, senhas, tokens). CPF/CNPJ, e-mail e
  endereço dos clientes ficam nos payloads da linha do tempo; ajuste a retenção conforme a política de
  LGPD da Ecolife.

---

## 7. Consumo da API Omie

Limites oficiais ("Limites de Consumo da API do Omie"): 240 req/min e 4 simultâneas por IP + App Key +
método; bloqueio de 30 min após 10 erros seguidos (HTTP 425); a mesma consulta repetida em menos de 60 s
é recusada; 100 registros por página. Aplicativos Trial/FIT têm limites menores.

A integração:
* limita leituras a 2 simultâneas por método e serializa inclusões por App Key;
* espaça os inícios de chamada (~200 req/min por método);
* guarda por 55 s a resposta de consultas idênticas (`OMIE_READ_CACHE_MS`);
* usa 100 registros por página nas listagens do Omie;
* faz até 2 novas tentativas imediatas para instabilidade e "Too many requests"; bloqueios viram nova
  tentativa agendada após o desbloqueio.

> Confirme com o Omie as condições comerciais vigentes do aplicativo de API de cada base. Um aplicativo
> bloqueado ou pausado aparece na integração como erro de *Credenciais do Omie*, com a resposta original
> do Omie nos dados técnicos.

---

## 8. Pontos a validar na homologação

As respostas reais do login, da lista e do pedido completo foram conferidas em 21/10/2026 (detalhes em
[referencia-api-vision.md](./referencia-api-vision.md#o-que-o-formato-real-mudou-na-integração)):
JSON em PascalCase, datas sem fuso, envelope com `TotalPaginas`, serviço identificado por
`CodigoMaterial`, pedido sem CNPJ da empresa e pedido "SEM FINANCEIRO" sem parcelas.

1. ✅ **Resposta do login** — JWT como string JSON, 120 min. O cliente renova pelo próprio token.
2. ✅ **Lista de atualizados** — envelope `{ Pagina, Linhas, TotalRegistros, TotalPaginas, Pedidos }`.
3. ✅ **CNPJ da empresa no pedido** — não vem. Em cada conta Omie, cadastre na tabela
   *Empresa Vision → CNPJ* o código da empresa do Vision que ela atende.
4. **Quantidade × valor unitário** — no pedido 14062 o total não fecha (271 × 5,18 = 1.403,78; total
   1.408,70). Pedir ao Vision as casas decimais reais de `Quantidade`. Enquanto isso, a integração
   bloqueia essas linhas (ou recalcula, conforme *Configurações › Roteamento e documentos*).
5. **Pedidos SEM FINANCEIRO** — vêm sem parcelas. Associe a forma de pagamento a uma condição do Omie em
   *Configurações › Condições de pagamento* (ou defina a condição padrão). Confirme se o Omie deve gerar
   título a receber para eles: a integração não devolve baixas de pedido sem parcelas no Vision.
6. **Convenções do retorno** — `codigoIntegracao` (enum `[1]`), `tipoNotaFiscal` (enum `[0,1]`), `tipo`,
   `especie`, `modelo` e `origemParcela` (enum `[0,1,2]`) estão em *Configurações › Convenções do
   retorno* e precisam da confirmação do suporte do Vision.
7. **Código da baixa no Vision** — o cancelamento de baixa usa o `codigoBaixa` devolvido pelo
   `POST parcela/baixa`; se o Vision não devolver, a integração envia o `nCodBaixa` do Omie.
8. **Situação da NF no Omie** — autorizada = `chave_nfe` com 44 dígitos e `protocolo`; rejeitada =
   mensagens sem chave. Confira com uma rejeição real de homologação.
9. **Baixas** — lidas de `financas/mf › ListarMovimentos` filtrando `nCodOS` (pedido de venda ou OS).
   Confirme baixas parciais e estornos.
10. **Situações elegíveis** — defina quais `codigoStatus` do Vision podem ser integrados em
    *Configurações › Coleta e envio › Situações do Vision que a coleta busca*. A tela lista as situações já lidas,
    "Procurar situações no Vision" varre os últimos 30 dias e, ao digitar um código, confere no Vision o nome e quantos
    pedidos existem nele. Em produção escolha a situação dos pedidos prontos para integrar (por exemplo, a de
    pendentes): com a lista vazia a coleta não filtra e pede todos os pedidos atualizados ao Vision. O exemplo real
    veio com `2 — CONCLUÍDO / FATURADO`: confirme se pedidos já faturados por outro caminho devem ficar de fora
    e a partir de que data a integração deve começar, para não reenviar o histórico.
11. **Impostos** — a tela de mapeamento tem o grupo *Impostos* na OS (ISS, PIS, COFINS, CSLL, IRRF, INSS, dentro de `impostos`, mais tributação e código de serviço no item) e no pedido de venda (CFOP e NCM do produto; CST e alíquota de ICMS, PIS, COFINS e IPI dentro de `imposto`, no item).
    Nenhum vem preenchido: sem regra o Omie calcula pelo cenário de impostos e pelo cadastro do serviço/produto.
    Todos os nomes foram conferidos no catálogo oficial do Omie pelo conector MCP (`omie_descrever_operacao` de `servicos/os:IncluirOS` e `produtos/pedido:IncluirPedido`).
12. **Categoria e conta corrente** são obrigatórias no Omie e não existem no pedido do Vision: configure
    antes de ligar a coleta (o Painel e a tela de regras avisam).

---

## 9. Plano de execução (alinhado à proposta)

| Fase | Entregas | Situação neste repositório |
|---|---|---|
| 1. Preparação | Credenciais, ambientes, validação dos endpoints, mapeamentos | Login e consultas do Vision validados com respostas reais; itens do §8 para validar |
| 2. Fundação | Projeto, persistência, configuração, logs, processamento | Concluída |
| 3. Vision → Omie | Coleta incremental, pedido completo, clientes, roteamento, PV e OS | Concluída |
| 4. Omie → Vision | Eventos fiscais, títulos, baixas, cancelamentos | Concluída |
| 5. Resiliência e testes | Idempotência, retries, testes, exceções, login e implantação | Concluída: 154 testes (≈91% das linhas do backend e das rotas), PostgreSQL e Redis reais, 12 testes de tela, login próprio com usuários, imagem Docker (aplicação + worker), desligamento ordenado, vigia com alertas e CI |
| 6. Homologação | Testes ponta a ponta reais, correções, documentação, implantação | Próximo passo |

### Checklist de homologação (critérios de aceite da proposta)

- [ ] Consulta incremental com os filtros e a paginação reais do Vision
- [ ] Pedido completo processado (cliente, itens, serviços, parcelas)
- [ ] Roteamento correto para as duas bases Omie
- [ ] Cliente criado/atualizado no Omie
- [ ] Pedido de venda e OS criados sem duplicidade (testar reenvio e queda de conexão)
- [ ] Autorização, rejeição e cancelamento devolvidos ao Vision
- [ ] Baixa e cancelamento de baixa devolvidos ao Vision
- [ ] Falhas registradas com causa clara e reenvio funcionando

---

## 10. Operação

* **Desenvolvimento:** `npm run simulators` + `.env.local` apontando para os simuladores + `npm run dev`
  + `npm run demo:seed`. Banco PGlite em `./.data` (sem instalar PostgreSQL).
* **Janela da primeira coleta:** 7 dias (`SYNC_INITIAL_LOOKBACK_DAYS`, editável em *Configurações ›
  Coleta*). Depois da primeira execução a coleta continua de onde parou; a mesma tela mostra até onde
  chegou e tem **Recomeçar a coleta**, que volta a buscar os últimos N dias sem duplicar pedidos.
* **Trazer pedidos do Vision** (*Pedidos › Trazer do Vision*, ou `POST /api/sync/import`): pelo código
  (até 100) ou por período de atualização (até 92 dias), com opção de enviar ao Omie na hora. Não mexe
  em até onde a coleta automática chegou, respeita as situações elegíveis (dá para incluir as outras de
  propósito), aponta códigos que o Vision não encontrou e fica na auditoria. Útil na homologação.
* **Banco fora do ar:** conexão nova com o PostgreSQL desiste em 10 s (sem isso a requisição esperava o
  TCP por minutos); `/api/health` faz `select 1` e responde 503 quando o banco não responde, para o
  Docker, o balanceador e um monitor externo perceberem.
* **Desligamento ordenado:** com `NEXT_MANUAL_SIG_HANDLE=true` (a imagem já define), ao receber SIGTERM
  a aplicação recusa requisições novas (503), para o agendador, espera as rotinas e requisições em
  andamento por até `SHUTDOWN_TIMEOUT_MS` (25 s) e fecha fila e banco. O compose dá 40 s ao contêiner.
  Se o prazo acabar, o pedido interrompido é retomado na execução seguinte sem duplicar no Omie.
* **Etapa de testes (homologação):** `npm run deps:up` sobe o PostgreSQL 17 e o Redis 7.4 de
  `docker/compose.yaml`; aponte `DATABASE_URL` e `REDIS_URL` para eles (endereços no README). O CI usa o
  mesmo arquivo, então ele é validado a cada push.
* **Produção:** `DATABASE_URL` (PostgreSQL 14+), `APP_ENCRYPTION_KEY`, credenciais do Vision e o
  primeiro administrador (`AUTH_ADMIN_EMAIL`/`AUTH_ADMIN_PASSWORD`). `npm run build && npm start`, ou a
  imagem Docker (abaixo). Migrações aplicadas automaticamente na inicialização.
* **Docker:** `docker/Dockerfile` gera uma imagem com o servidor web (`node server.js`) e o worker
  (`node dist/worker.mjs`); `npm run app:up` sobe PostgreSQL, Redis, aplicação e worker pelo perfil `app`
  de `docker/compose.yaml`, com as variáveis em `docker/app.env`. Na frente, um proxy com HTTPS.
* **Mais de uma instância:** a trava em banco (`job_locks`) impede rotinas simultâneas, e cada pedido é
  reservado durante o processamento. Alternativa: `SCHEDULER_ENABLED=false` e um cron externo chamando
  `POST /api/sync/run` (`{"job":"SYNC"}` ou `{"job":"RECONCILE"}`) com `Authorization: Bearer
  <AUTH_API_TOKEN>`.
* **Webhook do Omie (opcional):** `OMIE_WEBHOOK_TOKEN` e cadastrar
  `https://<host>/api/webhooks/omie?token=...` no Developer Omie. O webhook só antecipa a consulta; a
  fonte de verdade continua sendo a API. Em produção, defina `REDIS_URL` (fila durável) — veja a seção
  *Fila dos webhooks do Omie*.
* **Worker separado (opcional):** com `WEBHOOK_WORKER_ENABLED=false` no servidor web, rode `npm run worker`
  em outro processo/contêiner para processar a fila; dá para ter vários workers.
* **Alertas no Slack:** no Slack, crie um app com *Incoming Webhooks* para o canal da equipe, coloque a
  URL em `SLACK_WEBHOOK_URL` e o endereço da aplicação em `APP_BASE_URL`; ligue em *Configurações ›
  Alertas no Slack* e use **Enviar mensagem de teste**.
* **Segurança:** App Secret criptografado (AES-256-GCM), nunca devolvido pela API nem gravado em log.
* **Login:** próprio por padrão (`AUTH_MODE=local`) — veja a seção *Login e usuários*. Com
  `AUTH_MODE=proxy`, um proxy autenticado na frente identifica o usuário.
* **Qualidade:** `npm run test:coverage` (piso de cobertura), `TEST_DATABASE_URL=… npx vitest run tests`
  (PostgreSQL real) e `npm run build && npm run test:e2e` (telas). O GitHub Actions roda os três a cada
  push e pull request, e também constrói a imagem Docker e confere aplicação e worker rodando.
