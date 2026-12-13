# AI Observer

Observabilidade de agentes de coding (Qwen Code, Claude Code, OpenCode, …) com
governança SDD: tokens/custo fatiados por **repo, milestone, feature, fase e task**.

```
CLI (qwen, alias → localhost:4317)
   │ OTLP/gRPC (export a cada 10s)
   ▼
sdd-proxy (4317) ── enriquece sdd.feature/phase/task/milestone a partir do
   │                estado do harness EM DISCO no momento do export
   ▼
otel-collector (interno 4317; direto 4327; HTTP 4318)
   │ transform: ai_agent ← service.name; renomeia *.token.usage → ai_agent.token.usage
   │ prometheus exporter: resource_constant_labels (sdd_*, llm_provider, ai_agent, …)
   ▼
Prometheus (9090, retenção 90d) ──▶ Grafana (3000, dashboard ai-observer-main)
```

## Serviços (docker compose)
| Serviço | Portas | Papel |
|---|---|---|
| `sdd-proxy` | **4317** (gRPC) | Proxy OTLP que reescreve os atributos SDD dinâmicos a cada batch |
| `otel-collector` | 4327→4317 (gRPC direto), 4318 (HTTP), 8889 (Prometheus) | Transform + export Prometheus |
| `prometheus` | 9090 | Scrape do collector (5s) |
| `grafana` | 3000 | Dashboard provisionado (`AI Governance`) |

Subir: `docker compose up -d --build`. O proxy roda em container e, sem esse mount, não
enxerga o disco do host — por isso monta `${REPOS_ROOT:-${HOME}/Projects}` em `/repos`
(read-only) para ler o estado do harness a cada export. Ajuste `REPOS_ROOT` se seus repos
vivem em outro lugar.

## Como o enriquecimento dinâmico funciona
- O CLI exporta métricas a cada **10s** com o Resource **congelado no launch** (limitação
  do SDK OTel — `/clear` não recarrega). O proxy recebe cada batch, lê
  `<repos>/<sdd.repo>/.harness/state/active.json` + `tasks.md` **no momento do export** e
  reescreve `sdd.feature`, `sdd.phase`, `sdd.task`, `sdd.milestone` antes de encaminhar.
  Resultado: mudar de fase/task na mesma sessão (ou `/clear`) reflete em ≤10s, sem reiniciar.
- `sdd.repo`, `llm.provider` e `service.name` passam intactos; batches sem `sdd.repo`
  (fora de repo harness) ou com `sdd.phase=pr-review` (override de launch) passam intactos.
- O mapeamento espelha o `cli.mjs` do harness: `specify→spec`, `design→design`, `plan→plan`,
  `implementation→execution`, `retro→retro`, `idle→ad-hoc`; task = primeiro `T##` pendente.
- Logs e traces recebidos nas portas gRPC passam pelo mesmo enriquecimento de Resource.

### Caveats
- **Troca de série no Prometheus**: quando os labels mudam no meio da sessão, o contador
  cumulativo vira uma série nova; o delta entre a última amostra antiga e a primeira nova
  (≤10s de tokens) não é contado por `increase()`. Atribuição na fronteira é aproximada.
- O proxy precisa estar rodando; se cair, o alias (4317) perde o destino — o collector
  direto continua acessível em 4327 (gRPC) / 4318 (HTTP).
- Sem o proxy, a disciplina continua sendo **relançar o CLI por task** (o harness regenera
  `.qwen/.env` no pre-commit; o novo processo carrega os atributos atualizados).

## Testes do proxy
```bash
cd proxy
npm install
node --test          # unitários: lens protobuf + derivação de contexto (11 testes)
node e2e-local.mjs   # integração: push gRPC real → collector rodando → scrape 8889
                     # (cria repo fixture temporário; prova rewrite + transição mid-stream)
```

## Configuração do lado do CLI (Qwen Code)
- Alias existente funciona sem mudança: `QWEN_TELEMETRY_ENABLED=true OTEL_SERVICE_NAME=qwen-code
  OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4317 QWEN_TELEMETRY_OTLP_PROTOCOL=grpc qwen`.
- Atributos SDD de launch: `<repo>/.qwen/.env` gerado por `node .harness/cli.mjs telemetry`
  (regenerado por `status`/`check`); defaults fora de repo em `~/.qwen/.env`.
- `llm.provider`: `telemetry.resourceAttributes` em `~/.qwen/settings.json` (mescla sobre o env).
- Claude Code: enablement/endpoint em `~/.claude/settings.json` (project settings não podem
  setar variáveis OTel de exporter); `OTEL_RESOURCE_ATTRIBUTES` pode ir no env de
  `.claude/settings.local.json`. Aponte o endpoint para 4317 (gRPC) ou 4318 (HTTP).
- OpenCode: `experimental.openTelemetry` + env OTel padrão, ou plugin
  `@devtheops/opencode-plugin-otel`.

## Dashboard
`grafana/provisioning/dashboards/ai-tokens-dashboard.json` (uid `ai-observer-main`):
variáveis agent/model/repo/milestone/feature/phase/task/provider (`allValue: ".*"` mantém
séries históricas sem labels SDD visíveis no All), painéis de cache hit, tokens por
tipo/modelo, por tool/sensor, **por fase SDD** e **por task**.