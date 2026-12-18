# 3ZX Operations — Redesign do Front e Dashboard Task Force

## Intent

Transformar o painel atual (Login e Configuração de Origens, com CSS inline e sem navegação) em uma aplicação operacional coesa da 3ZX e dar visibilidade analítica aos pedidos **Spot Task Force**: volume, taxa de aceite, rotas, tempo de resposta e evidências de cada resposta.

O dashboard precisa permitir que a operação responda, sem abrir e-mails um por um: quantos pedidos chegaram no período, quantos foram aceitos, quais rotas concentram demanda e quais pedidos ainda dependem de ação.

## Goals

- Criar uma identidade visual própria, ancorada no logo 3ZX (navy + ciano), em toda a aplicação: login, shell de navegação, visão geral, análise Task Force e origens.
- Criar o dashboard analítico de **Task Force** com filtros, gráficos, tabela e painel de detalhe.
- Importar **90 dias** de histórico de pedidos e respostas do Gmail para o Redis, para que o dashboard tenha dados reais.
- Melhorar a página de origens: busca, edição mais clara, estado de alterações não salvas, remoção com desfazer e feedback acessível.
- Manter comportamento e APIs existentes, acessibilidade e responsividade; sem build/Node nem CDN em runtime.

## Non-goals

- Analisar spots regulares em gráficos (a visão geral apenas mostra contagem/estado do sistema).
- Alterar as regras de aceite, o monitor do Gmail ou o envio ao WhatsApp.
- Criar login multiusuário/permissões; continua o login único existente.
- Enviar e-mails ou editar status manualmente pelo dashboard; tudo é somente leitura no Task Force.
- Editar rotas ativas da planilha pelo painel.

## Current State

- `app.py`: Flask com login por sessão/Flask-Login, CSRF, rotas `/login`, `/logout`, `/` (configuração de origens), APIs `/api/origens`, `/api/status`, `/api/taskforce`.
- `templates/login.html` e `templates/config.html`: CSS inline, emojis, layout estreito e sem shell/navegação.
- `GET /api/taskforce`: lista paginada (máx. 200) de documentos de PRL com `prl`, `status`, `recebido_em`, `prazo_resposta_em`, `monitorado_ate`, `threads`, `rotas[]` (campos normalizados + `campos` brutos) e `resposta`.
- Dados atuais: 5 PRLs dos últimos 7 dias, todos `nao_aceito`; backfill de 90 dias ainda não executado.
- Logo 3ZX: PNG fornecido pelo usuário; será salvo em `static/img/logo-3zx.png`. No rail navy, o logo original fica sobre um selo branco para preservar as cores.

## Approaches Considerados (frontend)

1. **Flask + Jinja + design system próprio + gráficos SVG em JS puro — escolhido**
   - Sem build, sem Node, sem CDN; entra na mesma imagem Docker.
   - Permite composição e gráficos sob medida (corredores, heatmap, barras empilhadas, donut).
   - Custo: mais código próprio de SVG/interação e acessibilidade para manter.
2. Flask + biblioteca de gráficos vendorizada (Chart.js/ECharts)
   - Gráficos prontos, mas adiciona arquivo JS grande e menos controle sobre o desenho.
3. SPA React/Vite separada + API Flask
   - Componentização moderna, porém adiciona pipeline Node, build e complexidade de sessão/deploy desproporcional ao app atual.

## Direction — A. Mesa de Despacho

**Personalidade:** operação logística precisa e calma. Clara para uso prolongado, com o navy da marca no rail e o ciano como sinal de movimento. Nada de emojis, gradientes decorativos, glassmorphism, sombras pesadas ou cartões genéricos.

### Tokens

- **Cores**
  - `--navy-950 #0C1236` — rail/sidebar e superfícies escuras
  - `--navy-800 #1F2868` — marca, títulos fortes, ações primárias
  - `--cyan-400 #54B6E8` — acento de movimento, corredores, foco de gráficos
  - `--ice-50 #F3F6FB` — canvas da aplicação
  - `--surface #FFFFFF` — superfícies de conteúdo
  - `--ink #121A35` — texto principal
  - `--muted #64708B` — texto secundário
  - `--line #D9E2EF` — divisórias e bordas
  - Semânticas: aceito `#0E7A57` / fundo `#E6F5EF`; aguardando `#9A6208` / `#FCF1DA`; não aceito `#B23A3F` / `#FBECEC`.
  - Texto sempre em contraste AA; status nunca só por cor (ícone + rótulo).
- **Tipografia** (arquivos WOFF2 locais, licenças OFL no repositório; fallback system-ui):
  - Display e números-chave: **Space Grotesk** 500/600/700, com `font-variant-numeric: tabular-nums`.
  - Interface e corpo: **IBM Plex Sans** 400/500/600.
  - Códigos, PRLs, rotas e horários: **IBM Plex Mono** 500/600.
- **Layout**
  - Desktop: rail fixo de 236px em navy, com logo em selo branco, navegação, estado do monitor e usuário; topbar de 68px no canvas; conteúdo em grid de 12 colunas com largura máxima ~1440px.
  - Breakpoints: até 1100px rail vira menu off-canvas (botão no topbar); até 760px KPIs em 2 colunas, gráficos empilhados, tabela com rolagem horizontal ou linhas compactas; drawer vira tela cheia.
  - Densidade média-alta: agrupamento por espaço e divisórias antes de caixas; bordas finas de 1px; raio 10–14px nos blocos principais e 8px nos controles.
- **Assinatura visual — “Corredor”**
  - Toda rota é representada como `ORIGEM ──▶ DESTINO` em linha horizontal: sigla em mono, fio ciano com seta, destino. Aparece na tabela, no drawer, nos rankings e na visão geral. É informação (o caminho da carga), não enfeite.
  - No login, o mesmo fio ciano atravessa o painel navy da marca como um corredor.
- **Movimento**
  - Apenas feedback de estados: hover/foco, abertura do drawer (180ms), linha selecionada, atualização de filtros e toast. Sem animação de entrada de página. `prefers-reduced-motion: reduce` desliga transições.
- **Voz**
  - Português direto e operacional, sentence case: “Salvar alterações”, “Exportar CSV”, “Nenhum pedido no período”, “Sem resposta até o prazo”. Sem “bem-vindo ao seu dashboard” nem emojis.

## Information Architecture

- `/` — **Visão geral** (autenticado): resumo operacional e saúde do sistema.
- `/taskforce` — **Análise Task Force** (autenticado): dashboard analítico completo.
- `/origens` — **Origens** (autenticado): configuração das origens incluídas.
- `/login` — login redesenhado.
- APIs existentes permanecem: `/api/taskforce`, `/api/origens`, `/api/status`.
- `/` deixa de ser o formulário de origens; `POST /origens` assume o salvamento. `url_for('config_origens')` é substituído por nomes novos (`overview`, `taskforce_dashboard`, `origens`).

### Login

Layout dividido em duas colunas: painel navy com logo em selo branco, frase “Operação Shopee em um só lugar”, fio-corredor ciano e chips discretos `Monitor Gmail`, `Redis`, `Alertas`; formulário branco à direita com `Usuário`, `Senha` (mostrar/ocultar), botão `Entrar`, mensagens flash como alerta e rodapé “3ZX © 2026”. Em telas pequenas vira coluna única com cabeçalho compacto.

### Visão geral (`/`)

- Cabeçalho: título, subtítulo “Resumo da operação Task Force e do monitor” e botão `Atualizar`.
- Faixa de KPIs compacta (divisores finos, sem cartões decorativos): Pedidos Task Force, Taxa de aceite, Aguardando resposta, Último pedido recebido.
- Duas colunas:
  - **Últimos pedidos**: 6 mais recentes com PRL, corredor(es), status e tempo; clique abre o drawer do Task Force (pode navegar para `/taskforce?prl=...`).
  - **Monitor e dados**: estado do Redis conectado/não conectado, origens configuradas, spots regulares processados, Task Force em acompanhamento e último scan, consumidos de `/api/status` e `/api/taskforce`; link “Abrir análise completa”. “Em acompanhamento” é a contagem de PRLs que ainda estão sob verificação: `status == aguardando_resposta` ou (`status == nao_aceito` e `verificacao_final_em` ausente). É diferente de `aceito` e de `nao_aceito` já finalizado.
- Estados: carregando (skeleton), erro com `Tentar novamente`, vazio com texto orientando para o histórico.

### Análise Task Force (`/taskforce`)

Fluxo: carregar todos os PRLs paginando `/api/taskforce` (limite 200) → filtrar no cliente → recalcular KPIs, gráficos e tabela instantaneamente.

**Filtros (barra no topo do conteúdo)**
- Período: presets `7 dias`, `30 dias`, `90 dias`, `Tudo` + campos `De` e `Até` (datas locais, America/Sao_Paulo). Padrão: `90 dias`.
- Status: segmentado `Todos`, `Aceito`, `Não aceito`, `Aguardando`.
- Busca textual em PRL, rota, origem, destino, remetente e trecho da resposta.
- `Limpar filtros`, contagem “N pedidos no recorte” e `Exportar CSV` (exporta o recorte filtrado).
- Filtros persistem na URL (`?periodo=90&status=...&de=...&ate=...&q=...&prl=...`) para recarregar/compartilhar; abrir `?prl=` seleciona o PRL e abre o drawer.

**KPIs**
- Pedidos no período: contagem de PRLs no recorte.
- Taxa de aceite: `aceitos / (aceitos + não aceitos)`, com legenda “dos pedidos encerrados”; se denominador 0, `—`.
- Aceitos, Não aceitos, Aguardando: contagens absolutas.
- Tempo médio de resposta: média de `resposta.recebido_em - recebido_em` nos aceitos; exibir `—` se não houver.
- Variação vs. período anterior equivalente (opcional, só para Pedidos e Taxa de aceite) em texto discreto `↑/↓ X%`; se base zero, omitir.

**Gráficos**
1. **Evolução dos pedidos** — barras verticais empilhadas por dia (período ≤31 dias) ou semana (>31 dias), séries aceito/não aceito/aguardando; eixo Y com grid horizontal discreto, labels de data sem poluição, tooltip por barra com totais, legenda clicável para destacar série. Se o recorte tiver até 14 pontos, mostrar valores diretos quando couber. SVG com `role="img"` + resumo textual e tabela oculta para leitor de tela.
2. **Composição por status** — donut SVG com total no centro, legenda com contagem e percentual; estados vazios.
3. **Rotas em destaque** — top 8 rotas por volume; cada linha: nome da rota (mono, truncado com tooltip), corredor origem→destino, barra proporcional ao volume, total e taxa de aceite; clicar filtra a busca pela rota. A taxa por rota usa a mesma fórmula do KPI: `aceitos / (aceitos + não aceitos)`; se não houver pedidos encerrados na rota, exibe `—`. `aguardando_resposta` entra no total de volume, mas não no denominador da taxa.
4. **Ritmo da operação** — heatmap 7 dias da semana × 6 faixas de 4h (horário de São Paulo), intensidade em ciano; tooltip com contagem; clique em célula filtra pela faixa? Não — clique não é necessário; legenda de intensidade.
- Todos os gráficos são recalculados com os filtros; sem dados, exibem mensagem dentro do próprio bloco sem quebrar o layout. Layout: evolução (8 col) + donut (4 col); rotas (7 col) + heatmap (5 col); em ≤1000px tudo em coluna única.

**Tabela “Pedidos recebidos”**
- Colunas: `PRL` (mono), `Status`, `Recebido` (data/hora SP), `Corredor(es)` (até 2 rotas + `+N`), `Resposta` (nome/horário ou “Sem resposta”), `Prazo` (badge de expirado/faltando).
- Ordenação padrão: recebido mais recente primeiro; clique no cabeçalho alterna `Recebido`/`PRL`/`Status` (asc/desc).
- Paginação 12 por página, controles anterior/próxima e contagem; estado vazio específico para “nenhum pedido no período” e “nenhum resultado para os filtros”.
- Linha clicável e acessível por teclado (`button`/`tr tabindex=0` + Enter/Espaço).

**Drawer de detalhe**
- Painel lateral direito (480px; tela cheia em mobile) com backdrop; fecha por `Esc`, botão fechar ou clique fora; foco preso ao painel e devolvido à linha de origem ao fechar.
- Conteúdo: PRL, status, linha do tempo (Recebido → Prazo de resposta → Resposta ou “Sem resposta até o prazo”), evidência da resposta (nome, e-mail, data/hora, trecho) ou estado sem resposta; para cada rota, cartão compacto com corredor e todos os campos disponíveis (data/hora da coleta, viagens, veículo, ajudantes, material, solicitante, transportadora, frete, JIRA, KM) e bloco “Campos originais” em `<details>`.
- Se o PRL tiver múltiplas rotas, todas listadas na mesma ordem do documento.

### Origens (`/origens`)

- Cabeçalho: título, subtítulo, contador `N origens` e botão primário `Salvar alterações` (desabilitado quando não há alterações; mostra chip “Alterações não salvas”).
- Formulário de adição em linha: input + `Adicionar`; valida vazio/duplicado com mensagem inline e `aria-live`.
- Lista com busca (filtra visualmente), itens em linhas com numeração discreta e botão `Remover`; remoção imediata com toast `Origem removida` e ação `Desfazer` (5s).
- Salvar envia `POST /origens` com `csrf_token` e `origens` em linhas; feedback de sucesso/erro via toast/alerta (`role=status`/`alert`). Estado vazio orienta a adicionar a primeira origem.
- Sem `confirm()` nativo; sem recarregar após remover/adicionar.

## Backend / Dados

### Rotas Flask
- `GET /` → `overview.html` (login obrigatório; autenticado redireciona login→`/`).
- `GET /taskforce` → `taskforce.html`.
- `GET /origens` e `POST /origens` → `origens.html` com a mesma lógica de `save_origens` atual; flash segue funcionando.
- APIs existentes permanecem compatíveis. `/api/taskforce` e `/api/origens` não mudam. `/api/status` ganha **dois campos aditivos** para a visão geral e o rail:
  - `taskforce_em_acompanhamento` (int): contagem de documentos `taskforce:prl:*` com `status == aguardando_resposta` ou (`status == nao_aceito` e `verificacao_final_em` ausente).
  - `taskforce_ultimo_scan` (ISO 8601 UTC ou `null`): valor de `taskforce:ultimo_scan`.
  - Todos os campos atuais (`success`, `database`, `redis_connected`, `origens_count`, `emails_processed`, `user`) continuam iguais.
  - O endpoint lê esses dados via `TaskForceStore`/Redis no mesmo request; nenhum endpoint novo é necessário.

### Backfill de 90 dias (`taskforce/backfill.py`)

Comando único, executado com o monitor parado para evitar concorrência:
`docker compose run --rm spots_monitor python -m taskforce.backfill --dias 90`.

Fluxo:
1. Consultar Gmail `from:operacao@3zx.com.br subject:"Transferência Spot" after:<agora - 90 dias>` (paginado; assunto `Re:`/`Fwd:` ignorado e marcado como avaliado só no final).
2. Para cada mensagem ainda não avaliada (`taskforce:processed_emails`): extrair HTML, `parse_email_taskforce`, registrar os PRLs/rotas/threads com `TaskForceStore`, mantendo `recebido_em` original. Mensagens sem linha Task Force entram apenas na lista de IDs a marcar no final. PRLs já existentes cujos e-mails já estavam em `processed_emails` são ignorados e permanecem intactos (os 5 atuais não são alterados).
3. Para cada PRL novo/não aceito tocado neste run: buscar cada thread em `format="full"` uma única vez (cache por `thread_id`), analisar todas as mensagens que não são os e-mails de pedido usando `analisar_resposta` (sem depender de `mensagens_avaliadas`, para que um retry seja completo); aceitar apenas respostas com `internalDate <= monitorado_ate`. A mais antiga vira `resposta` e o status `aceito`; guardar evidência.
4. Sem resposta válida: se `agora >= prazo_resposta_em` → `nao_aceito`; se `agora >= monitorado_ate` → `verificacao_final_em = agora`; se ainda dentro da janela/prazo, manter campos para o monitor continuar acompanhando. `aceito` é final.
5. **Somente depois de todas as buscas e gravações darem certo**, marcar em `taskforce:processed_emails` todos os IDs de e-mails de pedido avaliados neste run (inclusive os sem Task Force). Não alterar `taskforce:ultimo_scan`.
6. Se qualquer chamada do Gmail ou gravação falhar, nenhum e-mail novo é marcado como avaliado; o comando aborta com erro. Documentos já gravados são idempotentes e o retry reprocessa todos os e-mails não avaliados, deduplicando rotas/threads e reavaliando os PRLs ainda não aceitos. Assim não há risco de pular um pedido que falhou no meio.
7. Logar resumo: e-mails avaliados, PRLs criados/atualizados, aceitos, não aceitos, aguardando.

O backfill usa as mesmas regras de aceite do monitor; não inventa status.

## Assets e dependências

- Logo PNG do usuário em `static/img/logo-3zx.png`; favicon derivado do arquivo (ou monograma 3ZX em SVG se o PNG não tiver transparência adequada).
- Fontes WOFF2 locais (`static/fonts/`): Space Grotesk, IBM Plex Sans, IBM Plex Mono com licenças OFL. Sem CDN/rede em runtime; fallback `system-ui, sans-serif`.
- Sem bibliotecas JS externas; sem mudanças no `requirements.txt` de produção (pytest/fakeredis continuam em `requirements-dev.txt`).
- `.dockerignore` existente continua excluindo testes/docs/credenciais; `static/` entra na imagem porque o Dockerfile faz `COPY . .`.
- A imagem da conversa não é um arquivo acessível ao agente: o usuário precisa salvar o PNG em `static/img/logo-3zx.png` (ou anexar em `static/img/`). Até isso ocorrer, usar um selo textual 3ZX como fallback até o arquivo existir.

## Responsividade e acessibilidade

- Navegação: skip link para o conteúdo; `<nav aria-label="Principal">`; página atual com `aria-current="page"`.
- Sidebar mobile com botão `Abrir menu`, foco contido e fechamento por `Esc`/backdrop.
- Todos os inputs com `<label>`, erros ligados por `aria-describedby`, foco visível (anel ciano/navy), alvos mínimos ~40px.
- Tabela com cabeçalhos `scope="col"`, botões de ordenação com `aria-sort`, linha selecionável acessível; drawer com `role="dialog"`, `aria-modal`, título referenciado.
- Gráficos SVG com `<title>`, `role="img"` e resumo/tabela acessível; cores de status acompanhadas de rótulo/ícone.
- Contraste AA (texto normal ≥4.5:1) e respeito a `prefers-reduced-motion`.
- CSS responsivo sem overflow horizontal em 360px; números longos (PRL, rotas, e-mails) quebram ou truncam com tooltip.

## Verificação

- **Backend:** testes de rotas (`/`, `/taskforce`, `/origens` exigem login; login redireciona para `/`; POST origens salva; rotas autenticadas renderizam templates) e testes do backfill com Gmail falso + fakeredis (aceite histórico dentro da janela, sem resposta, antigo finalizado, recente aguardando, tipos mistos, idempotência, checkpoint intacto).
- **Backfill real:** rodar com 90 dias após parar o monitor; conferir contagens e amostras no Redis; reiniciar o monitor e confirmar que ele continua do checkpoint atual sem reprocessar.
- **Frontend:** abrir o app logado no navegador (desktop ~1440px e mobile ~390px); exercitar login, navegação, filtros de período/status/busca, tooltips/legendas, ordenação, paginação, abertura/fechamento do drawer por mouse e teclado, exportação CSV, origens (adicionar/duplicar/remover/desfazer/salvar/erro). Capturar screenshots e corrigir problemas visuais materiais em um passe.
- **Regressão:** `.\venv\Scripts\python.exe -m pytest -q` verde; rebuild da imagem; containers recriados; `/api/taskforce` continua autenticado e os dados existentes preservados.

## Decisões deixadas para o construtor

- Estrutura exata dos arquivos JS/CSS e dos helpers SVG; nomes das funções internas.
- Estratégia de download/vendorização dos WOFF2 e geração do favicon.
- Curva de animação do drawer e detalhes de sombra/raio dentro dos tokens.
- Paginação/ordenação são client-side; carregar todos os PRLs via loop de páginas de `/api/taskforce`.
- Testes de UI serão majoritariamente verificação manual em navegador + testes de renderização/rotas em Flask; sem adicionar Playwright ao projeto.
