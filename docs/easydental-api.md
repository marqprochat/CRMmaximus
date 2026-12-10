# Módulo opcional EasyDental (agenda Agendei e gestão PersonalEasy)

**É um módulo opcional, desligado de fábrica** (ADR-0002). Quem administra a instalação o instala em **Administração › Módulos**; só então nascem as tabelas (`fn_easydental_provisionar()`), a tela **EasyDental** aparece no menu e as rotas `/api/v1/integrations/easydental/*` respondem. Sem instalar, tudo isso responde 404 e o CRM segue inteiro.

Plano completo, fases e decisões em aberto: [`easydental-plano.md`](easydental-plano.md).

## O que existe hoje (fase a: conexão e transporte)

Nesta fase o módulo **só conecta**. Não lê agenda, não grava nada na clínica e não expõe ferramenta de IA. Isso vem nas fases seguintes.

Na tela **EasyDental**, um administrador pode:

- escolher o ambiente do Agendei (`tst` ou `hom`; produção está desabilitada até a documentação publicar o endereço);
- informar o identificador do parceiro e o token do Agendei;
- informar o `clientId` e a chave do PersonalEasy (opcional);
- confirmar o fuso da clínica;
- **testar** as credenciais digitadas (ou as salvas) sem gravar, depois **salvar e ativar**;
- **desconectar**, o que remove as credenciais e conserva o histórico.

Credenciais ficam cifradas no servidor (`easydental_credentials`); a tela mostra apenas os últimos quatro caracteres. Um ambiente que não é produção mostra o aviso **TESTES** em âmbar.

## Transporte

- **Agendei** (`lib/easydental/transport.ts`): origem fixa por ambiente, `Authorization: Bearer`, filtro de leitura em um único parâmetro `filter` codificado. O envelope `{success,total,data[],errors[]}` é validado; `success:false` com HTTP 200 vira erro. Nenhum endereço vem do usuário.
- **PersonalEasy** (`lib/easydental/personaleasy/transport.ts`): `POST` com `x-api-key` e corpo `{clientId, method, params}`. Lista fechada de 7 leituras e 3 escritas; **as únicas escritas são o cadastro de paciente, telefone e e-mail**. Qualquer outro método é recusado antes de sair da máquina. Tempo limite de 30 s, porque o serviço pode estar dormindo.
- Resposta com erro lógico é recusa definitiva (422), nunca "resultado incerto".

## Segurança e isolamento

Toda rota resolve a organização da sessão, exige papel (`agent` para ler, `admin` para alterar), aplica `requireSupportWrite` antes do efeito e audita (`easydental.configured`, `easydental.disconnected`). Anonimizar um contato aciona `trg_easydental_redigir_titular`, que redige o espelho do titular nas tabelas do módulo.

## Validação

Os contratos de transporte usam respostas e dados fictícios e nunca chamam produção (`lib/easydental/transport.test.ts`). As invariantes de banco estão em `tests/invariants/easydental-*.test.ts`. A homologação contra o Agendei `tst` depende de o administrador cadastrar credenciais válidas pela própria tela; nenhuma credencial foi pedida nem gravada em arquivo durante o desenvolvimento.

## Ligações no sistema

Tela de configuração → rotas autenticadas → `store.ts` (cifra e persiste) → transporte de origem fixa → Agendei / PersonalEasy. A instalação do módulo liga ou desliga tela, rotas e (nas próximas fases) robô e ferramentas. Mapa vivo: [`architecture/easydental-api.architecture.json`](architecture/easydental-api.architecture.json).

## Fase (b) — leitura e projeção (robô `easydental-sync`)

- Rota `GET/POST /api/v1/cron/easydental-sync`, agendada de 10 em 10 minutos em `docker/scheduler/entrypoint.sh`; uma conexão ativa por volta, ordenada por `last_attempt_at`.
- Por prestador (cache em `easydental_prestadores`, validade de 6 h), `GET /agenda/reserva` em janelas de até 30 dias cobrindo −7 a +90 dias no fuso da clínica.
- Paciente sem vínculo com contato: só `easydental_appointment_links`. Vinculado: `calendar_appointments` com `authority = 'easydental'`. A primeira leitura (`last_sync_at` nulo) não dispara etapa, atividade nem automação.
- **Não verificado (homologação no `tst`):** se `reserva_listar` devolve a agenda inteira do prestador sem `id_paciente`, e de onde sai o `id_integracao` (o catálogo registra a fonte usada em `id_integracao_fonte`). Os formatos de `dt_data` e `dt_hora_*` também são aceitos de forma tolerante, sem confirmação.
