import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * MÓDULO OPCIONAL `easydental` (migration 9673, fase a).
 *
 * Contra o banco real com o `baseline.sql` aplicado, no molde de
 * `amigo-modulo.test.ts`. Cada sonda reaplica a migration (idempotência),
 * instala as tabelas pela provisionadora e desfaz tudo no `rollback`. Duas
 * organizações, A e B, em todas as sondas: o isolamento entre elas é o que mais
 * importa aqui. Dados 100% fictícios.
 */
const container = process.env.TEST_DB_CONTAINER;
if (!container) throw new Error("TEST_DB_CONTAINER required");
const migrationPath = `supabase/migrations/${readdirSync("supabase/migrations").find((f) => f.endsWith("_9673_modulo_easydental.sql"))}`;
const migration = readFileSync(migrationPath, "utf8");
const a = "ed000000-0000-4000-8000-000000000001",
  b = "ed000000-0000-4000-8000-000000000002";
const admin = "ed000000-0000-4000-8000-000000000011",
  manager = "ed000000-0000-4000-8000-000000000012",
  agent = "ed000000-0000-4000-8000-000000000013";
const ca = "ed000000-0000-4000-8000-000000000021",
  cb = "ed000000-0000-4000-8000-000000000022";
const contactA = "ed000000-0000-4000-8000-000000000031",
  contactB = "ed000000-0000-4000-8000-000000000032";
function sql(body: string, seed = true): string {
  return execFileSync(
    "docker",
    [
      "exec",
      "-i",
      container!,
      "psql",
      "-U",
      "postgres",
      "-d",
      "postgres",
      "-qtA",
      "-v",
      "ON_ERROR_STOP=1",
      "-f",
      "-",
    ],
    {
      encoding: "utf8",
      input: `begin;\n${migration}\n${seed ? fixtures : ""}\n${body}\nrollback;`,
      stdio: ["pipe", "pipe", "pipe"],
    },
  )
    .trim()
    .split("\n")
    .at(-1)!;
}
const fixtures = `
select public.fn_easydental_provisionar();
insert into public.modulos_instalados(modulo,estado) values ('easydental','ativo') on conflict (modulo) do update set estado='ativo';
insert into public.organizations(id,slug,legal_name,display_name) values ('${a}','easydental-probe-a','A','A'),('${b}','easydental-probe-b','B','B');
insert into auth.users(id,email) values ('${admin}','admin@easydental.invariant.test'),('${manager}','manager@easydental.invariant.test'),('${agent}','agent@easydental.invariant.test');
insert into public.user_organizations(user_id,organization_id,role,accepted_at) values ('${admin}','${a}','admin',now()),('${manager}','${a}','manager',now()),('${agent}','${a}','agent',now());
insert into public.easydental_connections(id,organization_id,ambiente,token_last4,parceiro_last4,validated_at,timezone) values ('${ca}','${a}','tst','1234','abcd',now(),'America/Sao_Paulo'),('${cb}','${b}','tst','5678','efgh',now(),'America/Sao_Paulo');
insert into public.easydental_credentials(connection_id,organization_id,provedor,ciphertext) values ('${ca}','${a}','agendei','ciphertext-ficticio'),('${cb}','${b}','agendei','ciphertext-ficticio');
insert into public.contacts(id,organization_id,name) values ('${contactA}','${a}','Fictício A'),('${contactB}','${b}','Fictício B');
insert into public.easydental_prestadores(organization_id,connection_id,id_prestador,id_integracao,id_integracao_fonte) values ('${a}','${ca}',1,'int-a','id_integracao'),('${b}','${cb}',1,'int-b','id_integracao');
insert into public.easydental_patient_links(organization_id,connection_id,id_paciente,contact_id) values ('${a}','${ca}',1,'${contactA}'),('${b}','${cb}',1,'${contactB}');
insert into public.easydental_appointment_links(organization_id,connection_id,id_agenda_item,id_paciente,remote_data) values ('${a}','${ca}',1,1,'{"private":"a"}'),('${b}','${cb}',1,1,'{"private":"b"}');
insert into public.easydental_reservas(organization_id,connection_id,contact_id,id_paciente,id_integracao,token_ciphertext,expires_at) values ('${a}','${ca}','${contactA}',1,'int-a','reserva-cifrada',now()+interval '20 minutes'),('${b}','${cb}','${contactB}',1,'int-b','reserva-cifrada',now()+interval '20 minutes');
`;
function denied(statement: string, code = "42501") {
  return `do $probe$ begin begin ${statement}; exception when sqlstate '${code}' then return; end; raise exception 'Expected SQLSTATE ${code}'; end $probe$; select 'ok';`;
}
function asUser(user: string, statement: string) {
  return `set local role authenticated; select set_config('request.jwt.claims','{"sub":"${user}"}',true); ${statement}`;
}

describe("EasyDental: SQL opcional e fronteira entre empresas", () => {
  it("a migration não cria tabela nenhuma sem instalar o módulo, reaplica sem erro e está no baseline", () => {
    expect(readFileSync("supabase/baseline.sql", "utf8")).toContain(
      migration.split("\n").slice(1).join("\n"),
    );
    expect(
      sql(
        `${migration}\nselect to_regclass('public.easydental_connections') is null and to_regclass('public.easydental_patient_links') is null;`,
        false,
      ),
    ).toBe("t");
  });
  it("a instalação pela porta oficial (fn_modulo_instalar) cria as tabelas e o módulo fica ativo", () => {
    expect(
      sql(
        `insert into auth.users(id,email) values ('${admin}','admin@easydental.invariant.test');
      insert into public.platform_admins(user_id, granted_by, scope, mfa_required, reason) values ('${admin}','${admin}','full',false,'Teste do módulo easydental') on conflict (user_id) do update set revoked_at=null, scope='full';
      select public.fn_modulo_instalar('${admin}', gen_random_uuid(), 'easydental');
      select to_regclass('public.easydental_connections') is not null
        and to_regclass('public.easydental_reservas') is not null
        and exists(select 1 from public.modulos_instalados where modulo='easydental' and estado='ativo');`,
        false,
      ),
    ).toBe("t");
  });
  it("com o módulo fora de modulos_instalados, salvar configuração é recusado mesmo pelo servidor", () => {
    expect(
      sql(
        `delete from public.modulos_instalados where modulo='easydental'; set local role service_role; ${denied(`perform public.fn_easydental_save_config('${a}','${admin}','{}')`, "22023")}`,
      ),
    ).toBe("ok");
  });
  it("LGPD: anonimizar o contato apaga vínculo e reserva dele e redige o espelho; a outra organização fica intacta", () => {
    expect(
      sql(`update public.contacts set is_anonymized=true, anonymized_at=now() where id='${contactA}';
      select (not exists(select 1 from public.easydental_patient_links where contact_id='${contactA}'))
        and (not exists(select 1 from public.easydental_reservas where contact_id='${contactA}'))
        and (select remote_data='{}'::jsonb from public.easydental_appointment_links where organization_id='${a}')
        and (select remote_data='{"private":"b"}'::jsonb from public.easydental_appointment_links where organization_id='${b}')
        and exists(select 1 from public.easydental_patient_links where contact_id='${contactB}')
        and exists(select 1 from public.easydental_reservas where contact_id='${contactB}');`),
    ).toBe("t");
  });
  it("LGPD: o recibo do paciente anonimizado é redigido, o de outro paciente não", () => {
    const op = (key: string, ctx: string) =>
      `insert into public.easydental_operations(organization_id,connection_id,key,request_hash,operation,state,target_id,result,request_context) values ('${a}','${ca}','${key}','h','marcar','confirmed','t-${key}','{"data":{"tx_nome":"Fulana"}}','${ctx}')`;
    expect(
      sql(`${op("k1", '{"id_paciente":1}')}; ${op("k2", '{"id_paciente":2}')};
      update public.contacts set is_anonymized=true, anonymized_at=now() where id='${contactA}';
      select (select result='{"redacted":true}'::jsonb and request_context='{}'::jsonb from public.easydental_operations where key='k1')
        and (select result->'data'->>'tx_nome'='Fulana' from public.easydental_operations where key='k2');`),
    ).toBe("t");
  });
  it("a provisionadora pode ser chamada duas vezes pelo service_role", () => {
    expect(
      sql(
        "set local role service_role; select public.fn_easydental_provisionar(); select public.fn_easydental_provisionar(); select 'ok';",
        false,
      ),
    ).toBe("ok");
  });
  for (const role of ["anon", "authenticated"]) {
    it(`${role} não provisiona nem lê credencial ou reserva`, () => {
      expect(
        sql(`set local role ${role}; ${denied("perform public.fn_easydental_provisionar()")}`),
      ).toBe("ok");
      expect(
        sql(
          `set local role ${role}; ${denied("perform ciphertext from public.easydental_credentials")}`,
        ),
      ).toBe("ok");
      expect(
        sql(
          `set local role ${role}; ${denied("perform token_ciphertext from public.easydental_reservas")}`,
        ),
      ).toBe("ok");
    });
  }
  it("a gestão lê só a própria organização; o atendente não lê nada", () => {
    expect(sql(asUser(manager, "select count(*) from public.easydental_connections;"))).toBe("1");
    expect(sql(asUser(manager, "select count(*) from public.easydental_prestadores;"))).toBe("1");
    expect(sql(asUser(manager, "select count(*) from public.easydental_appointment_links;"))).toBe(
      "1",
    );
    expect(
      sql(
        asUser(
          manager,
          `select count(*) from public.easydental_patient_links where organization_id='${b}';`,
        ),
      ),
    ).toBe("0");
    expect(sql(asUser(agent, "select count(*) from public.easydental_connections;"))).toBe("0");
    expect(sql(asUser(agent, "select count(*) from public.easydental_prestadores;"))).toBe("0");
    expect(sql(asUser(agent, "select count(*) from public.easydental_appointment_links;"))).toBe(
      "0",
    );
    const ops = `insert into public.easydental_operations(organization_id,connection_id,key,request_hash,operation,target_id) values ('${a}','${ca}','ka','h','marcar','t-a'),('${b}','${cb}','kb','h','marcar','t-b');`;
    expect(
      sql(`${ops} ${asUser(manager, "select count(*) from public.easydental_operations;")}`),
    ).toBe("1");
  });
  it("o admin autenticado não escreve pelas tabelas nem pelas funções privilegiadas", () => {
    expect(
      sql(
        asUser(
          admin,
          denied(
            `update public.easydental_connections set active=false where organization_id='${a}'`,
          ),
        ),
      ),
    ).toBe("ok");
    expect(sql(asUser(admin, denied(`perform public.fn_easydental_disconnect('${a}')`)))).toBe(
      "ok",
    );
  });
  it("recusa vínculo com contato ou conexão de outra organização", () => {
    expect(
      sql(
        denied(
          `insert into public.easydental_patient_links(organization_id,connection_id,id_paciente,contact_id) values ('${a}','${cb}',2,'${contactA}')`,
          "23503",
        ),
      ),
    ).toBe("ok");
    expect(
      sql(
        denied(
          `insert into public.easydental_patient_links(organization_id,connection_id,id_paciente,contact_id) values ('${a}','${ca}',2,'${contactB}')`,
          "23503",
        ),
      ),
    ).toBe("ok");
    expect(
      sql(
        denied(
          `insert into public.easydental_reservas(organization_id,connection_id,contact_id,id_paciente,id_integracao,token_ciphertext,expires_at) values ('${a}','${ca}','${contactB}',2,'int-a','x',now())`,
          "23503",
        ),
      ),
    ).toBe("ok");
  });
  it("ambiente fora da lista, id externo não positivo e duas conexões ativas são recusados", () => {
    expect(
      sql(
        denied(
          `update public.easydental_connections set ambiente='qualquer' where id='${ca}'`,
          "23514",
        ),
      ),
    ).toBe("ok");
    expect(
      sql(
        denied(
          `insert into public.easydental_patient_links(organization_id,connection_id,id_paciente,contact_id) values ('${a}','${ca}',0,'${contactA}')`,
          "23514",
        ),
      ),
    ).toBe("ok");
    expect(
      sql(
        `update public.easydental_connections set active=true where id='${ca}'; ${denied(`insert into public.easydental_connections(organization_id,active,ambiente,token_last4,parceiro_last4,validated_at,timezone) values ('${a}',true,'tst','1234','abcd',now(),'UTC')`, "23505")}`,
      ),
    ).toBe("ok");
  });
  it("não ativa sem fuso válido", () => {
    expect(
      sql(
        `update public.easydental_connections set timezone='' where id='${ca}'; ${denied(`update public.easydental_connections set active=true where id='${ca}'`, "23514")}`,
      ),
    ).toBe("ok");
    expect(
      sql(
        denied(
          `update public.easydental_connections set timezone='invalid/timezone' where id='${ca}'`,
          "23514",
        ),
      ),
    ).toBe("ok");
  });
  it("credencial nova cria conexão nova e inativa, preservando o histórico", () => {
    expect(
      sql(
        `set local role service_role; select public.fn_easydental_save_config('${a}','${admin}','{"ambiente":"tst","token_last4":"9999","parceiro_last4":"zzzz"}','new-cipher'); reset role; select count(*)=2 and count(*) filter(where active)=0 from public.easydental_connections where organization_id='${a}';`,
      ),
    ).toBe("t");
    expect(
      sql(
        `set local role service_role; select public.fn_easydental_save_config('${a}','${admin}','{"ambiente":"tst","token_last4":"9999","parceiro_last4":"zzzz"}','new-cipher'); reset role; select count(*) from public.easydental_patient_links where connection_id='${ca}';`,
      ),
    ).toBe("1");
  });
  it("trocar de ambiente sem credencial nova é recusado", () => {
    expect(
      sql(
        `set local role service_role; ${denied(`perform public.fn_easydental_save_config('${a}','${admin}','{"ambiente":"hom"}',null,null,'${ca}')`, "22023")}`,
      ),
    ).toBe("ok");
  });
  it("a credencial do PersonalEasy entra na conexão corrente e é substituída sem duplicar", () => {
    expect(
      sql(`set local role service_role;
      select public.fn_easydental_save_config('${a}','${admin}','{"personaleasy_last4":"1111"}',null,'pe-cipher-1','${ca}');
      select public.fn_easydental_save_config('${a}','${admin}','{"personaleasy_last4":"2222"}',null,'pe-cipher-2','${ca}');
      reset role;
      select (select count(*)=1 from public.easydental_credentials where connection_id='${ca}' and provedor='personaleasy')
        and (select personaleasy_last4='2222' from public.easydental_connections where id='${ca}');`),
    ).toBe("t");
  });
  it("identidade de conexão antiga não altera a conexão corrente", () => {
    expect(
      sql(
        `set local role service_role; ${denied(`perform public.fn_easydental_save_config('${a}','${admin}','{"active":true}',null,null,'${cb}')`, "40001")}`,
      ),
    ).toBe("ok");
  });
  it("escrita pelo servidor exige admin atual da organização alvo", () => {
    expect(
      sql(
        `set local role service_role; ${denied(`perform public.fn_easydental_save_config('${b}','${admin}','{}')`)}`,
      ),
    ).toBe("ok");
    expect(
      sql(
        `set local role service_role; ${denied(`perform public.fn_easydental_save_config('${a}','${agent}','{}')`)}`,
      ),
    ).toBe("ok");
  });
  it("desconectar remove credenciais e reservas, desativa e preserva os vínculos", () => {
    expect(
      sql(`set local role service_role; select public.fn_easydental_disconnect('${a}'); reset role;
      select (not exists(select 1 from public.easydental_credentials where organization_id='${a}'))
        and (not exists(select 1 from public.easydental_reservas where organization_id='${a}'))
        and (select count(*)=1 from public.easydental_patient_links where organization_id='${a}')
        and (not exists(select 1 from public.easydental_connections where organization_id='${a}' and (active or token_last4 is not null)))
        and exists(select 1 from public.easydental_credentials where organization_id='${b}');`),
    ).toBe("t");
  });
  it("chave de operação é única e outra chave não mexe no mesmo alvo em voo", () => {
    const insert = (key: string, target: string, state = "prepared") =>
      `insert into public.easydental_operations(organization_id,connection_id,key,request_hash,operation,state,target_id) values ('${a}','${ca}','${key}','hash','marcar','${state}','${target}')`;
    expect(
      sql(`${insert("key-1", "agenda:1")}; ${denied(insert("key-1", "agenda:2"), "23505")}`),
    ).toBe("ok");
    expect(
      sql(`${insert("key-1", "agenda:1")}; ${denied(insert("key-2", "agenda:1"), "23505")}`),
    ).toBe("ok");
    expect(
      sql(
        `${insert("key-1", "marcar:hash", "uncertain")}; ${denied(insert("key-2", "marcar:hash"), "23505")}`,
      ),
    ).toBe("ok");
    expect(
      sql(
        `${insert("key-1", "agenda:1", "confirmed")}; ${insert("key-2", "agenda:1")}; select 'ok';`,
      ),
    ).toBe("ok");
  });
});
