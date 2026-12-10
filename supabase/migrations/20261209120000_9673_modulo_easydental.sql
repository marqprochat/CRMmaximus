-- manifest: **Integração EasyDental (Agendei + PersonalEasy) vira MÓDULO OPCIONAL `easydental` (fase a: conexão e transporte).** Nenhuma tabela nasce aqui: as sete tabelas (`easydental_connections`, `easydental_credentials`, `easydental_prestadores`, `easydental_patient_links`, `easydental_appointment_links`, `easydental_operations`, `easydental_reservas`) nascem só em `fn_easydental_provisionar()`, quando o administrador da instalação instala o módulo em Administração › Módulos (ADR-0002). RLS ligada, leitura direta só para gestão da própria organização, escrita só pelo servidor. As credenciais (Agendei e PersonalEasy) ficam cifradas em tabela sem nenhum grant de sessão; a tela mostra só os quatro últimos caracteres. Configurar e desconectar passam por funções `security definer` que só o servidor executa e que conferem o papel `admin` na transação. Anonimizar um contato desfaz o vínculo contato ↔ paciente e redige o espelho, os recibos e as reservas daquele paciente (gatilho `trg_easydental_redigir_titular`). Sem o módulo instalado, nada disto existe e nada roda.
--
-- Desenho espelhado no módulo Amigo (migration 9393). Diferenças deliberadas:
--   * `ambiente` (tst | hom | prod) é coluna da conexão, de uma lista FECHADA: o
--     endereço de cada ambiente é constante do código, nunca texto digitado — o
--     segredo não pode ser mandado a outro host.
--   * Duas credenciais por conexão (`provedor` agendei | personaleasy), cada uma
--     num único texto cifrado. A do PersonalEasy é opcional.
--   * O `cd_token` de reserva da Agendei é reaproveitado entre turnos
--     (`easydental_reservas`, cifrado, com validade).
--   * `easydental_operations.parent_id` encadeia os passos da remarcação.

create or replace function public.fn_easydental_check_timezone() returns trigger
language plpgsql set search_path = pg_catalog, pg_temp as $fn$
begin
  if new.timezone <> '' then
    begin
      perform pg_catalog.timezone(new.timezone, pg_catalog.now());
    exception when invalid_parameter_value then
      raise exception using errcode = '23514', message = 'easydental_invalid_timezone';
    end;
  end if;
  return new;
end;
$fn$;
revoke execute on function public.fn_easydental_check_timezone() from public, anon, authenticated, service_role;

create or replace function public.fn_easydental_provisionar()
returns void language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  create table if not exists public.easydental_connections (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    active boolean not null default false,
    ambiente text not null check (ambiente in ('tst', 'hom', 'prod')),
    token_last4 text check (token_last4 is null or length(token_last4) between 1 and 4),
    parceiro_last4 text check (parceiro_last4 is null or length(parceiro_last4) between 1 and 4),
    personaleasy_last4 text check (personaleasy_last4 is null or length(personaleasy_last4) between 1 and 4),
    validated_at timestamptz,
    personaleasy_validated_at timestamptz,
    -- Vazio até ser confirmado. Um padrão inferido não ativa a clínica.
    timezone text not null default '',
    agent_operations jsonb,
    last_sync_at timestamptz,
    -- Ordem da fila do robô: anda a cada TENTATIVA, com sucesso ou não.
    last_attempt_at timestamptz,
    last_error text,
    created_at timestamptz not null default clock_timestamp(),
    unique (organization_id, id),
    constraint easydental_connections_activation_check check (
      not active or (token_last4 is not null and parceiro_last4 is not null
                     and validated_at is not null and timezone <> '')
    )
  );
  create unique index if not exists easydental_connections_one_active_uq
    on public.easydental_connections (organization_id) where active;
  create index if not exists easydental_connections_latest_idx
    on public.easydental_connections (organization_id, created_at desc, id desc);

  create table if not exists public.easydental_credentials (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    provedor text not null check (provedor in ('agendei', 'personaleasy')),
    ciphertext text not null check (length(ciphertext) > 0),
    primary key (connection_id, provedor),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade
  );

  -- Cache do catálogo remoto (a fonte de verdade é a Agendei): evita refazer
  -- prestador e especialidade a cada turno do agente.
  create table if not exists public.easydental_prestadores (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    id_prestador integer not null check (id_prestador > 0),
    id_integracao text not null check (length(id_integracao) between 1 and 64),
    id_integracao_fonte text not null
      check (id_integracao_fonte in ('id_integracao', 'cd_token_reserva_integracao', 'id_parceiro')),
    nome text not null default '',
    unidade text not null default '',
    especialidades jsonb not null default '[]'::jsonb,
    convenios jsonb not null default '[]'::jsonb,
    refreshed_at timestamptz not null default now(),
    primary key (organization_id, connection_id, id_prestador, id_integracao),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade
  );

  -- Sem CPF nem nome: só o vínculo explícito paciente ↔ contato.
  create table if not exists public.easydental_patient_links (
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    id_paciente integer not null check (id_paciente > 0),
    contact_id uuid not null,
    lead_id uuid references public.crm_leads(id) on delete set null,
    created_at timestamptz not null default now(),
    primary key (organization_id, connection_id, id_paciente),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade,
    foreign key (organization_id, contact_id)
      references public.contacts (organization_id, id) on delete cascade
  );
  create index if not exists easydental_patient_links_contact_idx
    on public.easydental_patient_links (organization_id, contact_id);
  create index if not exists easydental_patient_links_lead_idx
    on public.easydental_patient_links (lead_id);

  create table if not exists public.easydental_appointment_links (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    id_agenda_item integer not null check (id_agenda_item > 0),
    appointment_id uuid,
    id_paciente integer check (id_paciente > 0),
    id_prestador integer check (id_prestador > 0),
    id_integracao text,
    cd_status text,
    remote_data jsonb not null default '{}'::jsonb,
    effects_fingerprint text,
    synced_at timestamptz not null default now(),
    unique (organization_id, connection_id, id_agenda_item),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade,
    -- Apagar o compromisso local solta o espelho, não o vínculo com a consulta remota.
    foreign key (organization_id, appointment_id)
      references public.calendar_appointments (organization_id, id) on delete set null (appointment_id)
  );
  create index if not exists easydental_appointment_links_appointment_idx
    on public.easydental_appointment_links (organization_id, appointment_id);
  create index if not exists easydental_appointment_links_paciente_idx
    on public.easydental_appointment_links (organization_id, connection_id, id_paciente);

  create table if not exists public.easydental_operations (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    key text not null check (length(key) > 0),
    request_hash text not null,
    operation text not null,
    state text not null default 'prepared'
      check (state in ('prepared', 'sent', 'confirmed', 'rejected', 'uncertain')),
    result jsonb,
    request_context jsonb not null default '{}'::jsonb,
    target_id text,
    parent_id uuid references public.easydental_operations(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (organization_id, connection_id, key),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade
  );
  -- Uma operação em voo por alvo: resultado incerto segura o alvo até a reconciliação.
  create unique index if not exists easydental_operations_inflight_target_uq
    on public.easydental_operations (organization_id, connection_id, target_id)
    where state in ('prepared', 'sent', 'uncertain');
  create index if not exists easydental_operations_parent_idx
    on public.easydental_operations (parent_id);

  create table if not exists public.easydental_reservas (
    id uuid primary key default gen_random_uuid(),
    organization_id uuid not null references public.organizations(id) on delete cascade,
    connection_id uuid not null,
    contact_id uuid not null,
    conversation_id uuid,
    id_paciente integer not null check (id_paciente > 0),
    id_integracao text not null check (length(id_integracao) between 1 and 64),
    token_ciphertext text not null check (length(token_ciphertext) > 0),
    expires_at timestamptz not null,
    created_at timestamptz not null default now(),
    foreign key (organization_id, connection_id)
      references public.easydental_connections (organization_id, id) on delete cascade,
    foreign key (organization_id, contact_id)
      references public.contacts (organization_id, id) on delete cascade
  );
  create unique index if not exists easydental_reservas_alvo_uq
    on public.easydental_reservas (organization_id, connection_id, contact_id, id_paciente, id_integracao);

  alter table public.easydental_connections enable row level security;
  alter table public.easydental_credentials enable row level security;
  alter table public.easydental_prestadores enable row level security;
  alter table public.easydental_patient_links enable row level security;
  alter table public.easydental_appointment_links enable row level security;
  alter table public.easydental_operations enable row level security;
  alter table public.easydental_reservas enable row level security;

  -- Tira inclusive o TRUNCATE do default ACL. Só o servidor escreve; a sessão lê,
  -- e só a gestão da própria organização. Credencial e reserva, nem a sessão lê.
  -- `create policy <nome>` e `on public.<tabela>` em LINHAS SEPARADAS (#1909).
  revoke all on public.easydental_connections, public.easydental_credentials,
    public.easydental_prestadores, public.easydental_patient_links,
    public.easydental_appointment_links, public.easydental_operations, public.easydental_reservas
    from public, anon, authenticated, service_role;
  grant select, insert, update, delete on public.easydental_connections, public.easydental_credentials,
    public.easydental_prestadores, public.easydental_patient_links,
    public.easydental_appointment_links, public.easydental_operations, public.easydental_reservas
    to service_role;
  grant select on public.easydental_connections, public.easydental_prestadores,
    public.easydental_patient_links, public.easydental_appointment_links,
    public.easydental_operations to authenticated;

  drop policy if exists easydental_connections_select on public.easydental_connections;
  create policy easydental_connections_select
    on public.easydental_connections
    for select to authenticated using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'));
  drop policy if exists easydental_prestadores_select on public.easydental_prestadores;
  create policy easydental_prestadores_select
    on public.easydental_prestadores
    for select to authenticated using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'));
  drop policy if exists easydental_patient_links_select on public.easydental_patient_links;
  create policy easydental_patient_links_select
    on public.easydental_patient_links
    for select to authenticated using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'));
  drop policy if exists easydental_appointment_links_select on public.easydental_appointment_links;
  create policy easydental_appointment_links_select
    on public.easydental_appointment_links
    for select to authenticated using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'));
  drop policy if exists easydental_operations_select on public.easydental_operations;
  create policy easydental_operations_select
    on public.easydental_operations
    for select to authenticated using (
      organization_id in (select public.fn_user_org_ids())
      and public.fn_role_at_least(organization_id, 'manager'));

  drop trigger if exists easydental_connection_timezone on public.easydental_connections;
  create trigger easydental_connection_timezone before insert or update of timezone on public.easydental_connections
    for each row execute function public.fn_easydental_check_timezone();

  perform public.fn_proteger_modulo_provisionado();
end;
$f$;
revoke execute on function public.fn_easydental_provisionar() from public, anon, authenticated;
grant execute on function public.fn_easydental_provisionar() to service_role;

-- Configuração serializada; confere o papel admin de novo DENTRO da transação.
-- p_org e p_actor vêm da sessão autenticada no servidor, nunca do corpo.
-- Credencial nova da Agendei (p_ciphertext) = conexão nova e inativa: o token
-- pode ser de outra clínica, e os vínculos antigos ficam como histórico.
-- A credencial do PersonalEasy (p_pe_ciphertext) entra na conexão corrente.
create or replace function public.fn_easydental_save_config(
  p_org uuid, p_actor uuid, p_input jsonb, p_ciphertext text default null,
  p_pe_ciphertext text default null, p_connection uuid default null
) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_connection uuid;
  v_saved jsonb;
begin
  if to_regclass('public.easydental_connections') is null
     or not exists (select 1 from public.modulos_instalados where modulo = 'easydental' and estado = 'ativo') then
    raise exception using errcode = '22023', message = 'easydental_module_off';
  end if;
  if not exists (select 1 from public.user_organizations
                  where organization_id = p_org and user_id = p_actor and role = 'admin'
                    and revoked_at is null and accepted_at is not null) then
    raise exception using errcode = '42501', message = 'easydental_admin_required';
  end if;
  perform 1 from public.organizations where id = p_org for update;
  if not found then raise exception using errcode = '23503', message = 'easydental_org_missing'; end if;
  if p_input - array['active','ambiente','token_last4','parceiro_last4','personaleasy_last4',
                     'timezone','agent_operations']::text[] <> '{}'::jsonb then
    raise exception using errcode = '22023', message = 'easydental_invalid_config';
  end if;
  if p_ciphertext is not null then
    if length(p_ciphertext) = 0 or coalesce(p_input->>'token_last4', '') = ''
       or coalesce(p_input->>'parceiro_last4', '') = '' or coalesce(p_input->>'ambiente', '') = '' then
      raise exception using errcode = '22023', message = 'easydental_credential_missing';
    end if;
    update public.easydental_connections set active = false where organization_id = p_org and active;
    insert into public.easydental_connections (organization_id, active, ambiente, token_last4, parceiro_last4,
        validated_at, timezone, agent_operations)
      values (p_org, false, p_input->>'ambiente', p_input->>'token_last4', p_input->>'parceiro_last4', now(),
        coalesce(p_input->>'timezone', ''), p_input->'agent_operations')
      returning id into v_connection;
    insert into public.easydental_credentials (organization_id, connection_id, provedor, ciphertext)
      values (p_org, v_connection, 'agendei', p_ciphertext);
  else
    select id into v_connection from public.easydental_connections where organization_id = p_org
      order by created_at desc, id desc limit 1 for update;
    if v_connection is null then raise exception using errcode = '22023', message = 'easydental_not_configured'; end if;
    if v_connection is distinct from p_connection then
      raise exception using errcode = '40001', message = 'easydental_connection_changed';
    end if;
    if p_input ? 'ambiente' then
      raise exception using errcode = '22023', message = 'easydental_ambiente_requires_credential';
    end if;
    if coalesce((p_input->>'active')::boolean, false)
       and not exists (select 1 from public.easydental_credentials
                        where organization_id = p_org and connection_id = v_connection and provedor = 'agendei') then
      raise exception using errcode = '22023', message = 'easydental_credential_missing';
    end if;
    update public.easydental_connections set
      active = case when p_input ? 'active' then (p_input->>'active')::boolean else active end,
      timezone = case when p_input ? 'timezone' then p_input->>'timezone' else timezone end,
      agent_operations = case when p_input ? 'agent_operations' then p_input->'agent_operations' else agent_operations end
      where organization_id = p_org and id = v_connection;
  end if;
  if p_pe_ciphertext is not null then
    if length(p_pe_ciphertext) = 0 or coalesce(p_input->>'personaleasy_last4', '') = '' then
      raise exception using errcode = '22023', message = 'easydental_credential_missing';
    end if;
    insert into public.easydental_credentials (organization_id, connection_id, provedor, ciphertext)
      values (p_org, v_connection, 'personaleasy', p_pe_ciphertext)
      on conflict (connection_id, provedor) do update set ciphertext = excluded.ciphertext;
    update public.easydental_connections
      set personaleasy_last4 = p_input->>'personaleasy_last4', personaleasy_validated_at = now()
      where organization_id = p_org and id = v_connection;
  end if;
  select to_jsonb(c) - 'organization_id' into v_saved
    from public.easydental_connections c where c.organization_id = p_org and c.id = v_connection;
  return v_saved;
end;
$fn$;
revoke execute on function public.fn_easydental_save_config(uuid, uuid, jsonb, text, text, uuid) from public, anon, authenticated;
grant execute on function public.fn_easydental_save_config(uuid, uuid, jsonb, text, text, uuid) to service_role;

-- Desconectar não cancela nada na EasyDental nem apaga histórico: só desativa e
-- descarta credenciais e reservas locais. Quem chama já conferiu o papel admin.
create or replace function public.fn_easydental_disconnect(p_org uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $fn$
begin
  if to_regclass('public.easydental_connections') is null then return; end if;
  perform 1 from public.organizations where id = p_org for update;
  update public.easydental_connections
    set active = false, token_last4 = null, parceiro_last4 = null, personaleasy_last4 = null,
        validated_at = null, personaleasy_validated_at = null
    where organization_id = p_org;
  delete from public.easydental_credentials where organization_id = p_org;
  delete from public.easydental_reservas where organization_id = p_org;
end;
$fn$;
revoke execute on function public.fn_easydental_disconnect(uuid) from public, anon, authenticated;
grant execute on function public.fn_easydental_disconnect(uuid) to service_role;

-- LGPD: anonimizar o contato desfaz o vínculo com o paciente e redige o que o
-- módulo guardou sobre ele (espelho das consultas, recibos, reservas abertas).
-- O compromisso local e a atividade do negócio já estão na cascata do núcleo.
create or replace function public.fn_easydental_redigir_titular()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if not (new.is_anonymized and not old.is_anonymized)
     or to_regclass('public.easydental_patient_links') is null then
    return new;
  end if;
  update public.easydental_appointment_links al
    set remote_data = '{}'::jsonb, effects_fingerprint = null
    where al.organization_id = new.organization_id
      and (exists (select 1 from public.easydental_patient_links pl
                    where pl.organization_id = al.organization_id and pl.connection_id = al.connection_id
                      and pl.id_paciente = al.id_paciente and pl.contact_id = new.id)
           or exists (select 1 from public.calendar_appointments a
                       where a.organization_id = al.organization_id and a.id = al.appointment_id
                         and a.contact_id = new.id));
  update public.easydental_operations o
    set result = jsonb_build_object('redacted', true), request_context = '{}'::jsonb
    where o.organization_id = new.organization_id
      and (o.request_context->>'contact_id' = new.id::text
           or exists (select 1 from public.easydental_patient_links pl
                       where pl.organization_id = o.organization_id and pl.connection_id = o.connection_id
                         and pl.contact_id = new.id
                         and (o.request_context->>'id_paciente' = pl.id_paciente::text
                              or o.target_id = 'paciente:' || pl.id_paciente::text)));
  delete from public.easydental_reservas
    where organization_id = new.organization_id and contact_id = new.id;
  delete from public.easydental_patient_links
    where organization_id = new.organization_id and contact_id = new.id;
  return new;
end;
$f$;
revoke execute on function public.fn_easydental_redigir_titular() from public, anon, authenticated, service_role;
drop trigger if exists trg_easydental_redigir_titular on public.contacts;
create trigger trg_easydental_redigir_titular after update of is_anonymized on public.contacts
  for each row execute function public.fn_easydental_redigir_titular();

do $reaplicar$ begin
  if exists (select 1 from public.modulos_instalados where modulo = 'easydental') then
    perform public.fn_easydental_provisionar();
  end if;
end $reaplicar$;

notify pgrst, 'reload schema';
