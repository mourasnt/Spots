# Monitoramento de Spots Task Force — Desenho

## Intent

O sistema já monitora e-mails de leilão da Shopee, guarda os spots regulares no Redis e os envia ao WhatsApp. Esta mudança adiciona o monitoramento dos **Spots Task Force**: pedidos recebidos por e-mail que devem ser guardados no Redis, classificados como aceitos ou não, e **nunca enviados ao WhatsApp**.

Um PRL (código `PRL-<número>`) é aceito quando uma pessoa com e-mail `@3zx.com.br` responde de verdade na thread do pedido. Sem resposta válida, não é aceito. A confirmação posterior do time de Procurement não é acompanhada.

## Goal

Monitorar os pedidos de Task Force no Gmail, registrar cada rota Task Force no Redis e expor os registros por uma API JSON autenticada.

## Non-goals

- Enviar Task Force ao WhatsApp.
- Tela no painel Flask.
- Enviar e-mails ou responder threads.
- Acompanhar o segundo e-mail de confirmação do Procurement.
- Importar histórico anterior à janela inicial de 48 horas.
- Trocar Redis por Postgres ou MongoDB.
- Alterar o funcionamento dos spots regulares, exceto uma proteção explícita contra linhas Task Force.

## Domain facts (verificados no Gmail)

- Task Force **não** é identificado pelo assunto nem pela frase padrão "Transferência Spot & Task Force". O marcador confiável é a coluna **"Tipo de operação"** da tabela do corpo, com valor **"Task Force"** (sem diferenciar maiúsculas/acentos).
- O PRL aparece no assunto, na coluna **JIRA** da linha e no nome do anexo. Forma canônica: `PRL-5057`.
- A ordem e o conjunto de colunas variam entre e-mails; as colunas devem ser mapeadas pelo nome do cabeçalho.
- Os pedidos chegam via grupo Operação (`operacao@3zx.com.br`). Respostas de pessoas da 3ZX aparecem como mensagens separadas na mesma thread.
- O e-mail informa prazo de 1 hora e que o aceite só vale após o 2º e-mail do Procurement. Por decisão do usuário, **qualquer resposta real de uma pessoa `@3zx.com.br` na thread vale como aceite**, inclusive resposta atrasada encontrada dentro da janela de acompanhamento.

## Decisões

### Armazenamento
- Redis já existente (NoSQL), persistido pelo volume `spots_redis_data`.
- Chaves novas, sem alterar as chaves dos spots regulares:
  - `taskforce:prl:<PRL>`: documento JSON do PRL.
  - `taskforce:prls`: sorted set com PRLs ordenados por recebimento (mais recente primeiro).
  - `taskforce:processed_emails`: set de IDs de e-mails de pedido já avaliados.
  - `taskforce:ultimo_scan`: checkpoint ISO UTC da última busca concluída.
- Sem TTL. Sem novo container ou banco.

### Documento do PRL
Campos: `prl`, `status`, `assunto`, `remetente`, `recebido_em`, `prazo_resposta_em`, `monitorado_ate`, `threads`, `rotas`, `resposta`, `ultima_verificacao_em`, `proxima_verificacao_em`, `verificacao_final_em`, `atualizado_em`.

- `status`: `aguardando_resposta`, `aceito`, `nao_aceito`.
- `threads`: lista de `{thread_id, message_ids, mensagens_avaliadas, recebido_em}`.
- `rotas`: cada linha Task Force vira uma rota com `id` no formato `<PRL>-<sequência de 2 dígitos>`, campos normalizados (`rota`, `origem`, `destino`, `km_rota`, `data_coleta`, `horario_coleta`, `quantidade_viagens`, `perfil_veiculo`, `precisa_ajudantes`, `qtd_ajudantes`, `material`, `tipo_operacao`, `transportadora`, `valor_frete`, `solicitante`, `jira`) e `campos` com todos os cabeçalhos/valores brutos.
- `resposta`: `null` ou `{message_id, remetente, nome, recebido_em, trecho}`.

### Identificação e parsing
- Buscar e-mails de pedido com remetente do grupo Operação e assunto "Transferência Spot".
- Ignorar assuntos que começam com `Re:`/`Fwd:` na descoberta de novos pedidos.
- Em cada tabela, localizar a linha de cabeçalho que contenha "Tipo de operação" e mapear colunas por cabeçalho normalizado.
- Considerar apenas linhas com "Tipo de operação" = "Task Force".
- PRL da linha: coluna JIRA; se ausente, PRL do assunto. Em conflito, vale o da linha. Sem PRL válido, descartar a linha e registrar no log.
- Agrupar rotas por PRL; preservar a ordem de primeira aparição; remover linhas idênticas dentro do mesmo PRL.
- Um e-mail pode gerar registros para mais de um PRL.

### Ciclo de status
- Novo PRL: `aguardando_resposta`; prazo = `recebido_em + 1h`; `monitorado_ate = recebido_em + 7 dias`.
- A cada verificação, primeiro procurar resposta válida; só depois aplicar a regra de prazo.
- Resposta válida: remetente com domínio `3zx.com.br`, exceto `operacao@3zx.com.br` e remetentes automáticos; mensagem não pode ser rascunho; precisa ter conteúdo próprio após remover citação, assinatura e chips de menção do Gmail (`a.gmail_plusreply`).
- Uma resposta válida recebida até `monitorado_ate` muda o status para `aceito`, mesmo que descoberta depois. Vale a data de envio da mensagem, não a data da verificação.
- Sem resposta válida e com `agora >= prazo_resposta_em`, o status vira `nao_aceito`.
- `nao_aceito` continua sendo verificado por até 7 dias após o recebimento, com intervalo maior depois da primeira hora (30 min até 24h; 6h depois disso).
- Ao passar de `monitorado_ate`, fazer uma verificação final (se ainda não feita), considerar apenas respostas enviadas até `monitorado_ate` e marcar `verificacao_final_em`; depois disso o PRL não é mais verificado.
- `aceito` é final.
- Se o mesmo PRL chegar em outro e-mail/thread: acrescentar rotas novas, acrescentar a nova thread, estender `monitorado_ate` se necessário e nunca rebaixar `aceito`.

### Descoberta e checkpoint
- Primeira execução (sem checkpoint): buscar pedidos das últimas 48 horas.
- Execuções seguintes: usar `ultimo_scan - 5 min` como base da busca, para recuperar o que chegou durante uma parada do monitor sem perder a fronteira.
- Salvar o checkpoint com o instante do início da busca somente depois de processar todos os resultados. `taskforce:processed_emails` garante idempotência em reprocessamentos.

### Monitoramento
- Mesmo processo `spots_monitor`, em módulo separado (`taskforce/`), chamado a cada ciclo antes do fluxo regular, com `try/except` próprio.
- Reutiliza a autenticação Gmail do loop principal.
- O pacote `taskforce` não importa nem chama o envio de WhatsApp.
- O fluxo regular ganha uma guarda: se a tabela tiver a coluna "Tipo de operação" e a linha for "Task Force", a linha é ignorada.

### API
`GET /api/taskforce`, autenticada pela sessão Flask-Login existente, somente leitura.

Parâmetros:
- `status`: `aguardando_resposta`, `aceito` ou `nao_aceito`.
- `prl`: PRL canônico (aceita também só os dígitos).
- `rota`: substring, sem diferenciar maiúsculas/acentos, em rota/origem/destino.
- `de`, `ate`: `YYYY-MM-DD`, interpretadas no fuso `America/Sao_Paulo`, inclusivas.
- `limit` (padrão 50, 1–200) e `offset` (>= 0).

Resposta: `{success, total, resumo, items}` — `total` após filtros, `resumo` com contagem por status sobre todos os registros, `items` com os documentos do PRL. Parâmetros inválidos retornam 400 com `{success: false, error}`.

## Fora de escopo / deixado para o construtor

- Estrutura interna dos módulos, nomes de funções auxiliares e formato dos testes.
- Estratégia de cache de mensagens da thread: usar `threads.get(format="minimal")` para detectar IDs novos e `format="full"` só quando houver mensagem nova.
- Detalhes de extração de corpo MIME (multipart aninhado, base64url sem padding).
