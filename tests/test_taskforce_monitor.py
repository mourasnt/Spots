from datetime import datetime, timedelta, timezone

import pytest

from taskforce.monitor import processar_taskforce
from taskforce.store import TaskForceStore
from tests.helpers import (
    CABECALHOS_TASKFORCE,
    LINHA_TASKFORCE_5057,
    montar_email_taskforce,
    montar_mensagem_gmail,
)

UTC = timezone.utc


class _FakeRequest:
    def __init__(self, fn):
        self._fn = fn

    def execute(self):
        return self._fn()


class _FakeMessages:
    def __init__(self, gmail):
        self.gmail = gmail

    def list(self, **kwargs):
        self.gmail.list_calls.append(kwargs)
        return _FakeRequest(lambda: self.gmail.list_response(kwargs))

    def get(self, userId, id, format):
        self.gmail.get_calls.append((id, format))
        return _FakeRequest(lambda: self.gmail.get_message(id))


class _FakeThreads:
    def __init__(self, gmail):
        self.gmail = gmail

    def get(self, userId, id, format):
        self.gmail.thread_calls.append((id, format))
        return _FakeRequest(lambda: self.gmail.thread_response(id, format))


class FakeGmail:
    def __init__(self):
        self.mensagens = {}
        self.threads_por_id = {}
        self.list_ids = []
        self.list_calls = []
        self.get_calls = []
        self.thread_calls = []
        self.fail_get_ids = set()
        self.fail_thread_ids = set()
        self._messages = _FakeMessages(self)
        self._threads = _FakeThreads(self)

    def add_message(self, msg, listable=True):
        self.mensagens[msg["id"]] = msg
        thread_id = msg["threadId"]
        self.threads_por_id.setdefault(thread_id, [])
        if msg["id"] not in self.threads_por_id[thread_id]:
            self.threads_por_id[thread_id].append(msg["id"])
        if listable and msg["id"] not in self.list_ids:
            self.list_ids.append(msg["id"])

    def list_response(self, kwargs):
        mensagens = [
            {"id": msg_id, "threadId": self.mensagens[msg_id]["threadId"]}
            for msg_id in self.list_ids
        ]
        return {"messages": mensagens}

    def get_message(self, msg_id):
        if msg_id in self.fail_get_ids:
            raise RuntimeError("falha simulada na Gmail API")
        return self.mensagens[msg_id]

    def thread_response(self, thread_id, format):
        if thread_id in self.fail_thread_ids:
            raise RuntimeError("falha simulada na thread")
        ids = self.threads_por_id.get(thread_id, [])
        if format == "minimal":
            return {"id": thread_id, "messages": [{"id": msg_id} for msg_id in ids]}
        return {"id": thread_id, "messages": [self.mensagens[msg_id] for msg_id in ids]}

    def users(self):
        return self

    def messages(self):
        return self._messages

    def threads(self):
        return self._threads


def _pedido(
    msg_id="msg-tf",
    thread_id="thread-tf",
    recebido_em=None,
    prl="PRL-5057",
    tipo="Task Force",
    rota="LSP-126",
    assunto=None,
):
    recebido_em = recebido_em or datetime(2026, 12, 18, 11, 30, tzinfo=UTC)
    linha = list(LINHA_TASKFORCE_5057)
    linha[11] = tipo
    linha[2] = rota
    linha[15] = prl
    assunto_padrao = f"Transferência Spot {prl} | {rota} | 21/12/2026"
    assunto, html = montar_email_taskforce(
        [linha],
        cabecalhos=CABECALHOS_TASKFORCE,
        assunto=assunto or assunto_padrao,
    )
    return montar_mensagem_gmail(
        msg_id=msg_id,
        remetente="'Ykaro Marona Passo' via Operação <operacao@3zx.com.br>",
        html=html,
        recebido_em=recebido_em,
        assunto=assunto,
        thread_id=thread_id,
    )


def _resposta(msg_id, remetente, texto, recebido_em, thread_id="thread-tf"):
    return montar_mensagem_gmail(
        msg_id=msg_id,
        remetente=remetente,
        texto=texto,
        recebido_em=recebido_em,
        thread_id=thread_id,
    )


def test_descoberta_inicial_processa_apenas_taskforce_e_salva_checkpoint(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = agora - timedelta(minutes=30)
    gmail.add_message(_pedido(recebido_em=recebido))
    gmail.add_message(
        _pedido(msg_id="msg-ins", thread_id="thread-ins", recebido_em=recebido, tipo="Transferência de Insumos")
    )
    gmail.add_message(
        _pedido(
            msg_id="msg-re",
            thread_id="thread-re",
            recebido_em=recebido,
            assunto="Re: Transferência Spot PRL-9999 | LSP-1",
        )
    )

    resultado = processar_taskforce(gmail, store, agora)

    assert resultado == {"pedidos_avaliados": 3, "prls_criados": 1, "prls_verificados": 1}
    query = gmail.list_calls[0]["q"]
    assert "from:operacao@3zx.com.br" in query
    assert 'subject:"Transferência Spot"' in query
    assert f"after:{int((agora - timedelta(days=90)).timestamp())}" in query
    assert store.obter_ultimo_scan() == agora
    assert store.janela_inicial_concluida() is True
    assert [d["prl"] for d in store.listar()] == ["PRL-5057"]
    doc = store.obter("PRL-5057")
    assert doc["status"] == "aguardando_resposta"
    assert store.email_avaliado("msg-tf") is True
    assert store.email_avaliado("msg-ins") is True
    assert store.email_avaliado("msg-re") is True


def test_descoberta_inicial_inclui_insumos_como_task_force(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = agora - timedelta(minutes=30)
    gmail.add_message(
        _pedido(
            msg_id="msg-insumos",
            thread_id="thread-insumos",
            recebido_em=recebido,
            prl="PRL-4001",
            rota="R-IN",
            tipo="Transferência de Insumos",
        )
    )

    resultado = processar_taskforce(gmail, store, agora)

    assert resultado["pedidos_avaliados"] == 1
    assert resultado["prls_criados"] == 1
    doc = store.obter("PRL-4001")
    assert doc is not None
    assert doc["rotas"][0]["tipo_operacao"] == "Transferência de Insumos"


def test_descoberta_inicial_reprocessa_emails_avaliados_do_escopo_antigo(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    gmail.add_message(_pedido(recebido_em=agora - timedelta(days=60)))
    store.marcar_email_avaliado("msg-tf")

    resultado = processar_taskforce(gmail, store, agora)

    assert resultado["pedidos_avaliados"] == 1
    assert resultado["prls_criados"] == 1
    assert store.obter("PRL-5057") is not None
    assert store.janela_inicial_concluida() is True


def test_descoberta_inicial_cria_prl_para_resposta_de_insumos(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = agora - timedelta(minutes=30)
    gmail.add_message(
        _pedido(
            msg_id="msg-resp-insumos",
            thread_id="thread-resp-insumos",
            recebido_em=recebido,
            prl="PRL-4002",
            rota="R-IN",
            tipo="Transferência de Insumos",
            assunto="Re: Transferência Spot PRL-4002 | R-IN",
        )
    )

    resultado = processar_taskforce(gmail, store, agora)

    assert resultado["pedidos_avaliados"] == 1
    assert resultado["prls_criados"] == 1
    doc = store.obter("PRL-4002")
    assert doc is not None
    assert doc["rotas"][0]["tipo_operacao"] == "Transferência de Insumos"


def test_descoberta_inicial_importa_emails_dos_ultimos_tres_meses(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    antigo = agora - timedelta(days=80)
    gmail.add_message(_pedido(msg_id="msg-antigo", thread_id="thread-antigo", recebido_em=antigo, prl="PRL-4001", rota="R-1"))
    gmail.add_message(_pedido(msg_id="msg-recente", thread_id="thread-recente", recebido_em=agora - timedelta(hours=1), prl="PRL-4002", rota="R-2"))

    resultado = processar_taskforce(gmail, store, agora)

    query = gmail.list_calls[0]["q"]
    assert f"after:{int((agora - timedelta(days=90)).timestamp())}" in query
    assert resultado["pedidos_avaliados"] == 2
    assert resultado["prls_criados"] == 2
    assert store.obter("PRL-4001") is not None
    assert store.obter("PRL-4002") is not None


def test_checkpoint_existente_sem_janela_inicial_ainda_importa_tres_meses(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    store.salvar_ultimo_scan(agora - timedelta(minutes=1))
    gmail.add_message(_pedido(recebido_em=agora - timedelta(days=60)))

    resultado = processar_taskforce(gmail, store, agora)

    query = gmail.list_calls[0]["q"]
    assert f"after:{int((agora - timedelta(days=90)).timestamp())}" in query
    assert resultado["prls_criados"] == 1
    assert store.obter("PRL-5057") is not None
    assert store.janela_inicial_concluida() is True
    assert store.obter_ultimo_scan() == agora


def test_janela_inicial_roda_uma_vez_e_depois_usa_checkpoint(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    gmail.add_message(_pedido(recebido_em=agora - timedelta(days=60)))
    processar_taskforce(gmail, store, agora)
    depois = agora + timedelta(minutes=2)

    processar_taskforce(gmail, store, depois)

    query_inicial = gmail.list_calls[0]["q"]
    query_seguinte = gmail.list_calls[1]["q"]
    assert f"after:{int((agora - timedelta(days=90)).timestamp())}" in query_inicial
    assert f"after:{int((agora - timedelta(minutes=5)).timestamp())}" in query_seguinte
    assert store.obter_ultimo_scan() == depois
    assert store.janela_inicial_concluida() is True


def test_catchup_usa_ultimo_scan_com_cinco_minutos_e_nao_reprocessa_avaliados(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    ultimo_scan = agora - timedelta(hours=3)
    store.salvar_ultimo_scan(ultimo_scan)
    store.marcar_janela_inicial_concluida(ultimo_scan)
    gmail.add_message(_pedido(msg_id="msg-old", thread_id="thread-old", recebido_em=agora - timedelta(hours=4), prl="PRL-1"))
    store.marcar_email_avaliado("msg-old")
    gmail.add_message(_pedido(msg_id="msg-new", thread_id="thread-new", recebido_em=agora - timedelta(minutes=10), prl="PRL-2", rota="LSP-2"))

    processar_taskforce(gmail, store, agora)

    query = gmail.list_calls[0]["q"]
    assert f"after:{int((ultimo_scan - timedelta(minutes=5)).timestamp())}" in query
    assert "msg-old" not in [msg_id for msg_id, _ in gmail.get_calls]
    assert store.obter("PRL-1") is None
    assert store.obter("PRL-2") is not None
    assert store.obter_ultimo_scan() == agora


def test_sem_resposta_vira_nao_aceito_depois_de_uma_hora(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = datetime(2026, 12, 18, 10, 0, tzinfo=UTC)
    gmail.add_message(_pedido(recebido_em=recebido))

    processar_taskforce(gmail, store, recebido + timedelta(minutes=30))
    assert store.obter("PRL-5057")["status"] == "aguardando_resposta"

    processar_taskforce(gmail, store, recebido + timedelta(hours=2))
    doc = store.obter("PRL-5057")

    assert doc["status"] == "nao_aceito"
    assert doc["resposta"] is None
    assert doc["proxima_verificacao_em"] is not None
    assert doc["verificacao_final_em"] is None


def test_resposta_valida_de_pessoa_3zx_marca_aceito_e_ignora_alias_vazio_externo(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = datetime(2026, 12, 18, 10, 0, tzinfo=UTC)
    gmail.add_message(_pedido(recebido_em=recebido))
    processar_taskforce(gmail, store, recebido + timedelta(minutes=10))

    gmail.add_message(
        _resposta("r-alias", "Operação 3ZX <operacao@3zx.com.br>", "OK, iremos atender.", recebido + timedelta(minutes=15)),
        listable=False,
    )
    gmail.add_message(
        _resposta("r-vazio", "Pessoa <pessoa@3zx.com.br>", "-- \nPessoa", recebido + timedelta(minutes=16)),
        listable=False,
    )
    gmail.add_message(
        _resposta("r-shopee", "Cliente <cliente@shopee.com>", "OK, iremos atender.", recebido + timedelta(minutes=17)),
        listable=False,
    )
    gmail.add_message(
        _resposta(
            "r-ok",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender. @Operação 3ZX\n\nEm qui., 19 de nov. de 2026, Ykaro escreveu:\n> Prezados",
            recebido + timedelta(minutes=20),
        ),
        listable=False,
    )

    processar_taskforce(gmail, store, recebido + timedelta(minutes=30))
    doc = store.obter("PRL-5057")

    assert doc["status"] == "aceito"
    assert doc["resposta"]["message_id"] == "r-ok"
    assert doc["resposta"]["remetente"] == "emmanuel.souza@3zx.com.br"
    assert doc["resposta"]["trecho"] == "OK, iremos atender. @Operação 3ZX"
    assert set(doc["threads"][0]["mensagens_avaliadas"]) == {"r-alias", "r-vazio", "r-shopee", "r-ok"}

    total_consultas = len(gmail.thread_calls)
    processar_taskforce(gmail, store, recebido + timedelta(hours=3))
    assert len(gmail.thread_calls) == total_consultas
    assert store.obter("PRL-5057")["status"] == "aceito"


def test_resposta_atrasada_enviada_dentro_da_janela_vale_mesmo_descoberta_depois_do_corte(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
    gmail.add_message(_pedido(recebido_em=recebido))
    processar_taskforce(gmail, store, recebido + timedelta(minutes=10))
    processar_taskforce(gmail, store, recebido + timedelta(hours=2))
    assert store.obter("PRL-5057")["status"] == "nao_aceito"

    gmail.add_message(
        _resposta(
            "r-atrasada",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(days=6, hours=23),
        ),
        listable=False,
    )

    processar_taskforce(gmail, store, recebido + timedelta(days=8))

    doc = store.obter("PRL-5057")
    assert doc["status"] == "aceito"
    assert doc["resposta"]["message_id"] == "r-atrasada"


def test_verificacao_final_ignora_resposta_enviada_depois_do_corte_e_encerra(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = datetime(2026, 12, 1, 10, 0, tzinfo=UTC)
    gmail.add_message(_pedido(recebido_em=recebido))
    processar_taskforce(gmail, store, recebido + timedelta(minutes=10))
    processar_taskforce(gmail, store, recebido + timedelta(hours=2))

    gmail.add_message(
        _resposta(
            "r-tarde-demais",
            "Emmanuel Souza <emmanuel.souza@3zx.com.br>",
            "OK, iremos atender.",
            recebido + timedelta(days=7, hours=1),
        ),
        listable=False,
    )
    depois_do_corte = recebido + timedelta(days=8)
    processar_taskforce(gmail, store, depois_do_corte)

    doc = store.obter("PRL-5057")
    assert doc["status"] == "nao_aceito"
    assert doc["resposta"] is None
    assert doc["verificacao_final_em"] == depois_do_corte.isoformat()

    total_consultas = len(gmail.thread_calls)
    processar_taskforce(gmail, store, depois_do_corte + timedelta(days=1))
    assert len(gmail.thread_calls) == total_consultas
    assert store.obter("PRL-5057")["status"] == "nao_aceito"


def test_erro_em_uma_thread_nao_impede_avaliacao_dos_outros_prls(redis_client):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    recebido = datetime(2026, 12, 18, 10, 0, tzinfo=UTC)
    gmail.add_message(
        _pedido(msg_id="msg-bad", thread_id="thread-bad", recebido_em=recebido, prl="PRL-1001", rota="R-BAD")
    )
    gmail.add_message(
        _pedido(
            msg_id="msg-good",
            thread_id="thread-good",
            recebido_em=recebido - timedelta(minutes=1),
            prl="PRL-1002",
            rota="R-GOOD",
        )
    )
    gmail.fail_thread_ids.add("thread-bad")

    processar_taskforce(gmail, store, recebido + timedelta(hours=2))

    bom = store.obter("PRL-1002")
    ruim = store.obter("PRL-1001")
    assert bom["status"] == "nao_aceito"
    assert ruim["status"] == "nao_aceito"
    assert ruim["verificacao_final_em"] is None
    assert ruim["resposta"] is None


def test_erro_na_gmail_nao_salva_checkpoint_nem_marca_email(redis_client, agora):
    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    checkpoint_anterior = agora - timedelta(hours=1)
    store.salvar_ultimo_scan(checkpoint_anterior)
    gmail.add_message(_pedido(recebido_em=agora - timedelta(minutes=10)))
    gmail.fail_get_ids.add("msg-tf")

    with pytest.raises(RuntimeError, match="falha simulada"):
        processar_taskforce(gmail, store, agora)

    assert store.obter_ultimo_scan() == checkpoint_anterior
    assert store.janela_inicial_concluida() is False
    assert store.email_avaliado("msg-tf") is False
    assert store.obter("PRL-5057") is None


def test_processar_taskforce_nao_chama_whatsapp_nem_salva_spot_regular(redis_client, agora, monkeypatch):
    import monitor_leiloes

    store = TaskForceStore(redis_client)
    gmail = FakeGmail()
    gmail.add_message(_pedido(recebido_em=agora - timedelta(minutes=10)))
    chamadas = []
    monkeypatch.setattr(monitor_leiloes, "envia_mensagem", lambda *a, **k: chamadas.append(("whatsapp", a)))
    monkeypatch.setattr(monitor_leiloes, "salvar_email_no_redis", lambda *a, **k: chamadas.append(("spot", a)))

    processar_taskforce(gmail, store, agora)

    assert chamadas == []
    assert store.obter("PRL-5057") is not None
