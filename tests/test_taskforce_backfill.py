from datetime import datetime, timedelta, timezone

import pytest

from taskforce.backfill import executar_backfill
from taskforce.store import TaskForceStore
from tests.helpers import (
    CABECALHOS_TASKFORCE,
    LINHA_TASKFORCE_5057,
    montar_email_taskforce,
    montar_mensagem_gmail,
)
from tests.test_taskforce_monitor import FakeGmail, _pedido, _resposta

UTC = timezone.utc
AGORA = datetime(2026, 12, 18, 12, 0, tzinfo=UTC)


def _pedido_insumos(msg_id="msg-ins", thread_id="thread-ins", recebido_em=None):
    recebido_em = recebido_em or AGORA - timedelta(minutes=30)
    linha = list(LINHA_TASKFORCE_5057)
    linha[11] = "Transferência de Insumos"
    assunto, html = montar_email_taskforce([linha], cabecalhos=CABECALHOS_TASKFORCE)
    return montar_mensagem_gmail(
        msg_id=msg_id,
        remetente="'Ykaro' via Operação <operacao@3zx.com.br>",
        html=html,
        recebido_em=recebido_em,
        assunto=assunto,
        thread_id=thread_id,
    )


def test_backfill_aceita_resposta_historica_dentro_da_janela(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    checkpoint = AGORA - timedelta(days=2)
    store.salvar_ultimo_scan(checkpoint)
    recebido = AGORA - timedelta(days=30)
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _resposta(
            "r-historica",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(minutes=20),
        ),
        listable=False,
    )

    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "aceito"
    assert doc["resposta"]["message_id"] == "r-historica"
    assert doc["resposta"]["trecho"] == "OK, iremos atender."
    assert doc["verificacao_final_em"] is None
    assert store.email_avaliado("msg-tf") is True
    assert store.obter_ultimo_scan() == checkpoint
    assert resumo["emails_avaliados"] == 1
    assert resumo["prls_criados"] == 1
    assert resumo["aceitos"] == 1
    assert resumo["nao_aceitos"] == 0
    assert resumo["aguardando"] == 0
    query = gmail.list_calls[0]["q"]
    assert "from:operacao@3zx.com.br" in query
    assert 'subject:"Transferência Spot"' in query
    assert f"after:{int((AGORA - timedelta(days=90)).timestamp())}" in query


def test_backfill_sem_resposta_antiga_finaliza_como_nao_aceito(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = AGORA - timedelta(days=30)
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _resposta("r-alias", "Operação 3ZX <operacao@3zx.com.br>", "OK", recebido + timedelta(minutes=5)),
        listable=False,
    )
    gmail.add_message(
        _resposta("r-vazia", "Pessoa <pessoa@3zx.com.br>", "-- \nPessoa", recebido + timedelta(minutes=6)),
        listable=False,
    )

    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "nao_aceito"
    assert doc["resposta"] is None
    assert doc["verificacao_final_em"] == AGORA.isoformat()
    assert doc["proxima_verificacao_em"] is None
    assert resumo["nao_aceitos"] == 1


def test_backfill_recente_sem_resposta_mantem_aguardando_dentro_do_prazo(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = AGORA - timedelta(minutes=10)
    gmail.add_message(_pedido(recebido_em=recebido))

    executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "aguardando_resposta"
    assert doc["verificacao_final_em"] is None
    assert doc["proxima_verificacao_em"] is None


def test_backfill_entre_uma_hora_e_sete_dias_fica_nao_aceito_sem_finalizar(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = AGORA - timedelta(hours=2)
    gmail.add_message(_pedido(recebido_em=recebido))

    executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "nao_aceito"
    assert doc["verificacao_final_em"] is None


def test_backfill_ignora_resposta_enviada_depois_da_janela(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = AGORA - timedelta(days=10)
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _resposta(
            "r-tarde",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(days=7, minutes=1),
        ),
        listable=False,
    )

    executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "nao_aceito"
    assert doc["resposta"] is None
    assert doc["verificacao_final_em"] == AGORA.isoformat()


def test_backfill_monitora_insumos(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    gmail.add_message(_pedido_insumos())

    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc is not None
    assert doc["rotas"][0]["tipo_operacao"] == "Transferência de Insumos"
    assert resumo == {
        "emails_avaliados": 1,
        "prls_criados": 1,
        "prls_atualizados": 1,
        "aceitos": 0,
        "nao_aceitos": 0,
        "aguardando": 1,
    }


def test_backfill_cria_prl_para_resposta_de_insumos(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    gmail.add_message(
        _pedido_insumos(
            msg_id="msg-resp-ins",
            thread_id="thread-resp-ins",
            recebido_em=AGORA - timedelta(minutes=30),
        )
    )
    # Forçamos o assunto de resposta para exercitar o caminho de Insumos.
    mensagem = _pedido_insumos(
        msg_id="msg-resp-ins",
        thread_id="thread-resp-ins",
        recebido_em=AGORA - timedelta(minutes=30),
    )
    mensagem["payload"]["headers"] = [
        {"name": "From", "value": "'Ykaro' via Operação <operacao@3zx.com.br>"},
        {"name": "Subject", "value": "Re: Transferência Spot PRL-5057"},
    ]
    gmail.mensagens["msg-resp-ins"] = mensagem
    gmail.threads_por_id["thread-resp-ins"] = ["msg-resp-ins"]

    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc is not None
    assert resumo["prls_criados"] == 1
    assert resumo["aguardando"] == 1


def test_backfill_preserva_prl_existente_ja_avaliado(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = AGORA - timedelta(days=30)
    existente = store.registrar_pedido(
        prl="PRL-5057",
        thread_id="thread-tf",
        message_id="msg-tf",
        assunto="Transferência Spot PRL-5057",
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        recebido_em=recebido,
        rotas=[{"rota": "LSP-126", "campos": {"JIRA": "PRL-5057"}}],
        agora=AGORA,
    )
    store.marcar_email_avaliado("msg-tf")
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _resposta(
            "r-depois",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(minutes=10),
        ),
        listable=False,
    )

    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    assert store.obter("PRL-5057") == existente
    assert resumo["emails_avaliados"] == 0
    assert resumo["prls_atualizados"] == 0


def test_backfill_em_falha_nao_marca_email_e_retry_conclui(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    checkpoint = AGORA - timedelta(hours=1)
    store.salvar_ultimo_scan(checkpoint)
    recebido = AGORA - timedelta(days=30)
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _resposta(
            "r-historica",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(minutes=20),
        ),
        listable=False,
    )
    gmail.fail_thread_ids.add("thread-tf")

    with pytest.raises(RuntimeError, match="falha simulada na thread"):
        executar_backfill(gmail, store, dias=90, agora=AGORA)

    assert store.email_avaliado("msg-tf") is False
    assert store.obter_ultimo_scan() == checkpoint

    gmail.fail_thread_ids.clear()
    resumo = executar_backfill(gmail, store, dias=90, agora=AGORA)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "aceito"
    assert doc["resposta"]["message_id"] == "r-historica"
    assert len(doc["rotas"]) == 1
    assert store.email_avaliado("msg-tf") is True
    assert store.obter_ultimo_scan() == checkpoint
    assert resumo["emails_avaliados"] == 1
    assert resumo["prls_criados"] == 0
    assert resumo["prls_atualizados"] == 1
