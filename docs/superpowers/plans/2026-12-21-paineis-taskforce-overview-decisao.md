# Painéis de decisão — Visão Geral e Task Force — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Estender a tabela local de frete com custo motorista, ranking e status da distância, expor margem por rota e reorganizar a Visão Geral (resumo gerencial) e o Task Force (análise de oportunidades por origem × veículo).

**Architecture:** O loader `openpyxl` lê as colunas D, I e J da aba `Tabela de Frete`; o índice resolve uma `FaixaKm` completa e o resolvedor devolve, por rota, receita (e-mail com prioridade), custo, margem, ranking, status da distância e faixa de KM. `/api/taskforce` continua igual, apenas com os campos novos. O frontend agrega no cliente em `taskforce-core.js` (testável em Node) e renderiza as duas telas com HTML/JS puro, sem novos endpoints.

**Tech Stack:** Python 3.13 (compatível 3.11), Flask, openpyxl, pytest, JavaScript puro, Node test runner, CSS existente da Mesa de Despacho.

**Spec:** `docs/superpowers/specs/2026-12-21-paineis-taskforce-overview-decisao-design.md`

## Global Constraints

- Não criar endpoints nem parâmetros novos em `/api/taskforce` ou `/api/status`.
- Valor explícito do e-mail continua tendo prioridade sobre a tabela; custo e margem sempre vêm da consulta por veículo + KM.
- Sem provedor ou tabela indisponível, a receita de e-mail continua presente com `valor_spot_status="ok"` e custo/margem nulos.
- `valor_spot_status` descreve a receita; falhas da tabela só aparecem quando não há valor de e-mail.
- Margem negativa é válida: entra em totais, médias, ranking, tabela e CSV; gráficos de magnitude a excluem e mostram aviso com a contagem.
- Percentuais novos (`margem_spot_percentual`, `margemPercentual`) usam escala 0–100; `taxaAceite` e `cobertura` legados continuam em fração 0–1.
- Margem agregada = `margemTotal / receitaComMargem * 100` (receita apenas de rotas com custo/margem); `null` se `receitaComMargem <= 0`.
- Médias: `mediaPorSpot`/`ticketMedio = receita / rotas com valor`; `mediaMargemPorSpot`/`margemMedia = margem / rotas com margem`.
- Manter cache de 10 minutos, fallback para a última leitura boa, `forcar_tabela=1` e aliases expressos.
- Spots regulares (`spots:email:*`) não entram em nenhuma análise de valor/margem; só permanecem no rodapé técnico da Visão Geral.
- Não alterar `monitor_leiloes.py`, `README.md` (já modificado pelo usuário) nem remover funcionalidades além do heatmap da UI.
- Commits locais em `master`; não fazer push.

## Review Focus

- Limites de faixa são inclusivos nas duas pontas; KM fora de 0–3000 retorna `km_fora_faixa`.
- Aliases `CARRETA - EXPRESSA`/`TRUCK - EXPRESSA` casam com as variantes expressas e formam grupos separados dos veículos comuns.
- E-mail com receita menor que o custo gera margem negativa (sem piso em zero) e percentual negativo.
- E-mail sem faixa casada mostra receita, mas custo/margem/ranking/faixa ficam nulos e não diluem `margemPercentual`.
- Pedido com múltiplas rotas: filtros de origem/veículo casam o pedido se **uma mesma rota** casar com ambos; valores do pedido continuam somando todas as rotas.
- Oportunidades ignora grupos sem nenhuma rota com margem, ordena por `margemRecusada` desc e usa denominadores de “rotas com valor/margem”.
- Visão Geral não mostra custo separado, ranking extenso nem heatmap; Task Force não tem mais heatmap.

---

### Task 1: Loader e índice com custo, ranking e status da distância

**Files:**
- Modify: `taskforce/valores.py`
- Test: `tests/test_taskforce_valores.py`

**Interfaces:**
- `carregar_tabela_frete(caminho=None) -> list[dict]` passa a devolver linhas com `veiculo`, `km_inicio`, `km_fim`, `valor`, `custo`, `ranking`, `status_distancia`.
- `FaixaKm` (frozen dataclass) ganha `custo: float | None = None`, `ranking: str | None = None`, `status_distancia: str | None = None`.
- `IndiceFaixasKm.resolver(veiculo, km) -> tuple[FaixaKm | None, str]` substitui o retorno de valor escalar.
- Ordem de resolução: veículo inexistente → `sem_correspondencia`; KM ausente/inválido → `sem_km`; veículo sem faixa com valor válido → `sem_valor_valido`; nenhuma faixa cobre o KM → `km_fora_faixa`; faixas casadas com `(valor, custo)` distintos → `ambiguo`; senão `(faixa, "ok")`.

- [ ] **Step 1: Atualizar os testes existentes e escrever testes novos que falham.**
  - Ajustar o helper `faixa(...)` para aceitar `custo`, `ranking`, `status_distancia` (padrão `custo=800.0`, `ranking="Target SPOT"`, `status_distancia="Curta distância"`).
  - Nos testes de `resolver`, comparar `resultado.valor`, `resultado.custo`, `resultado.ranking`, `resultado.status_distancia` em vez de tupla escalar; manter asserções de status para `sem_correspondencia`, `sem_km`, `km_fora_faixa`, `sem_valor_valido`.
  - Adicionar teste de ambiguidade: duas faixas sobrepostas com `(valor, custo)` diferentes retornam `(None, "ambiguo")`; com mesmo `(valor, custo)` retornam uma faixa `ok`.
  - Adicionar teste do Excel real: `faixas = carregar_tabela_frete()` tem 720 linhas; a faixa `Truck`, `0–50`, tem `valor == 1121.23`, `custo == 856.06`, `ranking == "1º Ranking"`, `status_distancia == "Curta distância"`; `CARRETA - EXPRESSA` em 25 resolve para `Carreta (Rota Expressa)`, `valor == 1741.33`, `custo == 1329.51`; `TRUCK - EXPRESSA` em 75 resolve para `Truck (Rota Expressa)`, `valor == 1711.67`.
  - Adicionar teste de cabeçalho obrigatório ausente (`Custo motorista` removido de um `.xlsx` temporário) → `TabelaIndisponivel`.

- [ ] **Step 2: Rodar `.\venv\Scripts\python.exe -m pytest tests/test_taskforce_valores.py -q` e confirmar as falhas esperadas.**

- [ ] **Step 3: Implementar o loader.**
  - Em `_indices_cabecalho`, mapear também `status_distancia` (`status distancia`), `ranking` (`posicao ranking`, `posicao no ranking`, `ranking`) e `custo` (`custo motorista`, `custo do motorista`).
  - Tornar obrigatórios `veiculo`, `km_inicio`, `km_fim`, `valor`, `custo`; `ranking` e `status_distancia` são opcionais.
  - Em `carregar_tabela_frete`, ler `custo = parse_money(...)`; `ranking` e `status_distancia` como texto limpo (`str(...).strip() or None`).
  - Em `montar_indice_km`, preencher `FaixaKm` com `custo`, `ranking`, `status_distancia`.

- [ ] **Step 4: Implementar `IndiceFaixasKm.resolver` retornando `FaixaKm`.**
  - `validas = [faixa for faixa in faixas if faixa.valor is not None]`.
  - `cobrem` usa `faixa.km_inicio <= km_numero <= faixa.km_fim`.
  - Chaves de preço = `{(round(faixa.valor, 2), None if faixa.custo is None else round(faixa.custo, 2))}`; se `len > 1` → `ambiguo`; senão devolver `cobrem[0], STATUS_OK`.

- [ ] **Step 5: Rodar `pytest tests/test_taskforce_valores.py -q` e commitar.**
  - Commit sugerido: `feat(taskforce): lê custo, ranking e status da distância da tabela`.

---

### Task 2: Resolvedor com margem e campos novos na API

**Files:**
- Modify: `taskforce/valores.py`
- Test: `tests/test_taskforce_valores.py`

**Interfaces:**
- `resolver_valor_rota(rota, provedor=None, forcar=False)` devolve sempre:
  ```python
  {
      "valor_spot": float | None,
      "valor_spot_fonte": "email" | "tabela" | None,
      "valor_spot_status": str,
      "veiculo_tabela": str | None,
      "custo_motorista": float | None,
      "margem_spot": float | None,
      "margem_spot_percentual": float | None,
      "posicao_ranking": str | None,
      "status_distancia": str | None,
      "faixa_km_inicio": float | None,
      "faixa_km_fim": float | None,
  }
  ```
- Regras: `margem_spot = round(valor_spot - custo_motorista, 2)` quando ambos existem; `margem_spot_percentual = round(margem_spot / valor_spot * 100, 2)` quando `valor_spot > 0`; sem faixa casada, todos os campos de tabela (inclusive custo/margem/ranking/faixa) são `None`.
- `enriquecer_documentos` obtém o índice uma única vez por chamada (com `forcar`), aplica o mesmo resultado a todas as rotas e continua sem mutar os originais.

- [ ] **Step 1: Atualizar/adicionar testes que falham.**
  - Ajustar `test_resolver_valor_rota_prioriza_email_mesmo_com_tabela_disponivel` para conferir todos os campos: faixa `Truck` custo 800, e-mail 1234.56 → `margem_spot == 434.56`, `margem_spot_percentual == round(434.56 / 1234.56 * 100, 2)`, `veiculo_tabela == "Truck"`, `posicao_ranking == "Target SPOT"`, `status_distancia == "Curta distância"`, `faixa_km_inicio == 0`, `faixa_km_fim == 50`.
  - Ajustar `test_resolver_valor_rota_usa_tabela_quando_frete_e_conforme_tabela` para os campos completos (faixa valor 1100, custo 800 → margem 300, percentual 27.27).
  - Testar e-mail com receita **menor** que o custo (ex.: 500 com custo 800 → `margem_spot == -300`, `margem_spot_percentual == -60.0`).
  - Testar e-mail sem provedor/tabela indisponível: `valor_spot` permanece, `valor_spot_status == "ok"`, `valor_spot_fonte == "email"`, demais campos novos `None`.
  - Testar e-mail com KM ausente/inválido: receita presente, custo/margem/ranking/faixa nulos.
  - Testar tabela com `valor` presente e `custo` ausente: valor e fonte tabela preenchidos, margem/percentual nulos.
  - Testar status de falha da tabela (`sem_correspondencia`, `sem_km`, `km_fora_faixa`) sem e-mail: todos os campos novos nulos.
  - Estender o teste do endpoint `/api/taskforce` para conferir `custo_motorista`, `margem_spot`, `margem_spot_percentual`, `posicao_ranking`, `status_distancia`, `faixa_km_inicio`, `faixa_km_fim` no JSON.
  - Manter testes de cache, `forcar_tabela`, imutabilidade e endpoints.

- [ ] **Step 2: Rodar `pytest tests/test_taskforce_valores.py -q` e confirmar falhas.**

- [ ] **Step 3: Implementar o resolvedor unificado.**
  - Criar helper interno `_resultado_rota(rota, indice)`: buscar valor de e-mail; resolver `faixa, status_tabela` (ou `None, STATUS_TABELA_INDISPONIVEL` quando `indice is None`); decidir receita/fonte/status (e-mail vence; senão faixa/valor/status_tabela); preencher campos da faixa e calcular margem/percentual.
  - `resolver_valor_rota` apenas obtém `indice` do provedor quando houver (capturando exceção → `None`, usando `forcar=forcar`) e chama `_resultado_rota`.
  - Em `enriquecer_documentos`, obter `indice` uma vez no início (se `provedor is not None`, capturando exceção → `None`), depois chamar `_resultado_rota` por rota; remover o caminho duplicado de e-mail/forçado.
  - Remover helpers antigos não usados (`_resolver_email`, `_resolver_tabela`) para não deixar código morto.

- [ ] **Step 4: Rodar `pytest tests/test_taskforce_valores.py tests/test_taskforce_api.py -q` e commitar.**
  - Commit sugerido: `feat(taskforce): calcula custo, margem e ranking por rota`.

---

### Task 3: Core — helpers de custo/margem, resumo financeiro e séries por métrica

**Files:**
- Modify: `static/js/taskforce-core.js`
- Test: `tests/js/taskforce-core.test.mjs`

**Interfaces:**
- `custoRota(rota) -> number | null`, `margemRota(rota) -> number | null` (aceitam número finito ou string numérica; inválidos/booleanos/ausentes → `null`; negativos válidos).
- `contarMargensNegativas(docs) -> number` (rotas com `margemRota(rota) < 0`).
- `resumirValores(docs)` mantém todas as chaves atuais e ganha: `custoTotal`, `custoAceito`, `custoNaoAceito`, `custoAguardando`, `margemTotal`, `margemAceita`, `margemNaoAceita`, `margemAguardando`, `receitaComMargem`, `margemPercentual`, `rotasComMargem`, `mediaMargemPorSpot`.
- `agruparSerieMetrica(docs, granularidade, metrica) -> buckets` com `metrica` em `"pedidos" | "receita" | "custo" | "margem"`; mesma forma de bucket `{chave, rotulo, aceito, naoAceito, aguardando, total}`.
- `distribuicaoStatus(docs, metrica) -> { total, valores: { aceito, nao_aceito, aguardando_resposta } }` para as mesmas métricas (default `"pedidos"`).
- Para `metrica === "margem"`, `agruparSerieMetrica` e `distribuicaoStatus` incluem apenas rotas com `margemRota >= 0`; `resumirValores`, `contarMargensNegativas` e `rankingOportunidades` consideram negativas.

- [ ] **Step 1: Escrever testes que falham para `custoRota`, `margemRota` e `contarMargensNegativas`.**
  - Números, strings numéricas, `null`, `""`, `"abc"`, `true`; margem negativa conta; margem zero/nula não conta.

- [ ] **Step 2: Estender o teste de `resumirValores` e adicionar cenário de margem negativa.**
  - Cenário base: D1 aceito com rotas (1000/800/200), (500 sem custo), (sem valor); D2 não aceito (600/500/100); D3 aguardando (400/300/100). Conferir: `totalRotas 5`, `rotasComValor 4`, `rotasComMargem 3`, `valorTotal 2500`, `valorAceito 1500`, `valorNaoAceito 600`, `valorAguardando 400`, `cobertura 0.8`, `mediaPorSpot 625`, `custoTotal 1600`, `custoAceito 800`, `custoNaoAceito 500`, `custoAguardando 300`, `margemTotal 400`, `margemAceita 200`, `margemNaoAceita 100`, `margemAguardando 100`, `receitaComMargem 2000`, `margemPercentual 20`, `mediaMargemPorSpot 133.33`.
  - Confirmar objeto vazio com todas as chaves novas (`0`/`null`).
  - Cenário negativo: rota não aceita (300/500/-200) e rota não aceita (100/80/20) → `margemTotal -180`, `margemNaoAceita -180`, `receitaComMargem 400`, `margemPercentual -45`, `mediaMargemPorSpot -90`, `contarMargensNegativas 1`.

- [ ] **Step 3: Implementar helpers numéricos e estender `resumirValores`.**
  - Criar `numeroCampo(valor)` (number finito ou string não vazia convertível, rejeitando boolean; não arredondar leitura).
  - Somar custos de rotas com `custoRota != null`; margens de rotas com `margemRota != null`; `receitaComMargem` soma `valorRota` dessas mesmas rotas com margem; `margemPercentual` usa escala 0–100; arredondar todos os valores monetários/percentual com `roundMoney`.
  - Somar por status exatamente como `valorTotal` já faz (`aceito`, `nao_aceito`, `aguardando_resposta`).

- [ ] **Step 4: Escrever testes de `agruparSerieMetrica` e `distribuicaoStatus`.**
  - Para as 4 métricas, usando os mesmos docs/calendário SP de `agruparSerieValores`: `pedidos` conta documentos por status; `receita` soma `valorRota`; `custo` soma `custoRota`; `margem` soma `margemRota` não negativa.
  - Bucket de documento com data válida e sem valor/custo/margem existe com zeros.
  - Cenário com rota margem -200 e rota margem +20 no mesmo status/histórico: `agruparSerieMetrica(..., "margem").total == 20` e `distribuicaoStatus(..., "margem").valores.nao_aceito == 20`; `distribuicaoStatus(..., "pedidos")` continua contando os documentos.
  - Buckets ordenados por `chave`; semana começa segunda-feira em SP (reaproveitar `semanaChave`).

- [ ] **Step 5: Implementar `agruparSerieMetrica` e `distribuicaoStatus` e exportar as novas funções.**
  - Reaproveitar `semanaChave`, `rotuloDia`, `localDateKey`, `STATUS_LABELS`.
  - Para `margem`, ignorar rotas com `margemRota == null || margemRota < 0`; para outras métricas ignorar ausentes.
  - Exportar `custoRota`, `margemRota`, `contarMargensNegativas`, `agruparSerieMetrica`, `distribuicaoStatus`; manter as exportações atuais.

- [ ] **Step 6: Rodar `node --test tests/js/taskforce-core.test.mjs` e commitar.**
  - Commit sugerido: `feat(taskforce): agrega custo, margem e séries financeiras no core`.

---

### Task 4: Core — normalização e ranking de oportunidades

**Files:**
- Modify: `static/js/taskforce-core.js`
- Test: `tests/js/taskforce-core.test.mjs`

**Interfaces:**
- `chaveOrigem(valor) -> string`: minúscula, sem acentos, só `[a-z0-9]` (`"SOC - SP25"` e `"SOC-SP25"` → `"socsp25"`).
- `chaveVeiculo(valor) -> string`: mesma normalização + aliases `carretaexpressa → carretarotaexpressa`, `truckexpressa → truckrotaexpressa`.
- `rankingOportunidades(docs, dimensao = "origem_veiculo", limite = 8) -> itens`.
  - Dimensões: `"origem_veiculo"`, `"origem"`, `"veiculo"`; qualquer outra cai em `"origem_veiculo"`.
  - Agrega cada rota individual; ignora rotas sem a chave exigida pela dimensão e grupos com `rotasComMargem === 0`.
  - Item: `{chave, rotulo, subrotulo, origemChave, origemRotulo, veiculoChave, veiculoRotulo, pedidos, aceitos, naoAceitos, aguardando, taxaAceite, rotasComValor, rotasComMargem, receitaTotal, receitaRecusada, custoTotal, custoRecusado, margemTotal, margemRecusada, ticketMedio, margemMedia}`.
  - `rotulo` = origem (dimensão origem ou origem_veiculo) ou veículo (dimensão veículo); `subrotulo` = veículo em `origem_veiculo`, string vazia nas demais.
  - Origem: rótulo = grafia mais frequente do grupo (empate: `localeCompare("pt-BR")` menor). Veículo: rótulo = `veiculo_tabela` mais frequente quando existir; senão grafia crua limpa mais frequente.
  - `chave`: `"<origemChave>|<veiculoChave>"` em `origem_veiculo`, `<origemChave>` em `origem`, `<veiculoChave>` em `veiculo`.
  - `taxaAceite = aceitos / (aceitos + naoAceitos)` ou `null`; `ticketMedio = receitaTotal / rotasComValor`; `margemMedia = margemTotal / rotasComMargem` (arredondados; `null` se denominador 0).
  - Ordenação: `margemRecusada` desc, `margemTotal` desc, `rotulo` (`pt-BR`) asc, `subrotulo` (`pt-BR`) asc. `limite` inválido/≤0 usa 8.

- [ ] **Step 1: Escrever testes de normalização.**
  - `chaveOrigem("SOC - SP25") === chaveOrigem("SOC-SP25") === "socsp25"`; acentos removidos.
  - `chaveVeiculo("CARRETA - EXPRESSA") === chaveVeiculo("Carreta (Rota Expressa)") === "carretarotaexpressa"`; `chaveVeiculo("TRUCK - EXPRESSA") === "truckrotaexpressa"`; `chaveVeiculo("CARRETA") === "carreta"` (grupos distintos).

- [ ] **Step 2: Escrever testes de `rankingOportunidades` nas três dimensões.**
  - Cenário:
    - D1 não aceito: `SOC - SP25 / TRUCK / Truck` valor 1000 custo 800 margem 200; segunda rota `SOC - SP25 / TRUCK / Truck` valor 500 custo 400 margem 100.
    - D2 aceito: `SOC-SP25 / Truck / Truck` valor 300 custo 200 margem 100.
    - D3 não aceito: `SOC SP33 / CARRETA - EXPRESSA / Carreta (Rota Expressa)` valor 700 custo 600 margem 100.
    - D4 aguardando: `SOC SP33 / TRUCK` valor 400 sem custo/margem.
  - `origem_veiculo`: dois grupos (SOC SP33 × Truck sem margem é ignorado). Topo: rótulo `"SOC - SP25"` (grafia mais frequente), sub-rótulo `"Truck"`, `pedidos 3`, `aceitos 1`, `naoAceitos 2`, `taxaAceite 1/3`, `rotasComValor 3`, `rotasComMargem 3`, `receitaTotal 1800`, `receitaRecusada 1500`, `custoTotal 1400`, `custoRecusado 1200`, `margemTotal 400`, `margemRecusada 300`, `ticketMedio 600`, `margemMedia 133.33`; `origemChave "socsp25"`, `veiculoChave "truck"`. Segundo grupo: `Carreta (Rota Expressa)`, `margemRecusada 100`, `margemTotal 100`.
  - `veiculo`: grupo Truck tem `pedidos 4`, `rotasComValor 4`, `receitaTotal 2200`, `ticketMedio 550`, `rotasComMargem 3`, `margemTotal 400`, `margemMedia 133.33`; grupo carreta expressa separado.
  - `origem`: grupo SOC SP33 tem `pedidos 2`, `receitaTotal 1100`, `ticketMedio 550`, `rotasComMargem 1`, `margemMedia 100`.
  - Grupo com margem apenas negativa (ex.: `NEG`, margem -50) é incluído com valores negativos e ordenado depois dos positivos.
  - Limite 1 retorna só o topo; ordenação de empate usa `margemTotal` e depois rótulo.

- [ ] **Step 3: Implementar helpers internos de coleta de rótulos e `rankingOportunidades`.**
  - `rotuloMaisFrequente(valores, comparador?)`: contar strings limpas não vazias; desempate `localeCompare("pt-BR")`.
  - Para veículo, preferir valores não vazios de `rota.veiculo_tabela`; se nenhum, usar `rota.perfil_veiculo` limpo.
  - Somar receita/custo/margem com `valorRota`, `custoRota`, `margemRota`; arredondar com `roundMoney`.
  - Exportar `chaveOrigem`, `chaveVeiculo`, `rankingOportunidades`.

- [ ] **Step 4: Rodar `node --test tests/js/taskforce-core.test.mjs` e commitar.**
  - Commit sugerido: `feat(taskforce): ranking de oportunidades por origem e veículo`.

---

### Task 5: Core — filtros de origem/veículo, opções e CSV estendido

**Files:**
- Modify: `static/js/taskforce-core.js`
- Test: `tests/js/taskforce-core.test.mjs`

**Interfaces:**
- `filtrarPedidos(docs, filtros)` aceita `veiculo` e `origem` (chaves normalizadas por `chaveVeiculo`/`chaveOrigem`; valores vazios = sem filtro). Um pedido casa se **alguma rota** satisfizer todos os filtros ativos de origem e veículo; os demais filtros (`status`, `prl`, datas, `q`) continuam no nível do pedido.
- `opcoesFiltro(docs) -> { veiculos: [{chave, rotulo}], origens: [{chave, rotulo}] }`, sem duplicatas por chave, ordenados por `rotulo` (`pt-BR`).
- `paraCsv(docs)` mantém as 17 colunas atuais na ordem e acrescenta ao final: `Custo motorista (R$)`, `Margem do spot (R$)`, `Margem (%)`, `Posição ranking`, `Status distância`, `Faixa KM (km)`.
  - Dinheiro/percentual com 2 casas e ponto decimal (`"-100.00"` etc.); célula vazia quando ausente.
  - Faixa como `inicio-fim` sem casas decimais desnecessárias (ex.: `151-200`).

- [ ] **Step 1: Escrever testes de `filtrarPedidos` com origem/veículo.**
  - Filtrar `origem: "socsp25"` e `veiculo: "truck"` retorna docs com rota correspondente.
  - Normalização: filtro `"CARRETA - EXPRESSA"` casa rota com `perfil_veiculo: "Carreta (Rota Expressa)"`.
  - Pedido com rota A (`X`, truck) e rota B (`Y`, carreta) **não** casa com `{origem: "X", veiculo: "carreta"}`; casa com `{origem: "X", veiculo: "truck"}`.
  - Doc filtrado mantém todas as rotas (ex.: `valorPedido` continua somando rota que não casou o filtro).

- [ ] **Step 2: Escrever testes de `opcoesFiltro` e `paraCsv`.**
  - `opcoesFiltro` agrupa variações de origem (`SOC - SP25`/`SOC-SP25` → chave `socsp25`, rótulo mais frequente), normaliza `CARRETA - EXPRESSA` para chave `carretarotaexpressa` com rótulo `Carreta (Rota Expressa)` quando há `veiculo_tabela`, e mantém `BITREM` sem correspondência como opção própria; listas ordenadas por rótulo.
  - Atualizar teste de `paraCsv` existente: cabeçalho termina em `...,Fonte do valor,Custo motorista (R$),Margem do spot (R$),Margem (%),Posição ranking,Status distância,Faixa KM (km)`.
  - Rota completa (valor 1100, custo 800, `margem_spot_percentual` 27.27, ranking `Target SPOT`, status `Curta distância`, faixa 0–50) termina em `,1100.00,Faixa de KM,800.00,300.00,27.27,Target SPOT,Curta distância,0-50`.
  - Rota com margem negativa (ex.: -100 e percentual -50) exporta `-100.00,-50.00`.
  - Rota só com e-mail (`valor_spot` 850.5, sem custo/margem/faixa) mantém `850.50,E-mail` seguido de seis células vazias; rota sem dados mantém todas as colunas vazias.

- [ ] **Step 3: Rodar os testes para confirmar falhas.**

- [ ] **Step 4: Implementar filtros, opções e CSV.**
  - Adicionar `rotaCasaFiltros(rota, origemFiltro, veiculoFiltro)` e usar em `filtrarPedidos` depois dos filtros de pedido; quando só houver filtros de pedido, não alterar comportamento.
  - `opcoesFiltro`: usar `chaveOrigem`/`rotuloMaisFrequente`; para veículos usar `chaveVeiculo` e rótulo `veiculo_tabela` (mais frequente) ou `perfil_veiculo` limpo.
  - No `paraCsv`, calcular custo/margem/percentual via `custoRota`/`margemRota`/`numeroCampo(r.margem_spot_percentual)`; montar faixa com `r.faixa_km_inicio`/`r.faixa_km_fim` quando ambos não nulos.
  - Exportar `opcoesFiltro`.

- [ ] **Step 5: Rodar `node --test tests/js/taskforce-core.test.mjs` e commitar.**
  - Commit sugerido: `feat(taskforce): filtros por origem/veículo e CSV com margem`.

---

### Task 6: Task Force — filtros, faixa financeira, oportunidades, tabela e drawer

**Files:**
- Modify: `templates/taskforce.html`
- Modify: `static/js/taskforce.js`
- Modify: `static/css/app.css`
- Test: `tests/test_app_pages.py`

**Interfaces/DOM:**
- Filtros: `<select id="tf-veiculo">` e `<select id="tf-origem">` com opção `Todos` (`value=""`), populados por `core.opcoesFiltro(state.all)`; URL ganha `veiculo`/`origem` (chaves normalizadas).
- Faixa financeira `id="tf-values-band"`: cards com IDs `kpi-receita-total`, `kpi-receita-aceita`, `kpi-receita-recusada`, `kpi-custo-total`, `kpi-margem`, `kpi-ticket-medio`; hints `kpi-receita-total-hint`, `kpi-custo-total-hint`, `kpi-margem-hint`, `kpi-ticket-medio-hint` (demais labels fixos).
- Evolução: botões `data-value-toggle="evolucao"` com `data-mode="pedidos|receita|custo|margem"`; aviso `id="evolution-warning"`; legenda por status mantida.
- Status: botões `data-value-toggle="status"` com `data-mode="pedidos|receita|margem"`; aviso `id="status-warning"`.
- Oportunidades: painel `id="chart-oportunidades"` (substitui `chart-routes`), aviso `id="oportunidades-warning"`, botões `data-value-toggle="oportunidades"` com `data-mode="origem_veiculo|veiculo|origem"`.
- Tabela: colunas PRL, Status, Recebido, Corredor(es), Valor, Custo, Margem, Resposta, Prazo; ordenação aceita `sort` em `recebido_em|prl|status|valor|custo|margem`; linha vazia com `colspan="9"`.
- Drawer: bloco “Preço e margem” com Receita (+ fonte), Custo motorista, Margem (R$ e %), KM da rota, Veículo canônico quando houver, Faixa de KM, Posição ranking, Status distância; motivos atuais mantidos (`sem_correspondencia`, `sem_km`, `km_fora_faixa`, `ambiguo`, `sem_valor_valido`, `tabela_indisponivel`).

- [ ] **Step 1: Atualizar `tests/test_app_pages.py` (falhando).**
  - Em `test_taskforce_renderiza_dashboard_e_scripts`, trocar `chart-routes`/`chart-heatmap` por `chart-oportunidades`, `tf-veiculo`, `tf-origem`, `tf-values-band`, toggles (`data-mode="custo"`, `data-mode="margem"`), textos `Receita total`, `Receita aceita`, `Receita recusada`, `Custo motorista`, `Ticket médio por spot`, `Oportunidades`, `Posição ranking`/`Status distância` (se presentes no template) e garantir que `chart-heatmap`/`Ritmo da operação` não aparecem.

- [ ] **Step 2: Atualizar o template `templates/taskforce.html`.**
  - Inserir os selects no toolbar (labels visíveis compactas ou `sr-only`), manter busca e botões atuais.
  - Substituir a faixa de valores pelas 6 métricas financeiras com hints; renomear aria-label para “Indicadores financeiros”.
  - Atualizar toggles de evolução/status; substituir o painel “Rotas em destaque” por “Oportunidades” com 3 modos e aviso; remover o artigo do heatmap.
  - Adicionar `<p class="chart-warning" id="...-warning" hidden role="status"></p>` nos três painéis de gráfico.
  - Adicionar colunas Custo/Margem na tabela com `data-sort-th`/`data-sort`.
  - No CSS, adicionar `chart-card--opportunities` (alias do layout antigo de rotas), estilos de `.chart-warning`, `.opportunity-item` (barra/taxa/margem) e `.route-pricing` reutilizando tokens existentes; ajustar media queries para o grid com 3 cards.

- [ ] **Step 3: Atualizar `static/js/taskforce.js` — estado/filtros/URL.**
  - `state`: adicionar `veiculo: ""`, `origem: ""`; `modo: { evolucao: "pedidos", status: "pedidos", oportunidades: "origem_veiculo" }`.
  - `parseUrlState`: ler/normalizar `veiculo`/`origem` com `core.chaveVeiculo`/`core.chaveOrigem`; permitir `sort` `"custo"`/`"margem"`.
  - `updateUrl`: gravar `veiculo`/`origem` quando não vazios; manter demais parâmetros.
  - `syncFilterControls`: sincronizar `tf-veiculo`/`tf-origem` e `aria-pressed` dos chips.
  - Criar `popularFiltros()` chamado após `state.all = docs` antes de `renderAll`: montar `<option>` com `core.opcoesFiltro`; se seleção atual não existir nas opções, limpar; depois `syncFilterControls()`.
  - `bindEvents`: change dos selects (atualiza estado, page=1, render/updateUrl); remover listeners de heatmap/rotas; adicionar delegação no `chart-oportunidades` (clique em `.opportunity-item` aplica `origem`/`veiculo` do item — ambos em `origem_veiculo`, apenas o eixo correspondente nas outras dimensões —, `page=1`, `syncFilterControls`, `renderAll`, rolar `orders-table-wrap` para a view).
  - `Limpar filtros`: zerar `veiculo` e `origem` além do comportamento atual.
  - `renderAll`, `exportarCsv`, paginação `next` e `docsComp` de `renderKpis` passam `veiculo`/`origem` para `filtrarPedidos`; `syncSortIndicators`/`syncValueToggles` continuam genéricos.

- [ ] **Step 4: Atualizar `static/js/taskforce.js` — KPIs e gráficos.**
  - `renderValoresKpis`: usar `resumirValores(filtered)`; exibir “—” quando `rotasComValor === 0` (receitas/ticket) ou `rotasComMargem === 0` (custo/margem); hints conforme design (receita total com cobertura e valor em aberto quando >0; margem com `margemPercentual` convertido para fração no `formatPercent`; ticket com “por spot com valor”).
  - `renderEvolution`: selecionar métrica em `state.modo.evolucao`; chamar `core.agruparSerieMetrica(filtered, granularidade, metrica)`; formatar eixo/tooltip/valores em moeda compacta quando financeiro; subtítulo por métrica; tabela alternativa formatada; para `margem` mostrar `contarMargensNegativas(filtered)` no ` evolution-warning` (texto “N rotas com margem negativa fora do gráfico” / singular).
  - `renderStatus`: usar `core.distribuicaoStatus(filtered, metrica)`; cores/status atuais; centro/legenda/descrição conforme métrica; aviso de margens negativas em `status-warning`.
  - Substituir `renderRoutes` por `renderOportunidades`: `core.rankingOportunidades(filtered, state.modo.oportunidades, 8)`; renderizar botões `.opportunity-item` com `data-origem-chave`, `data-veiculo-chave` (e rótulos se útil), título/subtítulo, pedidos, taxa de aceite, margem recusada e margem total; barra com `Math.max(0, item.margemRecusada)` normalizada pelo maior valor não negativo (0 se não houver); aviso de margens negativas em `oportunidades-warning`; subtítulo conforme dimensão; empty state “Sem oportunidades com margem no período.”
  - Remover `renderHeatmap`, imports/constantes e listener de `chart-routes`; manter helpers de tooltip usados pela evolução.

- [ ] **Step 5: Atualizar `static/js/taskforce.js` — tabela e drawer.**
  - Criar `custoPedido(doc)` e `margemPedido(doc)` (totais, contagem de rotas com custo/margem, `receitaComMargem` para percentual do pedido) somando todas as rotas; usar `roundMoney` local.
  - `valorHtml` mantém receita; adicionar `custoHtml`/`margemHtml` com “—” e subtexto quando ausentes; margem mostra `formatCurrency(total)` e na linha secundária `formatPercent(percentual/100)` + “de margem”.
  - `ordenarDocs`: suportar `sort` `"custo"`/`"margem"` com a mesma regra de “sem dado por último” do `"valor"`; desempate por PRL.
  - `renderTable`: 9 células por linha; empty row `colspan="9"`; texto de vazio menciona veículo/origem.
  - `valorDetalhe` (ou novo `precoMargemHtml`): montar bloco “Preço e margem” com os campos do design. Com valor: fonte E-mail/Faixa de KM, custo, margem R$ + `%`, KM, veículo (`veiculo_tabela` ou `perfil_veiculo`), faixa `inicio–fim km`, ranking e status distância; se margem nula com receita de e-mail, informar indisponibilidade de custo/margem; se sem valor, exibir “—” + motivo atual + campos conhecidos de KM/veículo. Remover `KM da rota` e `Perfil do veículo` da lista de `campos` para não duplicar; manter data/horário/viagens/ajudantes/material/solicitante/transportadora/R$ Frete/JIRA e campos originais.
  - Atualizar CSS do drawer (`.route-pricing`, `.route-pricing__message`) e possíveis estilos de tabela sem redesenho global.

- [ ] **Step 6: Rodar `pytest tests/test_app_pages.py -q` e `node --test tests/js/taskforce-core.test.mjs`; commitar.**
  - Commit sugerido: `feat(taskforce): tela analítica com margem e oportunidades`.

---

### Task 7: Visão Geral — painel gerencial e rodapé técnico recolhido

**Files:**
- Modify: `templates/overview.html`
- Modify: `static/js/overview.js`
- Modify: `static/css/app.css`
- Test: `tests/test_app_pages.py`

**Interfaces/DOM:**
- Seletor de período `id="ov-periodo"` com botões `data-ov-periodo="7|30|90|tudo"`; padrão `30` ativo (`aria-pressed="true"`).
- Faixa `id="overview-kpis"` com 6 cards: `ov-kpi-total`, `ov-kpi-taxa`, `ov-kpi-receita-aceita`, `ov-kpi-receita-recusada`, `ov-kpi-margem-aceita`, `ov-kpi-aguardando`; hints `ov-hint-total`, `ov-hint-taxa`, `ov-hint-receita-aceita`, `ov-hint-receita-recusada`, `ov-hint-margem-aceita`, `ov-hint-aguardando`.
- Evolução: `id="ov-evolution"`, container do gráfico `id="ov-chart-evolution"`, legenda `id="ov-evolution-legend"`, aviso `id="ov-evolution-warning"`, toggles `data-ov-toggle="evolucao"` com `data-ov-mode="pedidos|receita|margem"`.
- Composição: `id="ov-status"`, container `id="ov-chart-status"`, aviso `id="ov-status-warning"`, toggles `data-ov-toggle="status"` com mesmos modos.
- Duas colunas: painel `id="ov-oportunidades"` (“Onde está a margem recusada”) e painel `id="recent-orders"` (“Últimos pedidos”, lista `id="ov-recent-list"`); ambos com link para `/taskforce`.
- Rodapé técnico recolhido: `<details class="panel" id="monitor-panel">` com `<summary>Monitor e dados</summary>` e os IDs atuais `health-redis`, `health-origens`, `health-spots`, `health-acompanhamento`, `health-ultimo-scan`.

- [ ] **Step 1: Atualizar `tests/test_app_pages.py` (falhando).**
  - Em `test_visao_geral_renderiza_marcadores_e_overview_js`, manter `overview-kpis`, `recent-orders`, `monitor-panel`, “Últimos pedidos”, “Monitor e dados”, scripts; adicionar `ov-periodo`, `data-ov-periodo="30"`, `ov-evolution`, `ov-status`, `ov-oportunidades`, `ov-kpi-receita-aceita`, `ov-kpi-receita-recusada`, `ov-kpi-margem-aceita`, “Onde está a margem recusada”.
  - Garantir que o template não contém `chart-heatmap` nem “Custo motorista” na Visão Geral (custo separado fica só no Task Force).

- [ ] **Step 2: Reescrever o template `templates/overview.html`.**
  - Cabeçalho com seletor de período e `#overview-updated`.
  - Estados de loading/erro/conteúdo atuais preservados (`ov-loading`, `ov-error`, `ov-retry`, `ov-content`).
  - Faixa de 6 KPIs; grid com evolução e composição; grid em duas colunas com oportunidades e últimos pedidos; `<details id="monitor-panel">` recolhido contendo o health-list e link para Task Force.
  - Remover `overview-grid` antigo com monitor ao lado dos pedidos; manter classes/tokens visuais existentes.

- [ ] **Step 3: Reescrever `static/js/overview.js`.**
  - Estado: `{ all: [], status: null, periodo: "30", modo: { evolucao: "pedidos", status: "pedidos" } }`; manter fetchAllDocs/fetchStatus e estados de erro/carregamento.
  - Helpers de data em SP: `todaySP`, `addDays`, `periodoAtual(periodo)` → `{ de, ate, dias }` (`7/30/90` inclusive; `tudo` sem limites), `filtrarPeriodo(docs)` via `core.filtrarPedidos(docs, { de, ate })`.
  - Comparação: para presets, calcular docs do período anterior de mesma quantidade de dias (`prevDe = de - dias`, `prevAte = de - 1`) com `core.filtrarPedidos(state.all, ...)`; usar `core.resumir` atual/anterior; variação total % se anterior >0; variação de taxa em p.p. se ambos não nulos; para `tudo`, “período completo”/“dos pedidos encerrados”.
  - KPIs com `core.resumir(filtered)` e `core.resumirValores(filtered)`: mostrar “—” em receita/margem quando não houver rotas com valor/margem; hints conforme design; margem aceita usa `core.resumirValores(docsAceitos).margemPercentual` para “% sobre a receita aceita”; aguardando mostra R$ em aberto quando `valorAguardando > 0`.
  - Evolução: escolher granularidade `dia` para 7/30 e `semana` para 90; em `tudo`, usar intervalo entre a primeira/última data do recorte (>30 dias → semana, senão dia; sem docs → dia); renderizar SVG de barras empilhadas por status com `core.agruparSerieMetrica(filtered, granularidade, metrica)`; formatar eixos/valores/tooltips (`<title>`) em moeda compacta para receita/margem; aviso de margens negativas para modo margem via `core.contarMargensNegativas`.
  - Composição: SVG de rosca + legenda por status com `core.distribuicaoStatus(filtered, metrica)`; título/centro/legenda conforme métrica; estados vazios (“Sem pedidos...”, “Sem valores mapeados...”, “Sem margem no período...”); aviso de margens negativas quando modo margem.
  - Oportunidades: `core.rankingOportunidades(filtered, "origem_veiculo", 5)`; cada linha é link para `/taskforce?periodo=<periodo>&origem=<chave>&veiculo=<chave>` (usa `periodo=tudo` quando “Tudo”); mostrar rótulo/sub-rótulo, pedidos e `margemRecusada`; estado vazio “Sem margem recusada no período.”
  - Últimos pedidos: 5 docs mais recentes de `filtered`, coluna com PRL, status, corredores (reutilizar `corridorsHtml`), data/hora e link para `/taskforce?periodo=tudo&prl=<PRL>`; estado vazio quando período sem pedidos.
  - Handlers: período (`data-ov-periodo`) recalcula e sincroniza `aria-pressed` sem refetch; toggles (`data-ov-toggle`) atualizam `state.modo` e re-renderizam; `ov-refresh`/`ov-retry` recarregam; `renderHealth` existente.
  - Garantir ausência de divisão por zero em períodos vazios.

- [ ] **Step 4: CSS da Visão Geral.**
  - Ajustar/ criar classes para faixa de 6 KPIs, grid de gráficos (2 colunas em desktop, empilhado no mobile), grid de oportunidades/últimos pedidos, linhas clicáveis de oportunidade, avisos de gráfico e `<details>` do rodapé técnico; reutilizar cores/tipografia/tokens atuais (sem redesign global).

- [ ] **Step 5: Rodar `pytest tests/test_app_pages.py -q` e commitar.**
  - Commit sugerido: `feat(overview): painel gerencial com margem e oportunidades`.

---

### Task 8: Validação final, rebuild e QA visual

**Files:**
- Possibly touch only files from Tasks 1–7; no new features.

- [ ] **Step 1: Rodar a suíte Python completa.**
  - `.\venv\Scripts\python.exe -m pytest -q`
  - Esperado: toda a suíte passa (132 testes anteriores + novos).

- [ ] **Step 2: Rodar os testes Node.**
  - `node --test tests/js/taskforce-core.test.mjs`
  - Esperado: todos passam (14 anteriores + novos).

- [ ] **Step 3: Conferir dados reais no backend.**
  - Com `.\venv\Scripts\python.exe`, chamar `carregar_tabela_frete()`/`montar_indice_km` e verificar: 720 faixas; cobertura de custo; `BITREM` sem correspondência; margem ~23,6% nas faixas; nenhum valor negativo na tabela. Reportar contagens atuais.

- [ ] **Step 4: Rebuild e QA no navegador.**
  - `docker compose up -d --build spots_web` (subir `spots_redis`/`spots_monitor` se necessário) e aguardar saúde.
  - Acessar `http://localhost:1136` com as credenciais locais (`admin` / `admin123`), validar:
    - Visão Geral: período padrão 30 dias, troca 7/30/90/Tudo, 6 KPIs, evolução/composição nos 3 modos, top 5 oportunidades clicável levando ao Task Force filtrado, últimos pedidos, monitor recolhido.
    - Task Force: filtros de veículo/origem (incluindo clique em Oportunidade preenchendo selects/URL), faixa financeira, evolução com 4 métricas, status com 3 métricas, oportunidades nas 3 dimensões, tabela/ordenação por custo/margem, drawer com preço/margem/fonte/faixa/ranking/status, CSV contendo as colunas novas, heatmap removido.
    - Sem erros no console; links/URLs preservam filtros e período.

- [ ] **Step 5: Conferir `git status` e commits.**
  - Garantir que `README.md` continua apenas como alteração do usuário (não commitar) e que não há `push`.
  - Commits locais esperados das Tasks 1–7 (ou squash local se desejado pelo usuário, sem push). Reportar hash, testes e resultados do QA.
