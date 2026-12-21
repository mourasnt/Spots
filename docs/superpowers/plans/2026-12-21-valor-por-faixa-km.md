# Valor por faixa de KM — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Trocar a planilha financeira por uma tabela local de frete consultada por veículo e faixa de KM.

**Architecture:** Um loader `openpyxl` lê o Excel versionado e monta um índice de faixas por veículo. O resolvedor mantém prioridade do e-mail, aplica aliases de veículos expressos e devolve status específicos para KM/veículo ausentes. API e frontend continuam consumindo os mesmos campos.

**Tech Stack:** Python 3.11, Flask, openpyxl, pytest, JavaScript puro.

**Spec:** `docs/superpowers/specs/2026-12-21-valor-por-faixa-km-design.md`

## Global Constraints

- Não alterar o valor explícito do e-mail como prioridade.
- Manter `valor_spot_fonte="tabela"` na API.
- Manter cache de 10 minutos e fallback para a última leitura boa.
- Não usar a planilha financeira do Google Sheets para valores.
- Não corrigir os valores do Excel anexado.

## Review Focus

- KM exatamente no limite da faixa deve cair na faixa correta.
- KM acima de 3000 deve retornar status próprio, não valor errado.
- Veículo expresso deve casar com a variante expressa da tabela.
- Veículo inexistente deve retornar sem correspondência.
- Arquivo ausente/corrompido deve preservar a última leitura boa.

---

### Task 1: Loader e índice por faixa de KM

**Files:**
- Create: `data/tabela_frete_spot_taskforce.xlsx`
- Modify: `taskforce/valores.py`
- Modify: `requirements.txt`
- Test: `tests/test_taskforce_valores.py`

**Interfaces:**
- Produces: `carregar_tabela_frete(caminho=None) -> list[dict]`
- Produces: `montar_indice_km(linhas) -> IndiceFaixasKm`
- Produces: `IndiceFaixasKm.resolver(veiculo, km) -> tuple[float | None, str]`

- [ ] **Step 1: Copy the attached Excel to `data/tabela_frete_spot_taskforce.xlsx` and add `openpyxl` to `requirements.txt`.**
- [ ] **Step 2: Write failing tests for band limits, express aliases, unknown vehicle, missing KM and KM above 3000.**
- [ ] **Step 3: Implement the loader reading sheet `Tabela de Frete`, header row 2, columns C/E/F/H.**
- [ ] **Step 4: Implement `IndiceFaixasKm` with normalized vehicle aliases and inclusive bands.**
- [ ] **Step 5: Run `pytest tests/test_taskforce_valores.py -q` and commit.**

### Task 2: Resolvedor, status e API

**Files:**
- Modify: `taskforce/valores.py`
- Modify: `taskforce/api.py` (only if status mapping is needed)
- Test: `tests/test_taskforce_valores.py`

**Interfaces:**
- Consumes: `IndiceFaixasKm.resolver(veiculo, km)`.
- Produces: `resolver_valor_rota(rota, provedor=None, forcar=False)` unchanged in signature.

- [ ] **Step 1: Write failing tests for email priority, table lookup by KM, `sem_km`, `km_fora_faixa` and `sem_correspondencia`.**
- [ ] **Step 2: Replace the origin/destination lookup with vehicle + KM.**
- [ ] **Step 3: Keep `ProvedorValoresTabela` cache semantics and update `criar_provedor_padrao()` to use the local file.**
- [ ] **Step 4: Run `pytest tests/test_taskforce_valores.py tests/test_taskforce_api.py -q` and commit.**

### Task 3: Configuração Docker e remoção do Google Sheets de valores

**Files:**
- Modify: `docker-compose.yaml`
- Modify: `.env.example`
- Modify: `Dockerfile` (copy `data/` if needed)
- Test: `tests/test_taskforce_valores.py`

- [ ] **Step 1: Add `TASKFORCE_TABELA_FRETE` and the read-only volume to `spots_web`.**
- [ ] **Step 2: Remove `TASKFORCE_SHEET_ID`, `TASKFORCE_SHEET_TAB` and the `credentials_sheets.json` volume from `spots_web`.**
- [ ] **Step 3: Document the new variable in `.env.example`.**
- [ ] **Step 4: Run the full Python suite and commit.**

### Task 4: Frontend, CSV e testes JS

**Files:**
- Modify: `static/js/taskforce.js`
- Modify: `static/js/taskforce-core.js`
- Test: `tests/js/taskforce-core.test.mjs`

- [ ] **Step 1: Update the drawer source label to “Faixa de KM” and add reasons for `sem_km` and `km_fora_faixa`.**
- [ ] **Step 2: Keep CSV output and source labels consistent.**
- [ ] **Step 3: Update Node tests and run `node --test tests/js/taskforce-core.test.mjs`.**

### Task 5: Validação final e QA

- [ ] **Step 1: Run `.\venv\Scripts\python.exe -m pytest -q`.**
- [ ] **Step 2: Run `node --test tests/js/taskforce-core.test.mjs`.**
- [ ] **Step 3: Rebuild `spots_web`, restart the stack and confirm values on `http://localhost:1136/taskforce`.**
- [ ] **Step 4: Verify 99 current routes now resolve by KM and report the counts.**
