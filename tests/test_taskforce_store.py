from datetime import datetime, timedelta, timezone

from taskforce.store import TaskForceStore


def _rota(rota="LSP-126", origem="SOC SP33", destino="LSP-126", jira="PRL-5057", extra=None):
    campos = {"Rota": rota, "Origem": origem, "Destino": destino, "JIRA": jira}
    if extra:
        campos.update(extra)
    return {
        "rota": rota,
        "origem": origem,
        "destino": destino,
        "jira": jira,
        "tipo_operacao": "Task Force",
        "campos": campos,
    }


def _registrar(store, agora, prl="PRL-5057", thread_id="t1", message_id="m1", recebido=None, rotas=None):
    recebido = recebido or datetime(2026, 12, 16, 13, 23, tzinfo=timezone.utc)
    return store.registrar_pedido(
        prl=prl,
        thread_id=thread_id,
        message_id=message_id,
        assunto="Transferência Spot PRL-5057 | LSP-126 | 21/12/2026",
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        recebido_em=recebido,
        rotas=rotas if rotas is not None else [_rota()],
        agora=agora,
    )


def test_registrar_pedido_cria_documento_com_prazo_e_janela(redis_client, agora):
    store = TaskForceStore(redis_client)
    recebido = datetime(2026, 12, 16, 13, 23, tzinfo=timezone.utc)

    doc = _registrar(store, agora, recebido=recebido)

    assert doc["prl"] == "PRL-5057"
    assert doc["status"] == "aguardando_resposta"
    assert doc["recebido_em"] == recebido.isoformat()
    assert doc["prazo_resposta_em"] == (recebido + timedelta(hours=1)).isoformat()
    assert doc["monitorado_ate"] == (recebido + timedelta(days=7)).isoformat()
    assert doc["rotas"][0]["id"] == "PRL-5057-01"
    assert doc["threads"] == [
        {
            "thread_id": "t1",
            "message_ids": ["m1"],
            "mensagens_avaliadas": [],
            "recebido_em": recebido.isoformat(),
        }
    ]
    assert doc["resposta"] is None
    assert doc["atualizado_em"] == agora.isoformat()
    assert doc["verificacao_final_em"] is None
    assert store.obter("PRL-5057") == doc
    assert store.listar() == [doc]


def test_mesma_thread_adiciona_rota_nova_e_nao_duplica_identica(redis_client, agora):
    store = TaskForceStore(redis_client)
    _registrar(store, agora)

    doc = _registrar(
        store,
        agora,
        message_id="m2",
        rotas=[
            _rota(),
            _rota(rota="LSP-127", destino="LSP-127", extra={"Data da coleta": "22/12/2026"}),
        ],
    )

    assert [r["id"] for r in doc["rotas"]] == ["PRL-5057-01", "PRL-5057-02"]
    assert doc["rotas"][1]["rota"] == "LSP-127"
    assert len(doc["threads"]) == 1
    assert doc["threads"][0]["message_ids"] == ["m1", "m2"]
    assert len(store.listar()) == 1


def test_outra_thread_mescla_rotas_preserva_aceite_e_estende_janela(redis_client, agora):
    store = TaskForceStore(redis_client)
    recebido_antigo = datetime(2026, 12, 10, 10, 0, tzinfo=timezone.utc)
    _registrar(store, agora, recebido=recebido_antigo)

    aceito = store.obter("PRL-5057")
    aceito["status"] = "aceito"
    aceito["resposta"] = {"message_id": "r1", "remetente": "pessoa@3zx.com.br"}
    store.salvar(aceito, agora)

    recebido_novo = datetime(2026, 12, 18, 10, 0, tzinfo=timezone.utc)
    doc = _registrar(
        store,
        agora,
        thread_id="t2",
        message_id="m3",
        recebido=recebido_novo,
        rotas=[_rota(rota="LSP-200", destino="LSP-200", extra={"Data da coleta": "23/12/2026"})],
    )

    assert doc["status"] == "aceito"
    assert doc["resposta"] == {"message_id": "r1", "remetente": "pessoa@3zx.com.br"}
    assert [t["thread_id"] for t in doc["threads"]] == ["t1", "t2"]
    assert [r["id"] for r in doc["rotas"]] == ["PRL-5057-01", "PRL-5057-02"]
    assert doc["monitorado_ate"] == (recebido_novo + timedelta(days=7)).isoformat()


def test_listar_ordena_do_mais_recente_para_o_mais_antigo(redis_client, agora):
    store = TaskForceStore(redis_client)
    _registrar(
        store,
        agora,
        prl="PRL-1000",
        recebido=datetime(2026, 12, 15, 10, 0, tzinfo=timezone.utc),
        rotas=[_rota(jira="PRL-1000")],
    )
    _registrar(
        store,
        agora,
        prl="PRL-2000",
        recebido=datetime(2026, 12, 17, 10, 0, tzinfo=timezone.utc),
        rotas=[_rota(jira="PRL-2000")],
    )

    assert [d["prl"] for d in store.listar()] == ["PRL-2000", "PRL-1000"]


def test_processed_emails_e_idempotente(redis_client):
    store = TaskForceStore(redis_client)

    assert store.email_avaliado("m1") is False
    store.marcar_email_avaliado("m1")
    store.marcar_email_avaliado("m1")
    assert store.email_avaliado("m1") is True


def test_checkpoint_do_ultimo_scan_preserva_utc(redis_client):
    store = TaskForceStore(redis_client)
    quando = datetime(2026, 12, 18, 15, 0, 0, 123000, tzinfo=timezone.utc)

    assert store.obter_ultimo_scan() is None
    store.salvar_ultimo_scan(quando)

    assert store.obter_ultimo_scan() == quando


def test_janela_inicial_concluida_marca_e_consulta(redis_client):
    store = TaskForceStore(redis_client)
    quando = datetime(2026, 12, 18, 15, 0, 0, 123000, tzinfo=timezone.utc)

    assert store.janela_inicial_concluida() is False
    store.marcar_janela_inicial_concluida(quando)

    assert store.janela_inicial_concluida() is True


def test_janela_inicial_concluida_ignora_marca_de_escopo_antigo(redis_client):
    from taskforce.store import CHAVE_JANELA_INICIAL_CONCLUIDA

    store = TaskForceStore(redis_client)
    redis_client.set(CHAVE_JANELA_INICIAL_CONCLUIDA, "2026-12-21T20:29:04.717303+00:00")

    assert store.janela_inicial_concluida() is False
