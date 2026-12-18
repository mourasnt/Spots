# 3ZX Operations — Frontend e Dashboard Task Force — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesenhar o front Flask em uma aplicação operacional 3ZX (login, visão geral, dashboard analítico de Task Force e origens) e importar 90 dias de histórico Task Force do Gmail para alimentar o dashboard.

**Architecture:** Mantém Flask/Jinja com CSS/JS próprios e SVG (sem Node/CDN em runtime). Um backfill idempotente grava histórico no Redis existente; `/api/status` ganha dois campos aditivos; o frontend consome as APIs autenticadas existentes e calcula filtros/KPIs/gráficos no cliente com módulos JS puros testados via `node --test`.

**Tech Stack:** Python 3.11/Flask/Redis (já existentes), Jinja2, CSS custom properties, JavaScript ES modules, SVG, fontes WOFF2 locais, pytest/fakeredis, Node 24 apenas para testes JS.

**Spec:** `docs/superpowers/specs/2026-12-18-3zx-operations-dashboard-design.md`

## Global Constraints

- Direção visual aprovada: **Mesa de Despacho** — rail navy `#0C1236`, canvas `#F3F6FB`, ciano `#54B6E8`, navy `#1F2868`, tipografia Space Grotesk / IBM Plex Sans / IBM Plex Mono, assinatura “corredor” `ORIGEM ──▶ DESTINO`.
- Sem React/Vite, sem CDN em runtime, sem emojis, sem gradientes decorativos, sem `confirm()` nativo.
- Páginas: `/` (Visão geral), `/taskforce` (Análise Task Force), `/origens` (configuração), `/login`. APIs existentes preservadas; `/api/status` só ganha `taskforce_em_acompanhamento` e `taskforce_ultimo_scan`.
- Backfill: 90 dias, idempotente, não altera `taskforce:ultimo_scan`, não altera os 5 PRLs já existentes, só marca `taskforce:processed_emails` depois de tudo dar certo.
- Regras de aceite: mesmas do monitor (`@3zx.com.br` individual, sem alias/automático/vazio; janela 7 dias).
- Taxa de aceite (KPI e rota): `aceitos / (aceitos + não aceitos)`, `—` quando denominador zero; `aguardando_resposta` não entra no denominador.
- Testes de produção sem credenciais reais; dados ilustrativos nos testes JS.
- Não tocar no `README.md` (exclusão pré-existente do usuário).
- Logo: usar `static/img/logo-3zx.png` quando existir; manter fallback tipográfico 3ZX em selo até o arquivo estar disponível.
- Rodapé de testes Python: `.\venv\Scripts\python.exe -m pytest -q`; JS: `node --test tests/js/*.test.mjs`.

## Review Focus

1. Backfill interrompido no meio: nenhum e-mail novo pode ficar marcado como avaliado antes do sucesso completo, e o retry deve reprocessar e terminar sem duplicar rotas/PRLs.
2. Resposta histórica fora da janela de 7 dias não pode virar aceite; resposta dentro da janela deve virar aceite mesmo antiga.
3. Dashboard com período sem pedidos, filtro sem resultado, PRL sem resposta e período com poucos dados: KPIs/gráficos/tabela não podem quebrar nem exibir `NaN`/`Infinity`.
4. Páginas novas continuam protegidas por login; `/api/status` mantém todos os campos antigos e o dashboard não pode vazar dados em HTML sem autenticação.
5. Responsividade e acessibilidade: mobile 360–390px sem overflow, drawer/teclado/ESC/foco funcionando, status não dependem só de cor, contraste AA e `prefers-reduced-motion`.

---

### Task 1: Backfill histórico de 90 dias

**Files:**
- Create: `taskforce/backfill.py`
- Test: `tests/test_taskforce_backfill.py`

**Interfaces:**
- Consumes: `parse_email_taskforce`, `analisar_resposta`, `data_da_mensagem`, `extrair_html_do_payload`, `obter_cabecalho`, `TaskForceStore`.
- Produces:
  - `executar_backfill(service, store, dias=90, agora=None) -> dict` com chaves `emails_avaliados`, `prls_criados`, `aceitos`, `nao_aceitos`, `aguardando`.
  - CLI `python -m taskforce.backfill --dias 90`.

- [ ] **Step 1: Escrever testes falhando com Gmail falso e fakeredis**

Cobrir:
- Pedido antigo (fora de 7d) com resposta válida de pessoa `@3zx.com.br` dentro da janela → `aceito` com evidência `message_id` da resposta e `verificacao_final_em` não obrigatório.
- Pedido antigo sem resposta → `nao_aceito` com `verificacao_final_em` preenchido (não será mais verificado).
- Pedido recente (dentro de 1h) sem resposta → `aguardando_resposta`; pedido entre 1h e 7d sem resposta → `nao_aceito` sem `verificacao_final_em`.
- Resposta recebida depois de `monitorado_ate` não conta.
- E-mail com linhas mistas: só Task Force entra; e-mail sem Task Force é marcado como avaliado.
- PRL já existente cujo message_id já está em `taskforce:processed_emails` não é alterado (status, resposta e campos originais preservados).
- Falha simulada de Gmail no meio (ex.: ao buscar thread) levanta exceção e **nenhum** message_id novo fica em `taskforce:processed_emails`; rodar de novo sem falha conclui e deduplica.
- `taskforce:ultimo_scan` permanece inalterado.
- Resposta em thread com HTML citado/assinatura não conta; resposta vazia não conta.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_backfill.py -v`
Expected: FAIL `ModuleNotFoundError: No module named 'taskforce.backfill'`.

- [ ] **Step 3: Implementar `taskforce/backfill.py`**

Regras:
- Query Gmail: `from:operacao@3zx.com.br subject:"Transferência Spot" after:<epoch de agora - dias>` paginada com `maxResults=100`; ignorar assunto `Re:/Fwd:/Enc:/Res:`; usar `internalDate` como recebido_em.
- Pular message_ids já em `store.email_avaliado`. Guardar IDs avaliados em memória; não marcar durante o processo.
- Para pedidos novos, `parse_email_taskforce` e `store.registrar_pedido(...)`; acumular PRLs tocados (criados ou mesclados).
- Para cada thread única (`cache thread_id`), `threads.get(format="full")`; analisar mensagens cujo id não está em `message_ids` do pedido; chamar `analisar_resposta`; considerar só `internalDate <= monitorado_ate`; escolher a mais antiga.
- Se achou: `status="aceito"`, `resposta=evidencia`, `proxima_verificacao_em=None`, `ultima_verificacao_em=agora`.
- Senão: se `agora >= prazo_resposta_em` → `nao_aceito`; se `agora >= monitorado_ate` → `verificacao_final_em=agora`; caso contrário manter para o monitor.
- Atualizar `threads[].mensagens_avaliadas` para os IDs avaliados (evita refetch no monitor).
- Salvar cada doc tocado; **depois** marcar todos os IDs avaliados no run com `marcar_email_avaliado`.
- Logar resumo; CLI usar `build('gmail','v1', credentials=...)` com a mesma autenticação não interativa do monitor e `TaskForceStore(redis_client)`, imprimir JSON do resumo.

- [ ] **Step 4: Rodar testes do backfill**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_backfill.py -v`
Expected: todos PASS.

- [ ] **Step 5: Commit**

```bash
git add taskforce/backfill.py tests/test_taskforce_backfill.py
git commit -m "feat: backfill historical Task Force requests"
```

---

### Task 2: Rotas Flask, status aditivo e templates base

**Files:**
- Modify: `app.py`
- Modify: `tests/test_taskforce_api.py`
- Create: `tests/test_app_pages.py`
- Create: `templates/base.html` (estrutura mínima inicial; refinada na Task 3)
- Create: `templates/overview.html`, `templates/taskforce.html`, `templates/origens.html`, `templates/login.html` (substituídos/refinados nas Tasks 3–6)

**Interfaces:**
- Consumes: `load_origens`, `save_origens`, `TaskForceStore`, `criar_blueprint_taskforce`.
- Produces:
  - Rotas `overview` (`/`), `taskforce_dashboard` (`/taskforce`), `origens` (`/origens`, GET/POST), `login`, `logout`.
  - `api_status()` retorna campos antigos + `taskforce_em_acompanhamento: int` + `taskforce_ultimo_scan: str|None`.
  - Helper `_contar_taskforce_em_acompanhamento(store) -> int` em `app.py`.

- [ ] **Step 1: Escrever testes falhando**

`tests/test_app_pages.py`:
- `/`, `/taskforce`, `/origens` sem login → 302 para `/login`; login válido redireciona para `/` (não mais para config).
- Com login: GET `/`, `/taskforce`, `/origens` → 200 e contêm marcadores estruturais (`Visão geral`, `Task Force`, `Origens`).
- POST `/origens` com `csrf_token` e lista de origens salva no Redis (usar app real? substituir redis via fixture/monkeypatch ou exercitar `save_origens` com fakeredis; testar pela função helper se necessário); GET `/origens` mostra origens.
- `api_status` com fakeredis: campos antigos presentes e `taskforce_em_acompanhamento` conta `aguardando_resposta` + `nao_aceito` sem `verificacao_final_em`, ignorando `aceito` e finalizados; `taskforce_ultimo_scan` reflete valor salvo/nulo.
- Atualizar teste `test_app_real_registra_rota_taskforce` para também conferir `/`, `/taskforce`, `/origens`.

`tests/test_taskforce_api.py`:
- Estender teste de status (novo) para garantir que `success`, `database`, `redis_connected`, `origens_count`, `emails_processed`, `user` continuam.

- [ ] **Step 2: Rodar e ver falhar**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py tests/test_taskforce_api.py -q`
Expected: FAIL rotas `/taskforce` e `/origens` inexistentes e campos novos ausentes.

- [ ] **Step 3: Implementar rotas e status em `app.py`**

- Renomear view `config_origens` para `origens`, rota `/origens` (GET/POST), mantendo `load_origens`/`save_origens` e flashes.
- `overview()` rota `/` `@login_required` renderiza `overview.html`; `taskforce_dashboard()` rota `/taskforce` renderiza `taskforce.html`.
- `login` autenticado e pós-login redirecionam para `url_for('overview')`; `register_blueprint` continua.
- `api_status`:
  - carregar `TaskForceStore(redis_client)`;
  - `taskforce_em_acompanhamento = sum(1 for d in docs if d.status == 'aguardando_resposta' or (d.status == 'nao_aceito' and not d.get('verificacao_final_em')))`;
  - `taskforce_ultimo_scan = store.obter_ultimo_scan(); iso = ultimo.isoformat() if ultimo else None`;
  - incluir no JSON sem remover campos atuais.
- Criar templates mínimos com blocos Jinja para os testes passarem (serão substituídos nas próximas tasks). Preservar `templates/login.html` funcional (campos `username`, `password`, `csrf_token`) até a Task 3.

- [ ] **Step 4: Rodar testes**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py tests/test_taskforce_api.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add app.py templates tests/test_app_pages.py tests/test_taskforce_api.py
git commit -m "feat: add dashboard routes and Task Force status fields"
```

---

### Task 3: Design system, shell 3ZX, login e assets locais

**Files:**
- Create: `static/css/app.css`
- Create: `static/js/core.js`
- Create: `static/img/logo-3zx.png` (quando o usuário salvar) ou fallback `static/img/logo-3zx-fallback.svg`
- Create: `static/fonts/*.woff2` + licenças OFL
- Create/rewrite: `templates/base.html`, `templates/login.html`
- Modify: `app.py` se necessário para expor `logo_disponivel`/rota inicial
- Test: `tests/test_app_pages.py` (asserts de CSS/tema e login)

**Interfaces:**
- Consumes: rotas da Task 2, `url_for`, CSRF.
- Produces:
  - CSS tokens (`--navy-950`, `--navy-800`, `--cyan-400`, `--ice-50`, `--surface`, `--ink`, `--muted`, `--line`, status colors), `@font-face` locais, componentes `.app-shell`, `.rail`, `.topbar`, `.page`, `.btn`, `.field`, `.status-pill`, `.corridor`, `.metric`, `.panel`, `.drawer`.
  - `core.js`: `window.TFUI = { escapeHtml, formatDateTimeSP, openDrawer, closeDrawer, showToast, copyText }` (sem dependências).
  - Shell Jinja: bloco `{% block shell_title %}`, `{% block content %}`, `{% block scripts %}`; sidebar com logo/selo, links `Visão geral`, `Task Force`, `Origens`, estado do monitor (`/api/status`), usuário e `Sair`; topbar mobile com botão de menu; skip link.

- [ ] **Step 1: Baixar e validar fontes locais**

Baixar WOFF2 latin de Space Grotesk (500/600/700), IBM Plex Sans (400/500/600), IBM Plex Mono (500/600) de fonte oficial/Fontsource; salvar em `static/fonts/` com nomes estáveis; incluir textos OFL em `static/fonts/LICENSES.txt`. Verificar que abrem (tamanho > 5KB e magic `wOF2`). Se a rede falhar, registrar fallback system-ui e seguir sem bloquear.

- [ ] **Step 2: Implementar CSS base e shell**

- `app.css`: reset modesto, tipografia, foco visível, layout rail/topbar/conteúdo, menu mobile, login split, botões, inputs, badges de status, corredor, painéis, toasts, drawer, skeleton, tabela, paginação, media queries (1100px, 760px, 480px) e `prefers-reduced-motion`.
- `base.html`: `<html lang="pt-br">`, meta viewport, favicon (logo/fallback), `app.css`, skip link, rail navy com logo em selo branco (imagem `logo-3zx.png` se existir; fallback SVG/texto `3ZX`), nav com `aria-current`, botão mobile, topbar com título da página e bloco de usuário, `{% block content %}`, toast region, scripts `core.js` + bloco de scripts.
- `core.js`: menu mobile, drawer (abrir/fechar, ESC, backdrop, foco), `showToast` com `role=status`, helper de data SP e escape; sem inline handlers.
- `login.html`: layout dividido com painel navy, logo/selo, frase “Operação Shopee em um só lugar”, fio-corredor ciano, chips de contexto e formulário branco com labels, CSRF, mostrar/ocultar senha, erros flash, botão `Entrar`; responsivo.
- `app.py`: injetar `logo_disponivel = os.path.exists(os.path.join(app.static_folder,'img','logo-3zx.png'))` em `context_processor` (ou equivalente) para alternar logo/fallback sem erro.

- [ ] **Step 3: Rodar testes e checagem de render**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: PASS.
Verificar manualmente com servidor local/test client que `/login` contém CSS/fontes e o formulário, e que o shell autenticado tem links e logo/fallback; sem recurso externo (`http` em `<link>/<script>`).

- [ ] **Step 4: Commit**

```bash
git add static templates app.py tests/test_app_pages.py
git commit -m "feat: add 3ZX design system, app shell and new login"
```

---

### Task 4: Núcleo analítico JS e dashboard Task Force

**Files:**
- Create: `static/js/taskforce-core.js`
- Create: `tests/js/taskforce-core.test.mjs`
- Rewrite: `templates/taskforce.html`
- Create: `static/js/taskforce.js`
- Modify: `static/css/app.css`
- Modify: `tests/test_app_pages.py` (asserts do template)

**Interfaces:**
- Consumes: `GET /api/taskforce?limit=200&offset=...`, `window.TFUI`.
- Produces:
  - `taskforce-core.js` (ES module + `window.TFCore` quando em browser):
    - `filtrarPedidos(docs, filtros)` — filtros `{status, de, ate, q, prl}`; período em America/Sao_Paulo; busca em prl/rotas/remetente/trecho.
    - `resumir(docs)` → `{total, aceitos, naoAceitos, aguardando, taxaAceite|null, tempoMedioRespostaMs|null}`.
    - `agruparSerie(docs, granularidade)` → pontos `{chave, rotulo, aceito, naoAceito, aguardando}` (dia/semana, America/Sao_Paulo).
    - `rankingRotas(docs, limite=8)` → `[{rota, total, aceitos, naoAceitos, taxaAceite|null}]`.
    - `matrizRitmo(docs)` → 7×6 contagens por dia da semana × faixa de 4h (SP).
    - `paraCsv(docs)` — cabeçalhos PT-BR, escaping RFC 4180, BOM opcional.
    - `compararPeriodoAnterior(docs, dias)` → variação de total e taxa vs período anterior (base zero ⇒ `null`).
  - `taskforce.js`: carregar todas as páginas, estado de filtros/URL, render de KPIs, 4 gráficos SVG, tabela ordenável/paginada, CSV, busca, drawer de detalhe; estados loading/erro/vazio; recalcular tudo no cliente.

- [ ] **Step 1: Escrever testes Node falhando para `taskforce-core.js`**

`tests/js/taskforce-core.test.mjs` (usar `node:test` e `node:assert/strict`; dados sintéticos com docs dos exemplos, status variados, datas em SP, rotas repetidas, respostas):
- `resumir([])` → `{total:0, aceitos:0, naoAceitos:0, aguardando:0, taxaAceite:null, tempoMedioRespostaMs:null}`.
- Taxa `aceitos/(aceitos+naoAceitos)` ignora `aguardando`; tempo médio só de aceitos com `resposta.recebido_em`.
- Filtros: status, período `de`/`ate` inclusivo no fuso SP, busca sem caixa/acento, prl normalizado (`5057`/`prl-5057`).
- Série diária/semanal preenche intervalos vazios? Definir: retornar só buckets com dados para série (gráfico lida com lacunas) e agrupar semana ISO/SP; testar virada de dia UTC→SP.
- `rankingRotas` deduplica por `rota` (não por origem/destino), taxa `null` quando só aguardando; ordena por total desc e desempata por nome.
- Heatmap: soma 42 células mesmo sem dados; índice correto por dia/hora SP.
- CSV: escapa aspas/vírgulas/quebras, cabeçalhos corretos, uma linha por PRL x rota ou por PRL? Definir uma linha por rota; teste com 2 rotas gera 2 linhas.
- Comparação período anterior: retorna `null` quando base zero; calcula variação percentual correta.

Run: `node --test tests/js/taskforce-core.test.mjs`
Expected: FAIL por módulo não existir.

- [ ] **Step 2: Implementar `taskforce-core.js` até os testes passarem**

Run: `node --test tests/js/taskforce-core.test.mjs`
Expected: PASS.

- [ ] **Step 3: Implementar `templates/taskforce.html`, `taskforce.js` e estilos**

Template:
- Cabeçalho da página, barra de filtros (presets 7/30/90/Tudo, inputs `De`/`Até`, status segmentado, busca, limpar, contagem, `Exportar CSV`), KPIs, grid de gráficos com containers e legendas, tabela paginada, estado vazio/erro/carregando e drawer `<aside role="dialog" aria-modal="true">` oculto.
- Incluir `<script type="module" src="{{ url_for('static', filename='js/taskforce.js') }}">` ou defer equivalente; CSRF não é necessário para GETs.
- Labels/aria; tabelas de fallback acessíveis para gráficos; tooltip customizado via elemento flutuante com `aria-hidden`/texto.

JS:
- `carregarTodos()` pagina `limit=200` até `offset >= total`; atualiza URL via `history.replaceState`.
- Render SVG: barras empilhadas responsivas com `viewBox`, eixo Y “bonito”, grid; donut com stroke-dasharray ou arcos; ranking em barras HTML/CSS; heatmap em grid; tabela e paginação; drawer com evidência/campos.
- Filtros disparam render imediato; `?prl=` abre drawer ao carregar; erro de fetch mostra bloco com retry; `Atualizar` refaz fetch; suporte teclado/aria-sort.
- CSS extra: toolbar, KPI band, charts, ranking, heatmap, data table, drawer, badge, skeleton.

- [ ] **Step 4: Rodar testes e smoke de template**

Run: `node --test tests/js/*.test.mjs` e `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: PASS; `/taskforce` autenticado contém `id="kpi-band"`, `id="chart-evolution"`, `id="orders-table"`, `id="order-drawer"` e referência a `taskforce-core.js`/`taskforce.js`.

- [ ] **Step 5: Commit**

```bash
git add static/js/taskforce-core.js tests/js/taskforce-core.test.mjs static/js/taskforce.js templates/taskforce.html static/css/app.css tests/test_app_pages.py
git commit -m "feat: build Task Force analytics dashboard"
```

---

### Task 5: Visão geral (`/`)

**Files:**
- Rewrite: `templates/overview.html`
- Create: `static/js/overview.js`
- Modify: `static/css/app.css`
- Test: `tests/test_app_pages.py`

**Interfaces:**
- Consumes: `taskforce-core.js` (`filtrarPedidos`, `resumir`), `/api/taskforce`, `/api/status`, `window.TFUI`.
- Produces: página de resumo operacional; links para `/taskforce` e abertura via `/taskforce?prl=...`.

- [ ] **Step 1: Atualizar testes falhando do template**

`test_app_pages.py`: `/` autenticado contém `id="overview-kpis"`, `id="recent-orders"`, `id="monitor-panel"`, `overview.js`; sem login continua 302.

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: FAIL pelos marcadores ainda não existirem.

- [ ] **Step 2: Implementar template, JS e CSS**

- Template com cabeçalho, botão Atualizar, faixa de 4 KPIs (Pedidos Task Force, Taxa de aceite, Aguardando resposta, Último pedido recebido), duas colunas: últimos 6 pedidos (PRL, corredor(es), status, recebido em; link para `/taskforce?prl=`) e painel “Monitor e dados” (Redis conectado, origens configuradas, spots regulares processados, Task Force em acompanhamento, último scan formatado em SP, link para análise completa).
- `overview.js` carrega `/api/taskforce` (paginado via helper) e `/api/status` em paralelo; renderiza KPIs/tabela/painel com skeletons, erro com retry, vazios. Cores/semântica de status com rótulo, datas em SP via `TFUI`.
- CSS de overview (grid duas colunas, linhas de atividade, painel de saúde com pares label/valor, link).

- [ ] **Step 3: Rodar testes**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: PASS. Conferir que a página não contém chamadas a domínios externos.

- [ ] **Step 4: Commit**

```bash
git add templates/overview.html static/js/overview.js static/css/app.css tests/test_app_pages.py
git commit -m "feat: add operational overview page"
```

---

### Task 6: Origens repaginada

**Files:**
- Rewrite: `templates/origens.html` (ou renomear `config.html` e remover referência)
- Create: `static/js/origens.js`
- Modify: `static/css/app.css`
- Modify: `app.py` (passar `origens`; flashes)
- Test: `tests/test_app_pages.py`

**Interfaces:**
- Consumes: `POST /origens` com `csrf_token`, campo `origens` (linhas); `url_for('origens')`.
- Produces: UI de busca/adição/remoção com desfazer/salvar e estados.

- [ ] **Step 1: Atualizar testes falhando**

`test_app_pages.py`:
- GET `/origens` autenticado contém `id="origens-app"`, input `#nova-origem`, lista, botão `#salvar-origens` com `disabled` inicial e token CSRF.
- POST `/origens` com origens cria/atualiza lista via monkeypatch ou fixture e redireciona com flash de sucesso; formulário antigo compatível (campo `origens` com linhas, campo `csrf_token`).
- Origem duplicada/vazia continua sendo filtrada por `save_origens`.

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: FAIL pelos novos marcadores.

- [ ] **Step 2: Implementar template, JS e CSS**

- Template: cabeçalho com contador e botão salvar (disabled quando sujo; Chip “Alterações não salvas”), formulário de adicionar, busca, lista, empty state, toast region, form hidden POST `/origens` com CSRF e `origens` preenchido antes de enviar.
- `origens.js`: estado local inicial vindo de `window.ORIGENS_INICIAIS` (JSON no template); `addOrigem` valida vazio/duplicado e mostra mensagem inline + aria-live; `remover` remove imediatamente e mostra toast com `Desfazer` por 5s; busca sem caixa/acento; dirty state/marcação; submit bloqueia duplo clique; atalhos Enter adiciona; Escape limpa busca; sem `confirm()`.
- CSS de origens: toolbar, lista em linhas com numeração mono, ações, undo/toast, foco.

- [ ] **Step 3: Rodar testes**

Run: `.\venv\Scripts\python.exe -m pytest tests/test_app_pages.py -q`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add templates/origens.html static/js/origens.js static/css/app.css app.py tests/test_app_pages.py
git commit -m "feat: redesign origins configuration page"
```

---

### Task 7: Backfill real, verificação visual e deploy

**Files:**
- Modify (se necessário): `static/*`, `templates/*`, `app.py`, `taskforce/*`
- Test: suíte completa + Node + verificação no navegador

**Interfaces:**
- Consumes: tudo das Tasks 1–6.
- Produces: dados históricos de 90 dias no Redis, containers atualizados e evidência de QA visual/responsivo.

- [ ] **Step 1: Rodar suíte completa antes do backfill**

Run: `.\venv\Scripts\python.exe -m pytest -q` e `node --test tests/js/*.test.mjs`
Expected: PASS.

- [ ] **Step 2: Backfill real de 90 dias**

- Parar `spots_monitor`; rodar `docker compose run --rm spots_monitor python -m taskforce.backfill --dias 90` (com imagem nova; primeiro rebuild `docker compose build`).
- Conferir resumo (emails avaliados, PRLs criados/atualizados, aceitos/não aceitos/aguardando) e inspecionar amostras no Redis; confirmar `taskforce:ultimo_scan` inalterado e os 5 PRLs antigos preservados.
- Reiniciar `spots_monitor` e acompanhar um ciclo (`Task Force` e fluxo regular) sem erros de parse.

- [ ] **Step 3: Rebuild + recriar web/monitor**

Run: `docker compose build`, `docker compose up -d --no-build --force-recreate spots_web spots_monitor`, checar `docker compose ps -a`.

- [ ] **Step 4: QA visual com navegador real**

- Abrir `http://localhost:1136/login` (desktop ~1440px e mobile ~390px); validar login, redirecionamento para `/`, e navegação shell/rail/menu mobile.
- Em `/`: conferir KPIs, últimos pedidos e painel de saúde; clicar em pedido e abrir no Task Force.
- Em `/taskforce`: conferir filtros (período, status, datas, busca, limpar), KPIs (incluindo `—` onde aplicável), 4 gráficos, tabela/ordenação/paginação, CSV, drawer (mouse + teclado + Esc + foco). Testar estado vazio filtrando por status sem resultados e recarregar URL com `?prl=PRL-5057`.
- Em `/origens`: adicionar, duplicar, remover/desfazer, salvar e conferir persistência/recarregamento; testar busca.
- Capturar screenshots desktop/mobile e revisar hierarquia/contraste/overflow; corrigir problemas materiais em um passe e revalidar.

- [ ] **Step 5: Rodar suíte final e registrar**

Run: `.\venv\Scripts\python.exe -m pytest -q` e `node --test tests/js/*.test.mjs`
Expected: todos PASS. Atualizar o ledger de execução; revisão final independente do diff; corrigir achados Critical/Important com teste.

- [ ] **Step 6: Commit final (se houver correções do QA)**

```bash
git add <arquivos corrigidos>
git commit -m "fix: polish dashboard visual QA issues"
```
