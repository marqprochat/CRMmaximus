# Plano — Módulo opcional EasyDental (Agendei + PersonalEasy)

> Rascunho para aprovação. Nada foi implementado. Medido na `main` em `17d032242` (2026-12-09).
> Referência: módulo Amigo (`docs/amigo-api.md`, ADR-0002, `lib/amigo/`, migration 9393).
> Destino declarado (DoD 18): **módulo de tabela** (`MODULOS_DE_TABELA`). Se nenhuma organização
> instalar, a operação comum continua inteira.

---

## 0. O que a leitura mudou no pedido original

| Ponto do pedido | O que o OpenAPI v1.2.0 diz | Efeito no plano |
|---|---|---|
| `crm_easydental_paciente` "busca **ou cadastra**" | **Não existe `POST /paciente`.** Só `GET /paciente` (exige `id_integracao` + 1 filtro). | Cadastro só pode acontecer implicitamente pelo `POST /agenda/token/reserva` com nome + CPF + nascimento. Ver dúvida D1. |
| Servers | Só `tst` e `hom`. Produção não aparece. | Ambiente é escolha numa **lista fechada**; produção fica desligada até a Agendei confirmar o host (D2). |
| `GET /agenda/reserva` | Exige `id_integracao` **e** `id_parceiro_integracao`; `id_paciente` é opcional. | O robô varre **por prestador** (`id_integracao`), não pela clínica inteira. Ver D3. |
| `POST /agenda/reserva` | Resposta **sem `id_paciente`**; telefone é `tx_fone_cel` (no token é `tx_fone_celular`). | A reconciliação casa por `id_prestador` + `dt_data` + `dt_hora_ini` e confirma o paciente por `GET /agenda/reserva` com `id_paciente`. |
| Erros | Só HTTP 200 documentado; erro vem em `success:false` + `errors[]` (`level`, `description`, `field`). | O transporte trata `success:false` como recusa **certa** (não incerta) e nunca repassa `description` crua à IA nem à tela. |
| `PUT /agendamento/status` | É PUT, com `id_parceiro_integracao`. | Fica fora das ferramentas da IA (só gestão humana, fase d). |

---

## 1. Mapa de arquivos

### 1.1 Novos — isolados (≈ 90% do código)

```
lib/easydental/
  ambientes.ts          lista fechada tst | hom | prod (+ override loopback só em prova local)
  contracts.ts          Zod de entrada/saída de cada operação Agendei (≈16) + envelope {success,total,data,errors}
  transport.ts          requestAgendei(): origem fixa por ambiente, Bearer, `filter` JSON url-encoded,
                        timeout por operação, corpo limitado (2 MiB), redirect=error, sem retentativa
  errors.ts             EasyDentalError (códigos próprios, mensagem local, flag uncertain)
  access.ts             EasyDentalDomainError + requireEasyDentalAccess (papel, contato da conversa)
  store.ts              conexão/credencial (cifrada via encryptWebhookSecret), config segura, moduloLigado
  catalogo-remoto.ts    cache de prestadores/especialidades/convênios + resolução de id_integracao
  reservas.ts           cd_token por conversa+paciente+prestador, com expiração (reuso entre turnos)
  operations.ts         recibo durável (mesmo desenho de lib/amigo/operations.ts), com parent_id p/ remarcar
  service.ts            executeEasyDental(): ver vagas, marcar, confirmar, cancelar, remarcar, paciente
  reconcile.ts          busca de evidência única (paciente+prestador+data+hora) para recibo incerto
  projection.ts         normalize + projectAgendamento() → calendar_appointments (authority 'easydental')
                        + timeline do negócio; bootstrap sem automação
  sync.ts               easydental-sync: prestadores × janelas de 30 dias (-7…+90), orçamento de tempo
  contexto-do-turno.ts  próximas consultas do paciente vinculado (lê só a projeção local)
  agent-permissions.ts  quais operações o agente pode fazer (escolha do admin, como no Amigo)
  personaleasy/         FASE (f) — só leitura; desenho depois da documentação (D9)
  *.test.ts             contratos, transporte, recibo, reconciliação, sync, projeção, escopo, LGPD

app/app/integrations/easydental/
  page.tsx, _client.tsx, _config.tsx (conexão, ambiente, aviso de testes, última sync, falhas,
  permissões do agente), _patients.tsx, _patient-picker.tsx, _booking.tsx (vagas + marcar),
  _agenda.tsx (próximas/histórico), _mutation-boundary.tsx (confirmação antes de gravar,
  estado incerto + "conferir na agenda"), _api.ts, _hooks.ts, _types.ts + testes

app/api/v1/integrations/easydental/
  route.ts (GET/PUT/DELETE config), test/route.ts, links/route.ts, execute/route.ts,
  sync/route.ts, _shared.ts, routes.test.ts

app/api/v1/cron/easydental-sync/route.ts (+ route.test.ts)

lib/mcp/tools/easydental.ts               handlers das 7 ferramentas
lib/mcp/tools/catalogo/easydental.ts      TOOLS_EASYDENTAL (declararTools, modulo: "easydental")

supabase/migrations/<ts>_<NNNN>_modulo_easydental.sql   (NNNN por `pnpm checar:colisao-de-migration`)
docs/easydental-api.md
docs/architecture/easydental-api.architecture.json
tests/invariants/easydental-provisionadora.test.ts, easydental-modulo.test.ts
.changes/<fragmento> (capacidade_nova)
```

### 1.2 Toques fora do módulo (mínimos, todos aditivos — uma linha ou um bloco cada)

| Arquivo | Toque |
|---|---|
| `lib/modulos/catalogo.ts` | entrada `easydental` em `CATALOGO_DE_MODULOS` |
| `lib/instalacao/modulos.ts` | slug em `MODULOS_OPCIONAIS` e `MODULOS_DE_TABELA` |
| `lib/recursos-opcionais/catalogo.ts` | `easydental: { nome, oQueFaz }` |
| `lib/navigation/catalogo.ts` | porta `/app/integrations/easydental`, `modulo: "easydental"`, grupo `crm`, em hub |
| `lib/i18n/dicionario.ts` | bloco pt→es das strings novas |
| `lib/mcp/tools/catalogo/index.ts` / `lib/mcp/tools/index.ts` | import + spread |
| `lib/ai/runtime/escopo-das-escritas.ts` | entradas das escritas + dono `paciente_easydental` e checagem contato-da-conversa |
| `lib/leads/escopo-de-funil.ts` | `ALVO_DE_FUNIL: "funil_vem_do_contato"` para as escritas |
| `lib/ai/runtime/recibos-de-agendamento.ts` | marcar/remarcar/cancelar em `ESCRITAS_DE_AGENDAMENTO` |
| `lib/ai/runtime/<montagem do contexto>` | **um** ponto que chama `contextoEasyDental(org, contactId)` protegido por `moduloLigado` (o Amigo não tem isso; é o único toque novo de verdade) |
| `lib/audit/actions.ts` | `easydental.configured/disconnected/operation/patient_linked/synced` |
| `lib/api/errors.ts` | só se a agenda nativa precisar recusar com código próprio (ver §6) |
| `lib/lgpd/export-collector.ts`, `lib/lgpd/copia-do-titular.ts` | seção `easydental_vinculos` lida só com o módulo instalado |
| `lib/env.ts`, `.env.example` | `EASYDENTAL_AGENDEI_ORIGIN_LOCAL` (loopback, só prova local) |
| `docker/scheduler/entrypoint.sh` | `*/10 * * * *\|60\|api/v1/cron/easydental-sync` |
| `supabase/baseline.sql` | apêndice idêntico à migration + `do $reaplicar$` |
| `docs/architecture/README.md` | seção do módulo |
| Testes que enumeram | `peso-das-ferramentas`, `tool-read-nao-muta`, `adr-0002-d8-…` (`PROVA_DE_MODULO`), `lgpd-modulo-nao-declarado`, `branding` (hosts `*.agendei.com.br`), `navegacao-registry`, `identificadores-que-cruzam-fronteira` |

**Não toco** em `app/api/v1/agenda/agendamentos/_handler.ts`, `lib/agenda/consulta.ts`, `lib/mcp/tools/agendamento.ts`, `cron/agenda-reminder` nem `app/app/agenda/page.tsx` (ver §6).

---

## 2. Esquema (dentro de `fn_easydental_provisionar()`, ADR-0002)

Todas com `organization_id … on delete cascade`, FK composta `(organization_id, connection_id)`,
RLS ligada, `revoke all` de public/anon/authenticated/service_role, `grant` de escrita só a
`service_role`, `select` à gestão (`fn_role_at_least(org,'manager')`), policies em linhas separadas,
e no fim `perform public.fn_proteger_modulo_provisionado()`.

| Tabela | Colunas principais | Notas |
|---|---|---|
| `easydental_connections` | `id`, `active`, `ambiente text check in ('tst','hom','prod')`, `token_last4`, `parceiro_last4`, `validated_at`, `timezone` (vazio até confirmar), `agent_operations jsonb`, `last_sync_at`, `last_attempt_at`, `last_error`, `created_at` | índice único parcial: uma ativa por organização; CHECK de ativação (validada + fuso) |
| `easydental_credentials` | `connection_id pk`, `ciphertext` | cifra `{bearer, id_parceiro_integracao}`; **nenhum grant de sessão** |
| `easydental_prestadores` | `(org, connection, id_prestador, id_integracao)`, `nome`, `unidade`, `especialidades jsonb`, `convenios jsonb`, `id_integracao_fonte text check in ('id_integracao','cd_token_reserva_integracao','id_parceiro')`, `refreshed_at` | cache para não refazer prestador/especialidade a cada turno (DIRC: fonte de verdade é a Agendei; TTL 6 h) |
| `easydental_patient_links` | pk `(org, connection, id_paciente)`, `contact_id` (FK composta a `contacts`), `lead_id` (FK simples, on delete set null) | **sem CPF nem nome guardados** |
| `easydental_appointment_links` | `id`, `id_agenda_item` (único por conexão), `appointment_id` (FK composta a `calendar_appointments`, set null), `id_paciente`, `id_prestador`, `id_integracao`, `cd_status`, `remote_data jsonb` (sem CPF), `effects_fingerprint`, `synced_at` | espelho da projeção |
| `easydental_operations` | `key`, `request_hash`, `operation`, `state check in (prepared,sent,confirmed,rejected,uncertain)`, `result`, `request_context`, `target_id`, `parent_id` (remarcar), timestamps | único `(org, connection, key)`; único parcial por `target_id` em voo |
| `easydental_reservas` | `(org, connection, conversation_id null, contact_id, id_paciente, id_integracao)`, `token_ciphertext`, `expires_at`, `created_at` | `cd_token` cifrado; expiração (D5); apagada ao marcar |

Funções fora da provisionadora (compilam sem as tabelas, D7 da ADR): `fn_easydental_save_config`,
`fn_easydental_disconnect` (confere `admin` na transação), `fn_easydental_redigir_titular` + gatilho
em `contacts.is_anonymized` (apaga vínculo, redige espelho, recibos e reservas daquele paciente).

---

## 3. Ferramentas da IA (7)

Todas: `modulo: "easydental"`, contato **sempre o da conversa** (o handler ignora `contact_id`
diferente), paciente só entre os vinculados ao contato, CPF mascarado (`***.***.*12-34`) em todo
retorno, orçamento total de **7 s** por chamada (folga sobre o teto de 8 s).

| Ferramenta | Risco / pacote | Entrada | Saída | Passos internos |
|---|---|---|---|---|
| `crm_easydental_paciente` | crítico / reter (vincular grava) | `acao: buscar\|vincular`, `id_paciente?`, `nome?`, `nascimento?` | lista mascarada de candidatos pelo telefone do contato; ou `vinculado` | `GET /paciente` por `tx_fone_cel` (+ nome/nascimento) → vínculo explícito. "Cadastrar" depende de D1 |
| `crm_easydental_consultas_do_paciente` | seguro / atender | `id_paciente?` | próximas + últimas 5, com código e situação | lê a projeção; se `synced_at` > 15 min, `GET /agenda/reserva` do paciente (paralelo por prestador, 30 dias) |
| `crm_easydental_ver_vagas` | seguro / atender | `especialidade?`, `profissional?`, `convenio?`, `dia?` | `profissional`, `datas_proximas[≤5]`, `horarios[dia]`, `reserva_ref` | resolve no cache → reusa ou abre `cd_token` (`POST /agenda/token/reserva`, guardado no servidor) → `datas` e `horarios` **em paralelo** quando o dia veio |
| `crm_easydental_marcar` | crítico / reter | `reserva_ref`, `dia`, `hora`, `observacao?` | `confirmado + código` \| `nao_gravou + motivo` \| `incerto` | recibo → `POST /agenda/reserva` (timeout 5 s) → em timeout, reconcilia na hora com o tempo restante → nunca reenvia |
| `crm_easydental_confirmar` | crítico / reter | `codigo` | `confirmado` \| `incerto` | token de confirmação → `PUT /agenda/confirmacao fl_confirmar=true`, com recibo |
| `crm_easydental_cancelar` | crítico / reter, exige intenção | `codigo`, `motivo_do_cliente` | `cancelado` \| `incerto` | idem com `fl_confirmar=false` |
| `crm_easydental_remarcar` | crítico / reter, exige intenção | `codigo`, `reserva_ref`, `dia`, `hora` | `remarcado + novo código` \| `nao_gravou` \| `incerto (novo)` \| `duas_consultas (conferência humana)` | marcar novo (recibo A) → confirmar que gravou → cancelar antigo (recibo B, `parent_id`=A). Antigo **nunca** é cancelado antes de A confirmado; B incerto abre caso humano |

Fica **fora da IA** (só tela da gestão): agenda geral, `PUT /agendamento/status`, `/crm/funil`, `/crm/lead`.

**Teto de 31:** 7 ferramentas, 5 críticas no `reter`. `tests/unit/pacote-reserva-vaga-da-critica.test.ts`
soma o catálogo **cru** (sem filtro de módulo) e já carrega as 13 do Amigo no `reter`; somar mais 5
pode estourar. Medição é o primeiro passo da fase (e); se estourar, a alternativa é pôr as escritas
do EasyDental no `atender`, o que é decisão sua (D8).

---

## 4. Recibo de incerteza e remarcação

Reuso do desenho do Amigo (`runDurableOperation`): `prepared → sent → confirmed | rejected | uncertain`,
sem expiração de lease (resposta perdida não autoriza reenvio).

- **Alvo natural de marcar:** `marcar:<hash(id_paciente, id_integracao, dt_data, dt_hora_ini)>`; o
  índice único em voo impede uma segunda tentativa do mesmo horário enquanto a primeira está incerta.
- **`success:false` com `errors[]`** = `rejected` (certo, não grava, motivo em linguagem local).
  **Timeout, 5xx, rede, corpo ilegível depois de enviar** = `uncertain`.
- **Reconciliação imediata (dentro da ferramenta):** se sobrar ≥ 1,5 s, `GET /agenda/reserva`
  (`id_integracao`, `id_paciente`, `dt_ini=dt_fin=dia`). Exatamente uma consulta com mesma hora →
  `confirmed` + projeta. Zero ou várias → `uncertain`, e a IA recebe instrução fixa: "não tente de
  novo; diga que a equipe vai conferir". Abre caso humano.
- **Reconciliação no robô:** recibos `sent/uncertain` com mais de 60 s, até 20 por rodada, mesmo
  critério; `/agenda/reserva/ultima` como segundo sinal (lento, só no robô).
- **Tela:** recibo incerto aparece com "conferir na agenda", que roda a reconciliação sob demanda.
  Ausência nunca libera reenvio automático; liberar é ato humano auditado.

---

## 5. Sincronização e projeção

- Rota `cron/easydental-sync`, a cada **10 min** (o Amigo usa 5; a Agendei exige uma chamada por
  prestador), `maxDuration` 60, orçamento interno 40 s, fila por `last_attempt_at`.
- Janelas: −7…+90 dias no fuso da clínica, cortadas em **30 dias** no código (4 janelas). Para N
  prestadores, N × 4 chamadas, com concorrência 4. Se não couber no orçamento, o robô continua
  na próxima rodada de onde parou (cursor por prestador).
- Projeção: `calendar_appointments` com `authority='easydental'` e `external_connection_id`
  (vocabulário aberto, a migration 9392 já aceita sem mudança de schema), `external_status=cd_status`.
  `PEN/AGU → confirmed`, `CON → confirmed`, `DCA/DSA → cancelled`, `OUT → external_status` só.
  Timeline do negócio só para paciente vinculado. **Primeira sync (`last_sync_at` nulo) não dispara
  automação**, não cria contato, negócio nem mensagem.
- A configuração mostra última sync, contagem e falha em linguagem local (sem texto remoto).

---

## 6. Agenda nativa: projeção, não autoridade (recomendação)

O Amigo, ativo, **toma** a agenda: desvia `crm_book_appointment`, a grade livre, a tela da agenda e
os lembretes. Isso custa toques em 6 arquivos do núcleo. Recomendo **não** fazer isso no EasyDental
nesta entrega:

- as consultas aparecem na agenda local como projeção; o handler da agenda **já** recusa alterar
  compromisso com `authority` externa diferente de `amigo` ("Gerencie no provedor de origem"), sem
  mudança de código;
- marcar/remarcar/cancelar passam só pelas ferramentas e pela tela do módulo;
- lembretes nativos não incluem `authority='easydental'` (o cron só inclui `amigo`), então não há
  lembrete sem revalidação remota.

Custo: o atendente que abre a agenda geral para marcar não marca na EasyDental por ali. Se você
quiser a agenda nativa roteando para a EasyDental, isso vira uma fase extra (D7).

---

## 7. Fases (um PR cada)

| Fase | Entrega | Provas |
|---|---|---|
| **a** Conexão e transporte | migration + baseline, provisionadora, catálogo/instalação/nav/i18n, store, transporte, rotas config/test, tela de configuração com ambiente e aviso de testes | contratos das 16 operações com dados fictícios; cifragem; origem fixa; módulo desligado = 404; isolamento entre empresas (`test:db`); provisionadora; prova pela tela |
| **b** Leitura, sync e projeção | catálogo remoto, sync, projeção, cron, scheduler | corte de 30 dias; bootstrap sem automação; fila; falha visível |
| **c** Tela do contato | pacientes, vínculo explícito, próximas/histórico, vagas | permissões por papel; prova pela tela |
| **d** Escrita com recibos | marcar, confirmar, cancelar, remarcar, reconciliação, botão conferir | não reenvio; timeout com reconciliação; remarcar nunca cancela antes |
| **e** IA e contexto | 7 ferramentas, escopo, funil, pesos, contexto do turno | ferramentas fora com módulo desligado; teto de 31; prova em par (tela pelo agente + ferramenta direta) |
| **f** PersonalEasy | só leitura, gestão/relatórios | depois de D9 |

Antes de codar: skill `deskcomm-contribuir` (hooks, branch atualizada, tripla de migration).
Homologação manual só no `tst`, com credenciais cadastradas por você na tela.

---

## 7.1 Fase (f) — PersonalEasy (documentação recebida em 2026-12-09)

**Contrato recebido.** Um endpoint só, RPC: `POST https://prsrb.onrender.com/v1/rpc`, header
`x-api-key`, corpo `{ clientId, method, params }`. A documentação **não traz o formato das
respostas** nem códigos de erro.

| Método | Parâmetros | Devolve (segundo a doc) | Tipo |
|---|---|---|---|
| `RPCGetAgendamentos` | `dt_inicio`, `dt_termino`, `nm_unidade` | agendamentos do período | leitura |
| `RPCGetKPIPrd` | `dt_inicio`, `dt_termino`, `nm_unidade`, `nm_prestador` (vazios = todos) | produção para dashboard | leitura |
| `RPCGetUnidadeAtendimento` | — | id e nome das unidades ativas | leitura |
| `RPCGetPrestadorCPF` | `cpf` (com máscara) | id e nome do prestador | leitura |
| `RPCGetPacienteCPF` | `cpf` (só dígitos) | id e código do paciente | leitura, dado pessoal |
| `RPCGetPacienteCelular` | `celular` (DDD + número, só dígitos) | id e código do paciente | leitura, dado pessoal |
| `RPCGetPacienteCOD` | `codigo` | nome, nascimento, CPF, celular | leitura, dado pessoal |
| `RPCPutPaciente` | ~22 campos (`tx_nome`, `dt_nascimento`, `id_prestador_res`, `id_sexo`, documento…) | `ID_PACIENTE` | **escrita** |
| `RPCPutPacienteFone` | `id_paciente`, `id_tipo_fone`, `tx_fone_ddd`, `tx_fone_nro`… | — | **escrita** |
| `RPCPutPacienteEmail` | `id_paciente`, `id_tipo_email`, `tx_email` | — | **escrita** |

**Desenho (dentro do mesmo módulo):**

- `lib/easydental/personaleasy/transport.ts`: origem fixa, **lista fechada de métodos**. Os três
  `RPCPut*` ficam fora até a decisão P3. Chave e `clientId` cifrados como segunda credencial da
  mesma conexão (`easydental_credentials` ganha `provedor check in ('agendei','personaleasy')`).
  Nenhuma tabela nova para relatório: leitura ao vivo com cache curto em memória (5 min).
- **Tela "Gestão EasyDental"** (`minRole: manager`): produção por período, unidade e prestador;
  agendamentos por unidade. Unidades vêm de `RPCGetUnidadeAtendimento` (a API filtra por **nome**
  da unidade, não por id).
- **Nenhuma ferramenta de IA nesta fase**, nem para o atendimento nem para a gestão. Assim nada
  conta no teto de 31.
- **Tempo:** `onrender.com` desliga instâncias ociosas, e a primeira chamada pode levar dezenas de
  segundos. Isso é aceitável numa tela de relatório (carregando, timeout de 30 s), mas não num
  turno do agente. É mais um motivo para manter o PersonalEasy fora da IA.
- **Dados pessoais:** `RPCGetPacienteCOD` devolve CPF, nascimento e celular. Nada disso é
  persistido. CPF sempre mascarado na tela, e nada vai para o log.

**Ligação com a fase Agendei.** Se o `id_paciente` do PersonalEasy for o mesmo da Agendei (P6), o
PersonalEasy resolve dois buracos da Agendei:

1. `RPCGetPacienteCelular` acha os pacientes do telefone do contato (hoje dependeria só de `GET /paciente`).
2. `RPCPutPaciente` + `RPCPutPacienteFone` cadastram o paciente novo, e o `id_paciente` resultante
   abre a reserva na Agendei sem pedir CPF ao cliente (D1).

O item 2 **quebra a regra "fase 2 só leitura"**, e por isso é a decisão P3 (aprovada: só cadastro).

## 7.2 Cadastro de paciente (P3 aprovado)

- **Onde entra:** na fase (d), junto das outras escritas com recibo. Os relatórios continuam na fase (f).
  Com isso, o transporte PersonalEasy (credencial, origem fixa, lista fechada) sobe para a fase (a).
- **Fluxo:** `crm_easydental_paciente` com `acao: cadastrar` e também o botão na tela.
  1. Procura antes: `RPCGetPacienteCelular` pelo telefone do contato e `GET /paciente` na Agendei. Se
     achar candidato com o mesmo nome e nascimento, devolve o candidato para vínculo e **não cadastra**.
  2. Recibo `cadastrar:<hash(celular, nome normalizado, nascimento)>` → `RPCPutPaciente` → recibo filho
     `RPCPutPacienteFone` (celular do contato) → e-mail, se informado → vínculo ao contato.
  3. O telefone só é gravado depois de o `ID_PACIENTE` estar confirmado. Se o telefone falhar, o paciente
     continua vinculado e a tela mostra "telefone pendente", sem cadastrar o paciente de novo.
- **Incerto:** timeout ou erro depois do envio → `uncertain`. A reconciliação procura por celular e
  depois por nome e nascimento (`RPCGetPacienteCOD`), e só aceita **um** resultado. Enquanto estiver
  incerto, o mesmo cadastro fica bloqueado pelo índice de alvo em voo, e a IA recebe "a equipe vai
  conferir o cadastro".
- **Tempo:** a primeira chamada ao Render pode levar dezenas de segundos. A ferramenta tem 7 s; passado
  isso, o recibo vira incerto e a reconciliação termina no robô. Para reduzir isso, o robô
  `easydental-sync` faz uma leitura barata (`RPCGetUnidadeAtendimento`) a cada rodada, o que mantém
  a instância acordada nas horas de atendimento.
- **Dados:** a IA pede nome completo e nascimento. **CPF não é pedido no chat** (o campo é opcional no
  exemplo). Nada do cadastro é guardado no CRM além do `id_paciente` e do vínculo.
- **Permissão:** escrita crítica, pacote `reter`. O admin pode desligar o cadastro pela IA na seção "O que
  o agente pode fazer", e então só a tela cadastra.

---

## 8. Dúvidas em aberto

- **D1. Cadastro de paciente** (em grande parte resolvido por §7.2: o cadastro vai pelo PersonalEasy e o `id_paciente` abre a reserva; ainda falta saber se esses ids valem na Agendei, P6). Sem `POST /paciente`, o `POST /agenda/token/reserva` com nome + CPF + nascimento cria o paciente na EasyDental ou só abre a reserva? Se cria, a IA precisa pedir CPF e nascimento ao cliente no chat. Você aceita que a IA colete CPF?
- **D2. Produção.** Qual é o host de produção da Agendei? Até lá o ambiente `prod` fica indisponível na tela.
- **D3. Agenda inteira.** `GET /agenda/reserva` sem `id_paciente` devolve a agenda inteira do prestador? Se devolver só com paciente, a sync completa da clínica não existe pela Agendei, e a projeção fica restrita aos pacientes vinculados. Dá para confirmar no `tst`?
- **D4. `id_integracao`.** O prestador traz `cd_token_reserva_integracao`, mas o OpenAPI não lista um campo `id_integracao` no `/prestador`. O que você viu em uso: ele vem em alguma conta? Uma clínica com várias unidades tem um id por prestador+unidade?
- **D5. Validade do `cd_token`.** Quanto tempo uma reserva aberta dura? Sem a resposta, uso 20 minutos e reabro quando a Agendei recusar o token.
- **D6. Fuso.** Todas as unidades estão no mesmo fuso, ou ele é por unidade?
- **D7. Agenda nativa.** Você aceita a recomendação do §6 (projeção sem tomar a agenda), ou quer que a agenda geral e `crm_book_appointment` marquem na EasyDental?
- **D8. Pacote.** Se o `reter` passar de 31, as escritas vão para o `atender`?
- ~~**D9. PersonalEasy.**~~ Documentação recebida (§7.1). Restam as dúvidas P abaixo.

### PersonalEasy

- **P1. Chave exposta.** A `api-key` e o `clientId` foram colados no chat. Não estão em nenhum arquivo do repositório. Recomendo pedir uma chave nova e cadastrá-la pela tela quando a fase (f) existir.
- **P2. Quem opera `prsrb.onrender.com`?** É serviço oficial da EasyDental ou um intermediário (da DentalKids ou de terceiro)? Ele vê CPF de paciente, então precisa de contrato de operador (LGPD) e entra na allowlist de hosts do teste de marca.
- ~~**P3. Escrita de paciente.**~~ **Decidido em 2026-12-09: sim, só para cadastrar.** A lista fechada de métodos ganha `RPCPutPaciente`, `RPCPutPacienteFone` e `RPCPutPacienteEmail` e nenhum outro método de escrita. Não há atualização nem exclusão de paciente pelo CRM. Desenho em §7.2.
- **P7. Campos obrigatórios do cadastro.** O exemplo de `RPCPutPaciente` manda `id_prestador_res`, `id_situacao`, `id_sexo`, `id_doc_tipo`, `tx_doc_nro` e `id_estado_civil`. Quais são realmente obrigatórios? Qual `id_prestador_res` usar quando o cliente ainda não tem dentista? `id_tipo_fone = 8` é celular?
- **P4. Respostas.** Preciso de um exemplo de resposta de cada método, com dados fictícios ou mascarados, para escrever os contratos. Também preciso do formato de erro.
- **P5. Um `clientId` por clínica?** Cada organização do CRM terá o seu par chave + `clientId`?
- **P6. Mesmos ids?** O `id_paciente` e o `id_prestador` do PersonalEasy são os mesmos da Agendei?
