from datetime import datetime, timezone

import pytest
from flask import Flask
from flask_login import LoginManager, UserMixin, login_user

from taskforce.api import criar_blueprint_taskforce
from taskforce.store import TaskForceStore

UTC = timezone.utc


class _Usuario(UserMixin):
    def __init__(self, user_id):
        self.id = user_id


def _criar_app(redis_client):
    app = Flask(__name__)
    app.config.update(TESTING=True, SECRET_KEY="test-secret")
    login_manager = LoginManager(app)
    login_manager.login_view = "login"

    @login_manager.user_loader
    def load_user(user_id):
        return _Usuario(user_id)

    @app.route("/login")
    def login():
        return "login", 401

    @app.route("/test-login")
    def test_login():
        login_user(_Usuario("tester"))
        return "ok"

    app.register_blueprint(criar_blueprint_taskforce(redis_client))
    return app


def _cliente_autenticado(redis_client):
    client = _criar_app(redis_client).test_client()
    resposta = client.get("/test-login")
    assert resposta.status_code == 200
    return client


def _rota(rota, origem="SOC SP33", destino="LSP-126", jira="PRL-5057"):
    return {
        "rota": rota,
        "origem": origem,
        "destino": destino,
        "jira": jira,
        "tipo_operacao": "Task Force",
        "campos": {"Rota": rota, "Origem": origem, "Destino": destino, "JIRA": jira},
    }


def _seed(store, prl, recebido, rotas, status="aguardando_resposta", resposta=None):
    doc = store.registrar_pedido(
        prl=prl,
        thread_id=f"t-{prl}",
        message_id=f"m-{prl}",
        assunto=f"Transferência Spot {prl}",
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        recebido_em=recebido,
        rotas=rotas,
        agora=datetime(2026, 12, 18, 15, 0, tzinfo=UTC),
    )
    doc["status"] = status
    doc["resposta"] = resposta
    store.salvar(doc, datetime(2026, 12, 18, 15, 0, tzinfo=UTC))
    return doc


def _seed_tres(redis_client):
    store = TaskForceStore(redis_client)
    _seed(
        store,
        "PRL-5057",
        datetime(2026, 12, 16, 13, 23, tzinfo=UTC),
        [_rota("LSP-126", "SOC SP33", "LSP-126", "PRL-5057")],
        status="nao_aceito",
    )
    _seed(
        store,
        "PRL-5070",
        datetime(2026, 12, 17, 13, 0, tzinfo=UTC),
        [_rota("Itajaí", "SoC_SC_Itajaí", "HUB-Itajaí", "PRL-5070")],
        status="aguardando_resposta",
    )
    _seed(
        store,
        "PRL-5068",
        datetime(2026, 12, 18, 13, 0, tzinfo=UTC),
        [_rota("SOC-SP7-SOC-SP8", "SOC SP7", "SOC SP8", "PRL-5068")],
        status="aceito",
        resposta={
            "message_id": "r-ok",
            "remetente": "emmanuel.souza@3zx.com.br",
            "nome": "Emmanuel Souza",
            "recebido_em": "2026-12-18T13:15:00+00:00",
            "trecho": "OK, iremos atender.",
        },
    )
    return store


def test_api_exige_login(redis_client):
    client = _criar_app(redis_client).test_client()

    resposta = client.get("/api/taskforce")

    assert resposta.status_code == 302
    assert "/login" in resposta.headers["Location"]


def test_api_lista_com_resumo_e_ordem_mais_recente_primeiro(redis_client):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    resposta = client.get("/api/taskforce")

    assert resposta.status_code == 200
    dados = resposta.get_json()
    assert dados["success"] is True
    assert dados["total"] == 3
    assert dados["resumo"] == {"aguardando_resposta": 1, "aceito": 1, "nao_aceito": 1}
    assert [item["prl"] for item in dados["items"]] == ["PRL-5068", "PRL-5070", "PRL-5057"]

    aceito = dados["items"][0]
    assert aceito["rotas"][0]["id"] == "PRL-5068-01"
    assert aceito["resposta"]["message_id"] == "r-ok"


def test_api_filtra_por_status_mantendo_resumo_geral(redis_client):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    dados = client.get("/api/taskforce?status=aceito").get_json()

    assert dados["total"] == 1
    assert [item["prl"] for item in dados["items"]] == ["PRL-5068"]
    assert dados["resumo"] == {"aguardando_resposta": 1, "aceito": 1, "nao_aceito": 1}


@pytest.mark.parametrize("valor", ["PRL-5057", "5057", "prl-5057"])
def test_api_filtra_por_prl_aceitando_formatos(redis_client, valor):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    dados = client.get(f"/api/taskforce?prl={valor}").get_json()

    assert dados["total"] == 1
    assert [item["prl"] for item in dados["items"]] == ["PRL-5057"]


@pytest.mark.parametrize("termo,esperado", [("sp33", "PRL-5057"), ("itajai", "PRL-5070"), ("HUB-Itajaí", "PRL-5070")])
def test_api_filtra_por_rota_sem_diferenciar_caixa_ou_acento(redis_client, termo, esperado):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    dados = client.get(f"/api/taskforce?rota={termo}").get_json()

    assert dados["total"] == 1
    assert [item["prl"] for item in dados["items"]] == [esperado]


def test_api_filtra_por_datas_no_fuso_de_sao_paulo(redis_client):
    store = TaskForceStore(redis_client)
    _seed(store, "PRL-A", datetime(2026, 12, 18, 2, 30, tzinfo=UTC), [_rota("R-A", jira="PRL-A")], status="nao_aceito")
    _seed(store, "PRL-B", datetime(2026, 12, 18, 3, 0, tzinfo=UTC), [_rota("R-B", jira="PRL-B")], status="nao_aceito")
    client = _cliente_autenticado(redis_client)

    dados = client.get("/api/taskforce?de=2026-12-17&ate=2026-12-17").get_json()

    assert [item["prl"] for item in dados["items"]] == ["PRL-A"]


def test_api_pagina_resultados(redis_client):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    dados = client.get("/api/taskforce?limit=1&offset=1").get_json()

    assert dados["total"] == 3
    assert len(dados["items"]) == 1
    assert dados["items"][0]["prl"] == "PRL-5070"


@pytest.mark.parametrize(
    "query",
    [
        "status=foo",
        "de=31-12-2026",
        "ate=2026-13-01",
        "limit=0",
        "limit=201",
        "limit=abc",
        "offset=-1",
        "offset=abc",
        "de=2026-12-18&ate=2026-12-17",
    ],
)
def test_api_rejeita_parametros_invalidos(redis_client, query):
    _seed_tres(redis_client)
    client = _cliente_autenticado(redis_client)

    resposta = client.get(f"/api/taskforce?{query}")

    assert resposta.status_code == 400
    dados = resposta.get_json()
    assert dados["success"] is False
    assert dados["error"]


def test_app_real_registra_rota_taskforce():
    import app as app_module

    rotas = {rule.rule for rule in app_module.app.url_map.iter_rules()}
    assert {"/api/taskforce", "/", "/taskforce", "/origens"} <= rotas
