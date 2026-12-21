# Valor do spot por faixa de KM — design

## Objetivo

Substituir a consulta da planilha financeira (`TASKFORCE_SHEET_ID`) por uma tabela local de frete baseada em **perfil de veículo + faixa de KM**, usando o Excel `V2 - Tabela de Frete - Transf Spot & Task Force - 3ZX.xlsx`.

## Comportamento

- O valor explícito no e-mail continua tendo prioridade.
- Sem valor no e-mail, o sistema consulta a tabela local pela faixa de KM que contém `km_rota`.
- A tabela tem 12 perfis e 60 faixas de 50 km, de 0 a 3000 km.
- `CARRETA - EXPRESSA` e `TRUCK - EXPRESSA` são normalizados para `Carreta (Rota Expressa)` e `Truck (Rota Expressa)`.
- Veículo ausente na tabela, KM ausente/inválido ou KM acima de 3000 retornam valor nulo com status específico.
- `forcar_tabela=1` recarrega o arquivo local, mantendo o cache de 10 minutos e a última leitura boa em caso de falha.

## Fonte e configuração

- O arquivo `data/tabela_frete_spot_taskforce.xlsx` é versionado no repositório e montado read-only no container.
- `TASKFORCE_TABELA_FRETE` permite apontar para outro caminho.
- A leitura usa `openpyxl`.
- `TASKFORCE_SHEET_ID`, `TASKFORCE_SHEET_TAB` e o volume de credenciais do `spots_web` deixam de ser usados.
- A fonte continua exposta como `valor_spot_fonte="tabela"` para compatibilidade da API; a interface passa a exibir “Faixa de KM”.

## Fora de escopo

- Corrigir eventuais anomalias nos valores do Excel.
- Criar fallback automático de `BITREM` para `Carreta`.
- Alterar a prioridade do valor explícito do e-mail.
