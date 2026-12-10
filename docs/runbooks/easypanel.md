# Runbook — DeskcommCRM no Easypanel

> Cenário: VPS com **Easypanel** instalado. O Traefik dele já ocupa as portas
> 80 e 443 e emite o HTTPS de tudo que o painel hospeda. O compose de produção
> sobe um Caddy nas mesmas portas, então este runbook liga o CRM **atrás do
> Traefik do Easypanel**, sem Caddy.
>
> ⚠️ **Estado desta receita: escrita, não testada num Easypanel real.** O que vem
> do repositório (nomes de variável, serviços, portas) foi lido nos arquivos. O
> que vem do painel (nomes de abas, comportamento do `include`) vem de
> conhecimento do produto e precisa ser conferido na sua versão. A seção
> "O que conferir no primeiro deploy" lista o que provar.

---

## O que sobe

| Serviço | Papel | Porta interna |
|---|---|---|
| `app` | o CRM (Next.js) — **único exposto**, pelo domínio | 3000 |
| `worker` | agente de IA 24/7 e fila de eventos | 8787 (healthz) |
| `scheduler` | crond chamando as rotas de cron do `app` | — |
| `waha` | WhatsApp (engine NOWEB) | 3000 |
| `redis` + `srh` | rate limit e debounce (efêmero) | 6379 / 80 |

O **Supabase não está neste compose.** É o banco, a autenticação e o storage, e
fica fora: na nuvem (supabase.com) ou self-hosted.

---

## Arquivos do repositório que fazem isto funcionar

| Arquivo | Para que serve |
|---|---|
| `docker-compose.easypanel.yml` | o arquivo que o Easypanel aponta; só faz `include` dos dois abaixo |
| `docker-compose.prod.yml` | a stack de produção de sempre |
| `docker-compose.easypanel-sem-caddy.yml` | coloca o `caddy` num profile que nunca liga |

Nada roda na sua máquina: o painel executa o compose.

---

## Passo 1 — Supabase

1. Crie o projeto (nuvem) ou suba o seu.
2. Aplique **`supabase/baseline.sql`** (e **não** as `migrations/`: a cadeia não
   sobe do zero). Guia: `docs/runbooks/banco-externo-do-leigo.md` e
   `docs/runbooks/rodar-sql-na-vps.md`.
3. Crie o primeiro dono com `scripts/bootstrap-owner.ts` (é o que o `install.sh`
   faz). Sem esse passo o CRM abre a tela de login e **ninguém consegue entrar**.
4. Anote: URL do projeto, `anon key`, `service_role key` e a `SUPABASE_DB_URL`.

---

## Passo 2 — Criar o serviço no Easypanel

1. **Create Service → Compose**.
2. Fonte: **Git**, apontando para o seu repositório, ramo `main`.
3. **Compose file:** `docker-compose.easypanel.yml`.
4. **Não faça o deploy ainda** — falta o ambiente.

---

## Passo 3 — Variáveis de ambiente

Na aba **Environment** do serviço (o compose lê um `.env` na pasta do projeto, e
o painel o escreve a partir dessa aba). Os segredos você gera à mão; o
`install.sh` faria isso por você.

Gerar (no seu computador, com `openssl`):

```bash
openssl rand -hex 32   # rode uma vez para cada segredo abaixo
```

| Variável | Valor |
|---|---|
| `DOMAIN` | o domínio público, sem `https://` (ex.: `crm.suaempresa.com`) |
| `ACME_EMAIL` | seu e-mail (o compose exige a chave, embora sem Caddy ela não seja usada) |
| `NEXT_PUBLIC_APP_URL` | `https://` + o domínio |
| `NEXT_PUBLIC_SUPABASE_URL` / `NEXT_PUBLIC_SUPABASE_ANON_KEY` / `SUPABASE_SERVICE_ROLE_KEY` | do Passo 1 |
| `SUPABASE_DB_URL` | do Passo 1 (use o **pooler**, se for Supabase na nuvem) |
| `INTERNAL_SECRET` | um segredo de 32 bytes |
| `SRH_TOKEN` | um segredo de 32 bytes |
| `UPSTASH_REDIS_REST_URL` | `http://srh:80` |
| `UPSTASH_REDIS_REST_TOKEN` | **o mesmo valor** de `SRH_TOKEN` |
| `WAHA_API_KEY` | um segredo de 32 bytes (texto puro; o app envia este) |
| `WAHA_API_KEY_SHA512` | o SHA-512 hex do `WAHA_API_KEY`: `printf '%s' "$WAHA_API_KEY" \| openssl dgst -sha512 -hex` |
| `WAHA_HMAC_SECRET` | um segredo de 32 bytes |
| `WAHA_API_BASE_URL` | `http://waha:3000` |
| `AI_GATEWAY_API_KEY` | a chave do Vercel AI Gateway (ou o provedor que você usa) |

A lista completa, com explicações e os opcionais, está em `.env.example`.

---

## Passo 4 — Domínio

Aba **Domains** do serviço:

- Domínio: o seu.
- Serviço: **`app`**.
- Porta: **3000**.
- HTTPS: ligado (certificado Let's Encrypt pelo Traefik do painel).

O DNS do domínio (registro A) precisa apontar para o IP da VPS **antes**; se usar
Cloudflare, deixe o proxy desligado até o certificado sair.

---

## Passo 5 — Deploy e verificação

Faça o **Deploy**. Depois, confirme pelo navegador ou:

```bash
curl -s -o /dev/null -w '%{http_code}\n' https://SEU_DOMINIO/       # 200
curl -s -o /dev/null -w '%{http_code}\n' https://SEU_DOMINIO/app    # 307
```

O `200` sozinho não prova que é o app; o `307` em `/app` (redireciona para o
login) é o sinal específico. Um `404 page not found` quer dizer que o domínio não
foi ligado ao serviço `app` na aba Domains.

---

## O que conferir no primeiro deploy

Estes pontos são os que **não foram provados** por quem escreveu o runbook:

1. **`include` aceito?** O arquivo `docker-compose.easypanel.yml` usa `include`
   (Compose ≥ 2.20). Se o painel recusar, use a alternativa abaixo.
2. **O `caddy` não subiu?** A aba de serviços do painel não deve listar `caddy`.
3. **Webhook global do WAHA.** O Traefik do kit bloqueia
   `/api/v1/webhooks/waha` na borda; aqui não há essa regra. O compose afirma
   que a rota só atende a rede interna — **confirme** que
   `https://SEU_DOMINIO/api/v1/webhooks/waha` recusa a chamada de fora.
4. **Volume do WAHA.** `waha-data` guarda os números pareados; sem persistência
   é preciso ler o QR de novo a cada deploy. Confirme que o volume sobrevive ao
   redeploy e entre-o no backup.
5. **Imagens do GHCR.** O compose puxa `ghcr.io/melgarafael/deskcommcrm:stable` e
   as do worker e do scheduler. Se o pull falhar, o painel mostra o erro de
   registro no log do deploy.
6. **Memória.** O WAHA chega a ~900 MiB. Os tetos (`APP_MEM_LIMIT`,
   `WAHA_MEM_LIMIT`…) se ajustam pelo ambiente; numa VPS com menos de 4 GB, fica
   apertado.

### Alternativa se o painel recusar `include`

Cole no campo de conteúdo do compose do painel o conteúdo de
`docker-compose.prod.yml` e acrescente, no fim, o bloco:

```yaml
services:
  caddy:
    profiles: ["caddy-nao-usado-com-proxy-externo"]
```

Fica um arquivo só, mas **perde a atualização automática** do compose: a cada
release você cola de novo.

---

## Atualizar

Não há `update.sh` aqui. Atualizar é:

1. Trocar a tag da imagem no ambiente (`APP_IMAGE`, `WORKER_IMAGE`,
   `SCHEDULER_IMAGE`) ou, sem fixar, fazer **Deploy** de novo (o padrão é
   `:stable` com `pull_policy: always`).
2. Aplicar as migrations novas no banco — **à parte**, pois o `update.sh` é quem
   fazia isso no kit.

---

## Marca própria

Nome, logo e cor se trocam em `/admin/marca`, sem reiniciar. `APP_NAME` no
ambiente é só a semente.
