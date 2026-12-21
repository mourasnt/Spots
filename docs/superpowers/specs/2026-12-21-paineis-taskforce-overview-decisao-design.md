# Painéis de decisão — Visão Geral gerencial e Task Force analítico

Data: 2026-12-21
Status: rascunho para aprovação

## 1. Contexto e objetivo

O Task Force hoje já calcula o valor de cada rota pela tabela de frete (veículo + faixa de
KM), mas a tela mostra só receita e o dashboard da Visão Geral é uma lista resumida de
pedidos. A planilha local também traz **Custo motorista**, **Posição Ranking** e
**Status_Distância**, o que permite falar de margem.

Este trabalho reorganiza as duas telas em torno de decisões:

- **Visão Geral**: tela gerencial. Em um olhar: volume de pedidos, aceite, dinheiro que
  entrou, dinheiro que ficou de fora, margem e o que está aguardando resposta.
- **Task Force**: hub de análise para decidir **quais rotas/origens/veículos começar a
  pegar spot** e onde está a margem.

Dados atuais (21/09 a 16/12/2026): 88 PRLs, 99 rotas, 95 rotas não aceitas e 4 aceitas,
0 aguardando; nenhuma rota com valor vindo de e-mail (todas "Conforme tabela"); 1 rota
`BITREM` sem correspondência na tabela; 59 e-mails de spot regular sem KM/valor.

## 2. Decisões e dados mínimos (decision-first)

### Visão Geral — “a operação está saudável e preciso agir em algo agora?”

| Pergunta | Informação | Dados usados |
|---|---|---|
| Preciso agir agora? | Pedidos aguardando resposta (+ R$ em aberto) | `status`, `valor_spot` |
| O volume/aceite está bom? | Pedidos e taxa de aceite vs. período anterior | `recebido_em`, `status` |
| Quanto entrou x ficou de fora? | Receita aceita, receita recusada, margem aceita | `valor_spot`, `custo_motorista`, `status` |
| Está evoluindo? | Evolução por dia/semana | `recebido_em`, status, valor/custo/margem |
| O monitor está vivo? | Redis, último scan | `/api/status` |

### Task Force — “quais rotas/origens/veículos começar a pegar spot e onde está a margem?”

| Pergunta | Informação | Dados usados |
|---|---|---|
| Onde estou deixando margem? | Ranking **Oportunidades** por origem × veículo, veículo e origem (margem recusada) | `origem`, `perfil_veiculo`, `status`, `margem_spot` |
| Como está cada corte? | Filtros de período, status, veículo, origem + busca; KPIs operacionais e financeiros | todos |
| O que está acontecendo ao longo do tempo? | Evolução e composição por status com métrica Pedidos/Receita/Custo/Margem | `recebido_em`, status, valores |
| Por que esse preço? | Drawer da rota: receita, custo, margem, KM, faixa, ranking, status distância e motivo quando falta valor | campos novos |
| Levar para análise externa | CSV com receita, custo, margem e metadados | idem |

### Dados que ficam de fora (para não poluir)

- **Na Visão Geral**: custo separado, margem % como KPI próprio, rankings extensos,
  heatmap, contadores técnicos (nº de origens, e-mails processados) — estes viram um
  bloco técnico recolhido no rodapé.
- **No Task Force**: filtros/colunas de material, ajudantes, quantidade de viagens e
  faixa de KM (seguem apenas no drawer/CSV); gráfico de ritmo (heatmap) sai do grid.
- **Spots regulares (leilão)**: só entram como contador no rodapé técnico da Visão Geral.
  Não têm KM nem valor, então não participam de receita/margem.

## 3. Abordagens consideradas

1. **Agregação no cliente (escolhida)** — `/api/taskforce` continua devolvendo os
   pedidos enriquecidos; o frontend filtra e agrega. Volume atual (~100 PRLs, teto de
   paginação 200) cabe com folga; reaproveita `taskforce-core.js` testável em Node e
   dispensa novos endpoints. Custo: se a base crescer muito (milhares de PRLs), o
   carregamento fica pesado.
2. **Endpoints de análise no servidor** — mais escalável, porém cria contrato novo de
   API, duplica os filtros hoje client-side e aumenta o escopo agora. Fica para quando
   o volume justificar.
3. **Separar o Task Force em abas (Pedidos | Rentabilidade | Rotas)** — reduz densidade
   por tela, mas esconde correlações e adiciona navegação. A página única com filtros no
   topo e blocos bem definidos já resolve.
4. **Visão Geral completa (espelho do Task Force)** — polui a leitura gerencial.
   Escolhida a versão enxuta.

## 4. Modelo de dados (extensão da tabela e da API)

### 4.1 Excel e loader (`taskforce/valores.py`)

Aba `Tabela de Frete`, linha 2 de cabeçalho, colunas:

| Coluna | Campo | Obrigatório |
|---|---|---|
| C — Veículo | `veiculo` | sim |
| D — Status_Distância | `status_distancia` | não |
| E — Distância_Início_Km | `km_inicio` | sim |
| F — Distância_Fim_Km | `km_fim` | sim |
| H — Tarifa | `valor` | sim |
| I — Posição Ranking | `ranking` | não |
| J — Custo motorista | `custo` | sim |

- Cabeçalhos localizados por `normalizar_chave` (acentos/pontuação/caixa ignorados).
- `carregar_tabela_frete()` devolve dicionários
  `{veiculo, km_inicio, km_fim, valor, custo, ranking, status_distancia}`.
  `valor` e `custo` passam por `parse_money` (2 casas); `ranking` e `status_distancia`
  são texto limpo ou `None`.
- `FaixaKm` ganha `custo`, `ranking`, `status_distancia` (continua `frozen`).
- `IndiceFaixasKm.resolver(veiculo, km)` passa a devolver `(FaixaKm | None, status)`:
  1. veículo normalizado inexistente → `sem_correspondencia`;
  2. KM ausente/inválido → `sem_km`;
  3. veículo sem faixa com valor válido → `sem_valor_valido`;
  4. nenhuma faixa contém o KM (inclusivo nas pontas) → `km_fora_faixa`;
  5. faixas casadas com preços distintos `(valor, custo)` → `ambiguo`;
  6. caso contrário → `(faixa, "ok")`.
- Aliases de veículo continuam: `CARRETA - EXPRESSA` → `Carreta (Rota Expressa)`;
  `TRUCK - EXPRESSA` → `Truck (Rota Expressa)`.
- `montar_indice_km`, cache de 10 min, `forcar_tabela=1` e fallback para última leitura
  boa ficam como estão.

### 4.2 Campos novos por rota em `/api/taskforce`

Além dos atuais `valor_spot`, `valor_spot_fonte`, `valor_spot_status`:

| Campo | Tipo | Regra |
|---|---|---|
| `veiculo_tabela` | string \| null | nome canônico do veículo na faixa casada (ex.: `Truck (Rota Expressa)`); null sem faixa |
| `custo_motorista` | number \| null | custo da faixa casada; null sem faixa |
| `margem_spot` | number \| null | `round(valor_spot - custo_motorista, 2)`; null se faltar valor ou custo |
| `margem_spot_percentual` | number \| null | `round(margem_spot / valor_spot * 100, 2)`; null se `valor_spot <= 0` |
| `posicao_ranking` | string \| null | ex.: `Target SPOT`, `1º Ranking` |
| `status_distancia` | string \| null | ex.: `Curta distância` |
| `faixa_km_inicio` / `faixa_km_fim` | number \| null | limites da faixa casada |

Regras de resolução:

- **Receita**: valor explícito do e-mail tem prioridade (`valor_spot_fonte="email"`,
  `valor_spot_status="ok"`); senão usa a tarifa da faixa (`fonte="tabela"`).
- **Custo e margem**: sempre vêm da consulta por veículo + KM, mesmo quando a receita
  veio do e-mail. Se a consulta falhar (sem KM, veículo fora da tabela etc.), a receita
  do e-mail permanece e custo/margem/ranking/faixa ficam `null`.
- Sem provedor ou tabela indisponível: `valor_spot_status="tabela_indisponivel"`.
- `valor_spot_status` continua descrevendo a receita; os status de falha da tabela só
  aparecem quando não há valor de e-mail.
- `margem_spot_percentual` é percentual (0–100), não fração.
- **Margem negativa é valor válido** (e-mail com receita menor que o custo da faixa ou
  custo maior que tarifa no Excel): `margem_spot` e `margem_spot_percentual` saem
  negativos, sem piso em zero.

Sem novos parâmetros ou endpoints em `/api/taskforce` e `/api/status`.

### 4.3 Convenções numéricas (decisões do design)

- **Percentuais**: campos com sufixo `Percentual`/`margemPercentual` usam escala 0–100
  (ex.: `23.64`); os campos legados `taxaAceite` e `cobertura` continuam em fração 0–1.
- **Margem agregada**: `margemTotal = soma das margens` (inclui negativas). O percentual
  agregado é `margemTotal / receitaComMargem * 100`, onde `receitaComMargem` é a receita
  apenas das rotas que têm custo/margem (rotas com receita de e-mail sem faixa casada
  não diluem o percentual). `margemPercentual` é `null` se `receitaComMargem <= 0`.
- **Médias**: seguem os mesmos denominadores de “por spot com valor” já usados hoje:
  `mediaMargemPorSpot = margemTotal / rotasComMargem`;
  `ticketMedio = receitaTotal / rotasComValor`;
  `margemMedia = margemTotal / rotasComMargem`.
- **Visuais**: KPIs, ranking (números e ordenação), tabela e CSV incluem margens
  negativas aritmeticamente. Os gráficos que representam magnitude (evolução, rosca e
  barras de Oportunidades) deixam rotas com margem negativa fora do desenho e exibem o
  aviso “N rota(s) com margem negativa fora do gráfico” quando houver.

## 5. Regras de agregação (`static/js/taskforce-core.js`)

Funções novas, mantendo as exportadas atuais (`resumir`, `resumirValores`,
`rankingRotas*`, `agruparSerie*`, `filtrarPedidos`, `paraCsv` etc.):

- **`custoRota(rota)` / `margemRota(rota)`**: leem números dos campos novos; `null` para
  ausentes/inválidos.
- **Normalização de origem**: chave alfanumérica minúscula sem acentos
  (`"SOC - SP25"`, `"SOC-SP25"` → `socsp25`). Rótulo exibido = grafia mais frequente do
  grupo (empate: a lexicograficamente menor).
- **Normalização de veículo**: mesma chave dos aliases da tabela (`carretaexpressa` →
  `carretarotaexpressa`, `truckexpressa` → `truckrotaexpressa`). Rótulo exibido =
  `veiculo_tabela` quando houver; senão texto cru limpo. Perfis expresso e comum são
  grupos distintos.
- **`resumirValores(docs)`** ganha: `custoTotal`, `custoAceito`, `custoNaoAceito`,
  `custoAguardando`, `margemTotal`, `margemAceita`, `margemNaoAceita`,
  `margemAguardando`, `receitaComMargem`, `margemPercentual`, `rotasComMargem`,
  `mediaMargemPorSpot`. Mantém todas as chaves atuais. Percentual agregado e médias
  seguem a seção 4.3.
- **`rankingOportunidades(docs, dimensao, limite)`**:
  - `dimensao`: `"origem_veiculo"` (padrão), `"origem"` ou `"veiculo"`.
  - Agrupa rotas individuais; ignora grupos sem nenhuma rota com margem.
  - Item: `{chave, rotulo, subrotulo, pedidos, aceitos, naoAceitos, aguardando,
    taxaAceite, rotasComValor, rotasComMargem, receitaTotal, receitaRecusada,
    custoTotal, custoRecusado, margemTotal, margemRecusada, ticketMedio, margemMedia}`.
  - `ticketMedio = receitaTotal / rotasComValor` e
    `margemMedia = margemTotal / rotasComMargem` (null quando o denominador é 0).
  - Ordena por `margemRecusada` desc, depois `margemTotal` desc, depois rótulo
    (`pt-BR`). `limite` padrão 8.
  - `rotulo` = origem ou veículo (ou `"Origem × Veículo"`); `subrotulo` = o outro eixo.
- **`agruparSerieMetrica(docs, granularidade, metrica)`**: `metrica` em
  `"pedidos" | "receita" | "custo" | "margem"`; buckets por dia/semana (SP) com
  `aceito`, `naoAceito`, `aguardando`, `total` (contagens ou R$ arredondados).
- **`distribuicaoStatus(docs, metrica)`**: `{total, valores: {aceito, nao_aceito,
  aguardando_resposta}}` para a mesma lista de métricas (sem `custo` na Visão Geral).
- **`filtrarPedidos(docs, filtros)`** aceita também `veiculo` e `origem` (chaves
  normalizadas). Um pedido casa se **qualquer rota** casar; os valores do pedido
  continuam sendo os de todas as suas rotas (mesma semântica da busca atual).
- **`opcoesFiltro(docs)`** → `{veiculos: [{chave, rotulo}], origens: [{chave, rotulo}]}`
  ordenados por rótulo.
- **`paraCsv(docs)`**: colunas atuais na mesma ordem + ao final
  `Custo motorista (R$)`, `Margem do spot (R$)`, `Margem (%)`, `Posição ranking`,
  `Status distância`, `Faixa KM (km)`. Valores ausentes viram célula vazia; dinheiro
  com 2 casas, percentual com 2 casas, faixa como `inicio-fim` (ex.: `151-200`).

## 6. Visão Geral — tela gerencial (`templates/overview.html`, `static/js/overview.js`)

Estrutura de cima para baixo, com período selecionável (`7`, `30`, `90`, `Tudo`;
padrão **30 dias**) e registro “Atualizado em …”:

1. **Faixa “Resumo do período”** (6 indicadores):
   - Pedidos (dica: variação % vs. período anterior);
   - Taxa de aceite (dica: variação em pontos percentuais);
   - Receita aceita;
   - Receita recusada (dica: “deixei de fazer”);
   - Margem aceita (dica: percentual sobre a receita aceita);
   - Aguardando resposta (dica: R$ em aberto quando houver).
2. **Evolução** (barras empilhadas por status): alternador `Pedidos | Receita |
   Margem`; granularidade diária até 30 dias, semanal acima.
3. **Composição por status** (rosca): mesmo alternador `Pedidos | Receita | Margem`.
4. **Duas colunas**: “Onde está a margem recusada” (top 5 `rankingOportunidades`
   `origem_veiculo`, clicável para abrir o Task Force já filtrado) e “Últimos pedidos”
   (5 mais recentes, link para o Task Force).
5. **Rodapé técnico recolhido** (`<details>` “Monitor e dados”): Redis, origens
   configuradas, spots regulares processados, Task Force em acompanhamento e último
   scan — reaproveita `/api/status` e os IDs atuais quando possível.

Estados: carregando, erro com “Tentar novamente”, vazio (sem pedidos no período) e
recorte sem valores.

## 7. Task Force — hub analítico (`templates/taskforce.html`, `static/js/taskforce.js`)

### Filtros (topo)

- Mantém: período (7/30/90/Tudo + datas), status (Todos/Aceito/Não aceito/Aguardando),
  busca e “Limpar filtros”.
- Adiciona: selects **Veículo** e **Origem** populados por `opcoesFiltro` (opção “Todos”
  no topo). Estado refletido na URL (`veiculo`, `origem`) junto dos parâmetros atuais;
  `Limpar filtros` volta ambos para “Todos”.

### KPIs

- **Faixa Operação** (atual, inalterada): Pedidos, Taxa de aceite, Aceitos, Não aceitos,
  Aguardando, Tempo médio de resposta.
- **Faixa Financeiro** (substitui a faixa Valores): Receita total (dica: rotas com valor
  e, se houver, R$ em aberto), Receita aceita, Receita recusada (“Deixei de fazer”),
  Custo motorista, Margem (dica: % sobre a receita) e Ticket médio por spot.

### Grid de gráficos

- **Evolução dos pedidos** → alternador `Pedidos | Receita | Custo | Margem`, usando
  `agruparSerieMetrica`; legenda por status; tabela alternativa em `<details>` mantida.
- **Composição por status** → alternador `Pedidos | Receita | Margem`.
- **Oportunidades** (substitui “Rotas em destaque”): ranking de `rankingOportunidades`
  com alternador de dimensão `Origem × veículo | Veículo | Origem`, ordenado por margem
  recusada; cada linha mostra rótulo, sub-rótulo, nº de pedidos, taxa de aceite, margem
  recusada (valor + barra) e margem total. Clique na linha aplica os filtros de origem
  e/ou veículo correspondentes na tela e rola até a tabela.
- **Heatmap “Ritmo da operação”** é removido do grid (não serve à decisão de rota/margem).

### Tabela de pedidos

- Colunas: PRL, Status, Recebido, Corredor(es), **Valor** (receita), **Custo**, **Margem**
  (com % em linha secundária), Resposta, Prazo.
- Ordenação: `valor` como hoje; adiciona `custo` e `margem` à lista de campos ordenáveis.
- Totais por pedido = soma das rotas do pedido; ausentes aparecem como “—”.
- Paginação e contagem de resultados permanecem.

### Drawer do pedido

- Cartão de cada rota ganha bloco “Preço e margem”: Receita (com fonte E-mail / Faixa de
  KM), Custo motorista, Margem (R$ e %), KM da rota, Veículo (canônico quando houver),
  Faixa de KM (`inicio–fim km`), Posição ranking e Status distância.
- Quando não há valor: motivos atuais + novos (`sem_km`, `km_fora_faixa`) na linguagem
  atual do drawer.
- Quando há receita de e-mail sem faixa casada: mostra a receita e informa que
  custo/margem não estão disponíveis para a rota.
- Demais blocos (timeline, evidência da resposta, dados do e-mail) ficam como estão.

### Exportação CSV

- Botão existente passa a usar o `paraCsv` estendido.

## 8. Casos de borda

- KM exatamente no limite superior/inferior da faixa pertence à faixa (inclusivo).
- KM > 3000 ou fora das faixas → `km_fora_faixa`, sem valor; rota ainda conta em pedidos
  e taxa de aceite.
- Veículo sem correspondência (`BITREM` hoje) → `sem_correspondencia`, sem valor, custo
  ou margem; não gera grupo em Oportunidades.
- Pedido com múltiplas rotas: pedidos/valores somam as rotas; filtros de origem/veículo
  casam o pedido se qualquer rota casar; Oportunidades conta cada rota no seu grupo.
- Receita vinda de e-mail com tabela indisponível: valor presente, margem ausente.
- Tabela ausente/corrompida: cache mantém última leitura boa; sem leitura prévia,
  `tabela_indisponivel` e KPIs financeiros mostram “—”.
- Período sem pedidos: estados vazios em todos os blocos, sem divisão por zero.

## 9. Testes

- **Python (`tests/test_taskforce_valores.py`)**: leitura de custo/ranking/status
  distância do Excel real; faixa inclusiva; aliases expressos; `sem_km`,
  `km_fora_faixa`, `sem_correspondencia`, `ambiguo`; e-mail com prioridade e margem
  usando custo da tabela; e-mail sem faixa casada (margem nula); campos novos no
  endpoint `/api/taskforce`; cache/`forcar_tabela` inalterados.
- **Node (`tests/js/taskforce-core.test.mjs`)**: normalização de origem/veículo;
  `resumirValores` estendido (incluindo margem negativa, `receitaComMargem` e
  `margemPercentual`); `rankingOportunidades` nas três dimensões, ordenação e
  denominadores; `agruparSerieMetrica` e `distribuicaoStatus` para as quatro métricas;
  `filtrarPedidos` com veículo/origem; `opcoesFiltro`; `paraCsv` com colunas novas e
  células vazias.
- **Páginas (`tests/test_app_pages.py`)**: templates contêm os novos IDs/rótulos
  essenciais das duas telas.
- Testes existentes de `taskforce.js`/páginas não devem quebrar; ajustes mínimos quando
  o rótulo/estrutura mudar.

## 10. Fora de escopo

- Incluir spots regulares (leilão) em análises de valor/margem; alterar
  `monitor_leiloes.py`, Evolution ou planilhas Google.
- Endpoints de agregação no servidor, persistência de métricas ou exportação Excel.
- Corrigir anomalias do Excel, criar fallback de `BITREM` ou mudar a prioridade do valor
  de e-mail.
- Planejamento de capacidade (heatmap) e filtros por material/ajudantes/faixa de KM.
- Redesenho visual global (paleta, navegação, login, Origens).

## 11. Arquivos afetados (previstos)

- `taskforce/valores.py`, `tests/test_taskforce_valores.py`
- `static/js/taskforce-core.js`, `tests/js/taskforce-core.test.mjs`
- `static/js/taskforce.js`, `templates/taskforce.html`
- `static/js/overview.js`, `templates/overview.html`
- `static/css/app.css`
- `tests/test_app_pages.py`
