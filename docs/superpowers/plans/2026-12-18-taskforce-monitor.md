# Monitoramento de Spots Task Force — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Monitorar pedidos de Spot Task Force no Gmail, guardar cada rota no Redis com status de aceite e expor os registros em `GET /api/taskforce` autenticada, sem nunca enviar Task Force ao WhatsApp.

**Architecture:** Um pacote novo `taskforce/` concentra parser, classificação de respostas, repositório Redis, orquestração no Gmail e blueprint da API. O `monitor_leiloes.py` continua responsável pelos spots regulares, chama `processar_taskforce` em um `try/except` próprio e ganha uma guarda para ignorar linhas Task Force. O Redis existente recebe chaves `taskforce:*`; as chaves `spots:*` não mudam.

**Tech Stack:** Python 3.11+ (ambiente local 3.13), Flask, Flask-Login, Redis, BeautifulSoup4, Google API Python Client, pytest, fakeredis.

**Spec:** `docs/superpowers/specs/2026-12-18-taskforce-monitor-design.md`

## Global Constraints

- Task Force nunca pode chamar o envio de WhatsApp.
- Não alterar chaves `spots:*` existentes.
- Sem Postgres, MongoDB, container novo ou tela.
- Status permitidos: `aguardando_resposta`, `aceito`, `nao_aceito`.
- Prazo de resposta: 1 hora; acompanhamento de respostas atrasadas: 7 dias após o recebimento.
- Domínio aceito para resposta: `3zx.com.br`, exceto `operacao@3zx.com.br` e remetentes automáticos.
- PRL canônico: `PRL-<dígitos>`.
- Datas persistidas em ISO 8601 UTC.
- Testes não usam credenciais nem caixas de e-mail reais.
- Não tocar no `README.md` (já está excluído na árvore de trabalho do usuário).
- Comandos de teste usam `.\venv\Scripts\python.exe -m pytest`.

## Review Focus

1. Linha com `JIRA` vazia ou divergente do assunto: deve usar o PRL do assunto quando a célula estiver vazia, e o da célula quando houver conflito; sem PRL válido, descartar apenas a linha.
2. E-mail com tipos mistos ou linhas repetidas: somente linhas Task Force entram; linhas idênticas do mesmo PRL são unidas.
3. Respostas que não são aceite: citação, assinatura, chip de menção, remetente do alias ou domínio externo não podem marcar `aceito`.
4. Monitor fora do ar: pedidos do intervalo devem ser recuperados pelo checkpoint; resposta enviada antes do corte de 7 dias deve valer mesmo se descoberta depois.
5. Sobreposição com spots regulares: uma linha `Tipo de operação = Task Force` numa tabela de 6 colunas não pode ser salva como spot regular nem ir ao WhatsApp.

---

### Task 1: Parser de e-mail Task Force

**Files:**
- Create: `taskforce/__init__.py`
- Create: `taskforce/parser.py`
- Create: `tests/conftest.py`
- Test: `tests/test_taskforce_parser.py`

**Interfaces:**
- Consumes: nenhum.
- Produces:
  - `normalizar_chave(texto: str) -> str`
  - `canonical_prl(valor: str | None) -> str | None`
  - `parse_email_taskforce(assunto: str, html: str) -> list[dict]` — retorna `[{"prl": "PRL-5057", "rotas": [rota, ...]}]`; cada rota tem os campos normalizados (`rota`, `origem`, `destino`, `km_rota`, `data_coleta`, `horario_coleta`, `quantidade_viagens`, `perfil_veiculo`, `precisa_ajudantes`, `qtd_ajudantes`, `material`, `tipo_operacao`, `transportadora`, `valor_frete`, `solicitante`, `jira`) e `campos` (dict com cabeçalhos originais → valores). Sem `id` de rota.
  - `linha_e_task_force(cabecalhos: list[str], valores: list[str]) -> bool`

- [ ] **Step 1: Escrever os testes falhando do parser**

Em `tests/conftest.py`, criar helpers de HTML de e-mail:

```python
CABECALHOS_TASKFORCE = [
    "Origem", "Destino", "Rota", "KM da Rota (somente ida)", "Data da coleta",
    "Horário da coleta", "Quantidade de viagens", "Perfil do Veículo",
    "Precisa de ajudantes?", "Se Sim, Quantos?", "Material", "Tipo de operação",
    "Solicitante", "Transportadora", "R$ Frete", "JIRA",
]

def montar_tabela_html(cabecalhos, linhas):
    # retorna <table><tr><th>...</th></tr><tr><td>...</td></tr></table>
    ...
```

`tests/test_taskforce_parser.py` deve cobrir, no mínimo:

- `canonical_prl("PRL-5057") == "PRL-5057"`, `canonical_prl("PRL 5057") == "PRL-5057"`, `canonical_prl("sem codigo") is None`.
- Tabela do exemplo real (1 linha `Tipo de operação = Task Force`, JIRA `PRL-5057`, rota `LSP-126`) → um PRL `PRL-5057` com uma rota; `rota.origem == "SOC SP33"`, `rota.destino == "LSP-126"`, `rota.campos["JIRA"] == "PRL-5057"`, `rota.campos["R$ Frete"] == "Conforme tabela"`.
- Linha `Tipo de operação = Transferência de Insumos` → `[]`.
- E-mail com linha Task Force e linha de outro tipo → só a Task Force entra.
- Cabeçalhos em ordem diferente, com coluna extra e sem coluna opcional → mapeamento por nome continua correto.
- JIRA vazio e assunto com `PRL-5057` → usa `PRL-5057`; JIRA `PRL-5057` e assunto `PRL-9999` → vale `PRL-5057`; linha sem PRL no JIRA e assunto sem PRL → linha descartada.
- Duas linhas idênticas no mesmo PRL → uma rota; duas linhas de rotas diferentes → duas rotas; um e-mail com dois PRLs → dois grupos na ordem de aparição.
- `linha_e_task_force(["Origem", "Tipo de operação"], ["X", "Task Force"]) is True`; com `"Transferência de Insumos"` é `False`; sem a coluna é `False`.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_parser.py -v`
Expected: FAIL com `ModuleNotFoundError: No module named 'taskforce'` (ou import equivalente).

- [ ] **Step 3: Implementar `taskforce/__init__.py` e `taskforce/parser.py`**

Regras:
- `normalizar_chave`: NFKD, remover marcas combinantes, `casefold()`, trocar não-alfanuméricos por espaço, colapsar espaços.
- Aliases de cabeçalho normalizados: `origem`, `destino`, `rota`, `km da rota` / `km da rota somente ida` → `km_rota`, `data da coleta` → `data_coleta`, `horario da coleta` → `horario_coleta`, `quantidade de viagens` → `quantidade_viagens`, `perfil do veiculo` → `perfil_veiculo`, `precisa de ajudantes` → `precisa_ajudantes`, `se sim quantos` → `qtd_ajudantes`, `material`, `tipo de operacao`, `solicitante`, `transportadora`, `r frete` / `frete` / `valor do frete` → `valor_frete`, `jira` / `prl` → `jira`.
- Em cada `<table>`, achar a primeira linha de cabeçalho que tenha `tipo de operacao`; mapear índices. Para cada linha de dados, montar `campos` e os campos canônicos; manter só `normalizar_chave(tipo_operacao) == "task force"`.
- PRL: `canonical_prl(campos.get("jira")) or canonical_prl(assunto)`; sem PRL, ignorar a linha.
- Deduplicar por `tuple(sorted(campos.items()))` dentro de cada PRL; não usar `id` ainda.

- [ ] **Step 4: Rodar os testes do parser**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_parser.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/__init__.py taskforce/parser.py tests/conftest.py tests/test_taskforce_parser.py
git commit -m "feat: parse Task Force request emails"
```

---

### Task 2: Classificação de respostas e corpo Gmail

**Files:**
- Create: `taskforce/replies.py`
- Test: `tests/test_taskforce_replies.py`

**Interfaces:**
- Consumes: `normalizar_chave` de `taskforce.parser`.
- Produces:
  - `REMETENTE_IGNORADO = "operacao@3zx.com.br"`
  - `obter_cabecalho(msg: dict, nome: str) -> str`
  - `data_da_mensagem(msg: dict) -> datetime` (UTC, a partir de `internalDate` em ms)
  - `extrair_html_do_payload(payload: dict) -> str | None` (percorre multipart recursivamente; decodifica base64url com padding)
  - `analisar_resposta(msg: dict) -> dict | None` — retorna `{message_id, remetente, nome, recebido_em, trecho}` ou `None`.

- [ ] **Step 1: Escrever os testes falhando**

`tests/test_taskforce_replies.py` deve montar mensagens Gmail sintéticas (`payload` com headers `From` e partes `text/plain`/`text/html`) e cobrir:

- Resposta real: `From: Emmanuel Souza <emmanuel.souza@3zx.com.br>`, texto `OK, iremos atender. @Operação 3ZX` → retorna evidência com `remetente`, `nome`, `recebido_em` e `trecho`.
- Resposta em HTML com `<div class="gmail_quote">...</div>` e `<div class="gmail_signature">...</div>` → só o texto próprio conta; se só houver citação/assinatura, retorna `None`.
- Texto plano com citação `Em ... escreveu:` e linhas `>` → remove citação; `-- ` e conteúdo seguinte são assinatura.
- `From` do alias `operacao@3zx.com.br` → `None`; domínio externo `@shopee.com` → `None`; `no-reply@3zx.com.br` → `None`.
- Corpo só com `<a class="gmail_plusreply" href="mailto:Operacao@3zx.com.br">+Operação 3ZX</a>` → `None`.
- `labelIds` contendo `"DRAFT"` → `None`.
- Payload multipart aninhado com `text/html` em base64url sem padding → `extrair_html_do_payload` devolve o HTML correto.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_replies.py -v`
Expected: FAIL com `ModuleNotFoundError: No module named 'taskforce.replies'`.

- [ ] **Step 3: Implementar `taskforce/replies.py`**

Regras:
- `From` via `email.utils.parseaddr`; e-mail em minúsculas; domínio exato `3zx.com.br`; excluir `operacao@3zx.com.br` e local-part que comece com `no-reply`, `noreply`, `nao-responda`, `mailer-daemon`, `postmaster`.
- Preferir `text/plain`; se ausente, converter HTML em texto com BeautifulSoup após remover `.gmail_quote`, `blockquote`, `.gmail_signature`, `[data-smartmail="gmail_signature"]` e `a.gmail_plusreply`.
- Em texto plano, cortar em linha de assinatura (`--`/`-- `) e em marcadores de citação (`Em ... escreveu:`, `On ... wrote:`, `De:`/`From:` no início da linha, `-----Original Message-----`).
- `trecho` = primeiros 300 caracteres do texto próprio limpo.
- `data_da_mensagem`: `datetime.fromtimestamp(int(msg["internalDate"]) / 1000, tz=timezone.utc)`.

- [ ] **Step 4: Rodar os testes de respostas**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_replies.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/replies.py tests/test_taskforce_replies.py
git commit -m "feat: classify 3ZX replies in Task Force threads"
```

---

### Task 3: Repositório Redis dos Task Force

**Files:**
- Create: `taskforce/store.py`
- Test: `tests/test_taskforce_store.py`

**Interfaces:**
- Consumes: nenhum.
- Produces:
  - `TaskForceStore(redis_client)`
  - `email_avaliado(message_id) -> bool`, `marcar_email_avaliado(message_id) -> None`
  - `obter_ultimo_scan() -> datetime | None`, `salvar_ultimo_scan(quando: datetime) -> None`
  - `registrar_pedido(prl, thread_id, message_id, assunto, remetente, recebido_em, rotas, agora) -> dict`
  - `obter(prl) -> dict | None`, `salvar(doc: dict, agora: datetime) -> None`, `listar() -> list[dict]`

- [ ] **Step 1: Escrever os testes falhando**

Usar fixture `redis_client` em `tests/conftest.py` com `fakeredis.FakeRedis(decode_responses=True)` e um `agora` fixo UTC. Cobrir:

- `registrar_pedido` cria documento com `status == "aguardando_resposta"`, `prazo_resposta_em == recebido_em + 1h`, `monitorado_ate == recebido_em + 7 dias`, rota com `id == "PRL-5057-01"`, `threads` com a thread/mensagem inicial e `resposta is None`; `listar()` devolve o documento; `obter("PRL-5057")` devolve o mesmo.
- Registrar o mesmo PRL com outra rota na mesma thread → adiciona a rota como `PRL-5057-02`, não duplica a thread; registrar rota idêntica → não duplica.
- Registrar o mesmo PRL em outra thread → `threads` passa a ter duas entradas e `monitorado_ate` é estendido se a nova janela for maior; status `aceito` existente e `resposta` são preservados.
- `listar()` ordena pelo recebimento mais recente primeiro.
- `email_avaliado`/`marcar_email_avaliado` são idempotentes.
- `salvar_ultimo_scan`/`obter_ultimo_scan` preservam o instante UTC.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_store.py -v`
Expected: FAIL com `ModuleNotFoundError: No module named 'taskforce.store'`.

- [ ] **Step 3: Implementar `taskforce/store.py`**

Chaves: `taskforce:prl:<PRL>`, `taskforce:prls`, `taskforce:processed_emails`, `taskforce:ultimo_scan`. Usar `json.dumps(..., ensure_ascii=False)` e `datetime.fromisoformat`. `registrar_pedido` faz `GET`, mescla e grava com pipeline `SET` + `ZADD` (score = epoch de `recebido_em`); `salvar` atualiza `atualizado_em`. `listar` usa `ZREVRANGE 0 -1` e `MGET`. IDs de rota: próximo número após o maior sufixo existente (`PRL-01`, `PRL-02`, ...). Deduplicação de rota: `json.dumps(rota.get("campos", {}), sort_keys=True, ensure_ascii=False)`.

- [ ] **Step 4: Rodar os testes do store**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_store.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/store.py tests/test_taskforce_store.py tests/conftest.py
git commit -m "feat: persist Task Force requests in Redis"
```

---

### Task 4: Orquestração do monitor Task Force

**Files:**
- Create: `taskforce/monitor.py`
- Test: `tests/test_taskforce_monitor.py`

**Interfaces:**
- Consumes: `parse_email_taskforce` (Task 1), `analisar_resposta`, `extrair_html_do_payload`, `data_da_mensagem`, `obter_cabecalho` (Task 2), `TaskForceStore` (Task 3).
- Produces: `processar_taskforce(service, store, agora: datetime | None = None) -> dict`.

- [ ] **Step 1: Escrever os testes falhando com Gmail falso**

Criar em `tests/test_taskforce_monitor.py` um Gmail falso em memória que registre as queries de `messages().list` e responda `messages().get`, `threads().get(format="minimal"|"full")`. Cobrir:

- **Descoberta inicial:** sem checkpoint, a query contém `from:operacao@3zx.com.br`, `subject:"Transferência Spot"` e `after:` igual a `agora - 48h`; um e-mail Task Force vira PRL no store; um e-mail de `Transferência de Insumos` é marcado em `processed_emails` mas não vira registro; o checkpoint vira `agora`.
- **Catch-up:** com checkpoint antigo, a query usa `ultimo_scan - 5 min`; mensagens já em `processed_emails` não são reprocessadas.
- **Ciclo de status:** antes de 1h sem resposta → `aguardando_resposta`; depois de 1h sem resposta → `nao_aceito`; resposta do alias ou vazia não muda; resposta de pessoa `@3zx.com.br` → `aceito` com evidência. Resposta atrasada descoberta depois do corte, mas com `internalDate <= monitorado_ate` → `aceito`; depois da verificação final o PRL não consulta mais a thread.
- **Aceito é final:** PRL `aceito` não é mais verificado.
- **Sem WhatsApp:** com `monkeypatch` em `monitor_leiloes.envia_mensagem` e `monitor_leiloes.salvar_email_no_redis`, rodar `processar_taskforce` e afirmar que nenhum dos dois foi chamado.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_monitor.py -v`
Expected: FAIL com `ModuleNotFoundError: No module named 'taskforce.monitor'`.

- [ ] **Step 3: Implementar `taskforce/monitor.py`**

Fluxo:
1. `agora = agora or datetime.now(timezone.utc)`.
2. Base da busca = `ultimo_scan - 5 min` ou `agora - 48h`; query `from:operacao@3zx.com.br subject:"Transferência Spot" after:<epoch>`; paginar `messages.list(maxResults=100)`.
3. Para cada mensagem não avaliada: `messages.get(format="full")`; ignorar assunto `Re:`/`Fwd:`; extrair HTML; `parse_email_taskforce`; registrar cada PRL; só então `marcar_email_avaliado`. Erro de API interrompe a descoberta sem salvar o checkpoint.
4. Salvar checkpoint com o instante do início.
5. Avaliar PRLs não finais:
   - Pular `aceito` e PRLs com `verificacao_final_em`.
   - `aguardando_resposta`: verificar todo ciclo. `nao_aceito`: respeitar `proxima_verificacao_em` (30 min até 24h do recebimento; 6h depois). Se `agora >= monitorado_ate`, forçar verificação final.
   - Para cada thread: `threads.get(format="minimal")`; se todos os IDs já estão em `message_ids` ou `mensagens_avaliadas`, não buscar corpo. Se houver IDs novos, `threads.get(format="full")` e para cada mensagem nova fora de `message_ids`/`mensagens_avaliadas`: `analisar_resposta`; guardar mensagem como avaliada; considerar aceite só se `data_da_mensagem(msg) <= monitorado_ate`. Escolher a resposta válida mais antiga por `internalDate`.
   - Se achou resposta: `status="aceito"`, `resposta=evidência`, `proxima_verificacao_em=None`.
   - Senão: se `status == "aguardando_resposta"` e `agora >= prazo_resposta_em`, `status="nao_aceito"`. Se `agora >= monitorado_ate`, definir `verificacao_final_em`; senão, se `nao_aceito`, calcular próxima verificação.
   - Salvar documento.
6. Retornar `{"pedidos_avaliados": n, "prls_criados": n, "prls_verificados": n}`.

- [ ] **Step 4: Rodar os testes do monitor**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_monitor.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/monitor.py tests/test_taskforce_monitor.py
git commit -m "feat: monitor Task Force requests and replies"
```

---

### Task 5: API autenticada e registro no Flask

**Files:**
- Create: `taskforce/api.py`
- Modify: `app.py` (importar e registrar o blueprint após `redis_client`)
- Test: `tests/test_taskforce_api.py`

**Interfaces:**
- Consumes: `TaskForceStore` (Task 3), `canonical_prl`/`normalizar_chave` (Task 1).
- Produces: `criar_blueprint_taskforce(redis_client) -> flask.Blueprint` com rota `GET /api/taskforce`.

- [ ] **Step 1: Escrever os testes falhando**

Montar um Flask de teste com `LoginManager` e rotas `/login` e `/test-login`; registrar `criar_blueprint_taskforce(fake_redis)`. Cobrir:

- Sem login → redireciona para `/login` (302).
- Com login e dois PRLs (um aceito, um não aceito) → 200, `success is True`, `total == 2`, `resumo` com contagens, `items` em ordem do mais recente.
- Filtros: `status=aceito`, `prl=5057`, `rota=sp33` (case/acento insensível), `de`/`ate` no fuso `America/Sao_Paulo`, paginação `limit=1&offset=1`.
- Parâmetros inválidos: `status=foo`, `de=31-12-2026`, `limit=0`, `limit=201`, `offset=-1`, `de` maior que `ate` → 400 com `{success: false, error}`.
- `app.py` real registra a rota (importar `app` e conferir `/api/taskforce` em `url_map`).

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_api.py -v`
Expected: FAIL com `ModuleNotFoundError: No module named 'taskforce.api'`.

- [ ] **Step 3: Implementar `taskforce/api.py` e registrar em `app.py`**

- Blueprint sem `url_prefix`; rota `@bp.route("/api/taskforce", methods=["GET"])` com `@login_required`.
- Carregar todos os documentos uma vez; `resumo` sobre todos; depois aplicar filtros e paginação em Python.
- `prl`: usar `canonical_prl(valor)` e, se o valor for só dígitos, montar `PRL-<dígitos>`; comparar exato.
- `rota`: `normalizar_chave(termo)` deve estar contido em `normalizar_chave(rota/origem/destino)` de alguma rota do PRL.
- `de`/`ate`: converter `recebido_em` para `ZoneInfo("America/Sao_Paulo")` e comparar datas inclusivas.
- `app.py`: `from taskforce.api import criar_blueprint_taskforce` e `app.register_blueprint(criar_blueprint_taskforce(redis_client))`.

- [ ] **Step 4: Rodar os testes da API**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_api.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/api.py app.py tests/test_taskforce_api.py
git commit -m "feat: expose authenticated Task Force API"
```

---

### Task 6: Integração no monitor principal, guarda do fluxo regular e dependências de teste

**Files:**
- Modify: `monitor_leiloes.py`
- Create: `requirements-dev.txt`
- Test: `tests/test_monitor_leilao.py`

**Interfaces:**
- Consumes: `processar_taskforce` (Task 4), `linha_e_task_force` (Task 1).
- Produces: `extrair_dados_spot_leilao(html: str) -> dict | None` em `monitor_leiloes.py`, usado pelo loop regular.

- [ ] **Step 1: Escrever os testes falhando da guarda regular**

Em `tests/test_monitor_leilao.py`, montar HTMLs de tabela de 6 colunas:
- Tabela com cabeçalho incluindo `Tipo de operação` e linha `Task Force` → `extrair_dados_spot_leilao(html) is None`.
- Tabela regular de 6 colunas (nome, número, origem com `[HUB] ...`, destino com `[HUB] ...`, eta `dd-mm`, veículo) → retorna os seis campos com origem/destino extraídos após `]` e eta com `/`.
- Tabela sem coluna `Tipo de operação` e com 6 colunas → continua extraindo como antes.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_monitor_leilao.py -v`
Expected: FAIL com `ImportError`/`AttributeError` para `extrair_dados_spot_leilao`.

- [ ] **Step 3: Implementar a integração**

Em `monitor_leiloes.py`:
- Extrair a leitura da tabela de 6 células para `extrair_dados_spot_leilao(html)`; dentro dela, pegar cabeçalhos e valores da linha e retornar `None` se `linha_e_task_force(cabecalhos, valores)`.
- No loop, construir `service = build('gmail', 'v1', credentials=creds)` antes dos dois fluxos; chamar `processar_taskforce(service, taskforce_store)` em `try/except` próprio (HttpError 401/403 continua removendo `TOKEN_FILE`; erro genérico imprime traceback), antes do bloco regular; o bloco regular usa `extrair_dados_spot_leilao` e mantém o restante igual.
- Criar `taskforce_store = TaskForceStore(redis_client)` no módulo.
- Criar `requirements-dev.txt` com `-r requirements.txt`, `pytest` e `fakeredis`.

- [ ] **Step 4: Rodar toda a suíte**

Run: `.\venv\Scripts\python.exe -m pytest -v`
Expected: todos os testes PASS, sem warnings. Também rodar `.\venv\Scripts\python.exe -m py_compile app.py monitor_leiloes.py taskforce\*.py` (ou `python -m compileall -q taskforce app.py monitor_leiloes.py`).

- [ ] **Step 5: Commit**

```bash
git add monitor_leiloes.py requirements-dev.txt tests/test_monitor_leilao.py
git commit -m "feat: wire Task Force monitor into spots loop"
```

---

### Task 7: Verificação final e revisão

- [ ] **Step 1:** Rodar `git diff --stat HEAD~6..HEAD` e revisar o diff completo contra a spec.
- [ ] **Step 2:** Rodar `.\venv\Scripts\python.exe -m pytest -v` e confirmar suíte verde.
- [ ] **Step 3:** Subir um app Flask de teste com fakeredis? Não é necessário; o teste do blueprint cobre a rota e o teste de import de `app` cobre o registro. Opcionalmente rodar `.\venv\Scripts\python.exe -c "import app; print([r.rule for r in app.app.url_map.iter_rules() if 'taskforce' in r.rule])"` e confirmar `/api/taskforce`.
- [ ] **Step 4:** Conferir `git status --short` e garantir que `README.md` continua apenas como ` D README.md`, sem ter sido adicionado ou restaurado.
