from datetime import datetime, timezone

import pytest

from taskforce.api import criar_blueprint_taskforce
from taskforce.store import TaskForceStore
from taskforce.valores import (
    ProvedorValoresTabela,
    TabelaIndisponivel,
    carregar_tabela_frete,
    enriquecer_documentos,
    montar_indice_km,
    normalizar_codigo,
    parse_km,
    parse_money,
    resolver_valor_rota,
)


def faixa(veiculo="Truck", inicio=0, fim=50, valor=1000.0):
    return {
        "veiculo": veiculo,
        "km_inicio": inicio,
        "km_fim": fim,
        "valor": valor,
    }


def montar(*faixas):
    return montar_indice_km(list(faixas))


def test_normalizar_codigo_ignora_caixa_espacos_acentos_e_pontuacao():
    assert normalizar_codigo("SOC SP33") == "socsp33"
    assert normalizar_codigo("soc-sp33") == "socsp33"
    assert normalizar_codigo("Truck (Rota Expressa)") == "truckrotaexpressa"
    assert normalizar_codigo("TRUCK - EXPRESSA") == "truckexpressa"
    assert normalizar_codigo(None) == ""


@pytest.mark.parametrize(
    "bruto,esperado",
    [
        ("R$ 1.100,00", 1100.0),
        ("R$ 800,00", 800.0),
        ("R$ 0,00", 0.0),
        ("1.100,00", 1100.0),
        ("1100,00", 1100.0),
        ("1100.00", 1100.0),
        ("1100", 1100.0),
        ("R$ 1.144,22", 1144.22),
        (1100.5, 1100.5),
        ("Conforme tabela", None),
        ("SEM VIGÊNCIA RJ-ABRIL", None),
        ("#VALUE!", None),
        ("", None),
        (None, None),
        ("-R$ 10,00", None),
    ],
)
def test_parse_money_aceita_moeda_brasileira_e_rejeita_textos_sem_valor(bruto, esperado):
    assert parse_money(bruto) == esperado


@pytest.mark.parametrize(
    "bruto,esperado",
    [(40, 40.0), ("40", 40.0), ("11,1", 11.1), ("1.234 km", 1.234), ("", None), (None, None), ("abc", None)],
)
def test_parse_km_extrai_numero(bruto, esperado):
    assert parse_km(bruto) == esperado


def test_montar_indice_km_exige_faixas():
    with pytest.raises(TabelaIndisponivel):
        montar_indice_km([])


def test_resolver_por_veiculo_e_faixa_inclusiva():
    indice = montar(
        faixa(inicio=0, fim=50, valor=1000.0),
        faixa(inicio=51, fim=100, valor=1100.0),
    )

    assert indice.resolver("Truck", 0) == (1000.0, "ok")
    assert indice.resolver("Truck", 50) == (1000.0, "ok")
    assert indice.resolver("Truck", 51) == (1100.0, "ok")
    assert indice.resolver("Truck", 100) == (1100.0, "ok")


def test_resolver_normaliza_nome_do_veiculo():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    assert indice.resolver("TRUCK", 25) == (1000.0, "ok")
    assert indice.resolver("truck", 25) == (1000.0, "ok")


def test_resolver_expressa_usa_variante_expressa_da_tabela():
    indice = montar(
        faixa(veiculo="Carreta", valor=1000.0),
        faixa(veiculo="Carreta (Rota Expressa)", valor=1500.0),
        faixa(veiculo="Truck", valor=1100.0),
        faixa(veiculo="Truck (Rota Expressa)", valor=1600.0),
    )

    assert indice.resolver("CARRETA - EXPRESSA", 25) == (1500.0, "ok")
    assert indice.resolver("TRUCK - EXPRESSA", 25) == (1600.0, "ok")
    assert indice.resolver("CARRETA", 25) == (1000.0, "ok")


def test_resolver_informa_sem_correspondencia_para_veiculo_inexistente():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    assert indice.resolver("BITREM", 25) == (None, "sem_correspondencia")


def test_resolver_informa_sem_km_quando_km_ausente_ou_invalido():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    assert indice.resolver("Truck", None) == (None, "sem_km")
    assert indice.resolver("Truck", "") == (None, "sem_km")


def test_resolver_informa_km_fora_da_faixa_acima_de_3000():
    indice = montar(faixa(inicio=2951, fim=3000, valor=20000.0))

    assert indice.resolver("Truck", 3000) == (20000.0, "ok")
    assert indice.resolver("Truck", 3001) == (None, "km_fora_faixa")


def test_resolver_valor_rota_prioriza_email_mesmo_com_tabela_disponivel():
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=900.0)])
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "R$ 1.234,56",
    }

    assert resolver_valor_rota(rota, provedor) == {
        "valor_spot": 1234.56,
        "valor_spot_fonte": "email",
        "valor_spot_status": "ok",
    }


def test_resolver_valor_rota_usa_tabela_quando_frete_e_conforme_tabela():
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1100.0)])
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "Conforme tabela",
    }

    assert resolver_valor_rota(rota, provedor) == {
        "valor_spot": 1100.0,
        "valor_spot_fonte": "tabela",
        "valor_spot_status": "ok",
    }


def test_resolver_valor_rota_aceita_valor_spot_no_proprio_campo():
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "Conforme tabela",
        "valor_spot": "R$ 777,00",
    }

    resultado = resolver_valor_rota(rota, None)

    assert resultado["valor_spot"] == 777.0
    assert resultado["valor_spot_fonte"] == "email"


def test_resolver_valor_rota_sem_provedor_marca_tabela_indisponivel():
    rota = {"perfil_veiculo": "TRUCK", "km_rota": "40", "valor_frete": "Conforme tabela"}

    assert resolver_valor_rota(rota, None) == {
        "valor_spot": None,
        "valor_spot_fonte": None,
        "valor_spot_status": "tabela_indisponivel",
    }


def test_resolver_valor_rota_marca_indisponivel_quando_loader_falha_sem_cache():
    def loader_com_erro():
        raise RuntimeError("arquivo ausente")

    provedor = ProvedorValoresTabela(loader_com_erro)
    rota = {"perfil_veiculo": "TRUCK", "km_rota": "40", "valor_frete": "Conforme tabela"}

    assert resolver_valor_rota(rota, provedor)["valor_spot_status"] == "tabela_indisponivel"


def test_provedor_cacheia_leitura_e_mantem_ultima_leitura_boa_em_falha():
    chamadas = []
    estado = {"falhar": False, "agora": 100.0}

    def loader():
        chamadas.append(1)
        if estado["falhar"]:
            raise RuntimeError("fora do ar")
        return [faixa(veiculo="Truck", valor=1100.0)]

    provedor = ProvedorValoresTabela(loader, ttl_segundos=600, clock=lambda: estado["agora"])

    primeiro = provedor.obter_indice()
    segundo = provedor.obter_indice()
    assert primeiro is segundo
    assert len(chamadas) == 1

    estado["agora"] += 700
    estado["falhar"] = True
    terceiro = provedor.obter_indice()
    assert terceiro is primeiro

    estado["falhar"] = False
    estado["agora"] += 700
    quarto = provedor.obter_indice()
    assert quarto is not primeiro
    assert len(chamadas) == 3


def test_provedor_forcar_leitura_ignora_cache_valido():
    chamadas = []

    def loader():
        chamadas.append(1)
        return [faixa(veiculo="Truck", valor=100.0 * len(chamadas))]

    provedor = ProvedorValoresTabela(loader, ttl_segundos=600, clock=lambda: 1.0)

    provedor.obter_indice()
    indice = provedor.obter_indice(forcar=True)

    assert len(chamadas) == 2
    assert indice.resolver("Truck", 25) == (200.0, "ok")


def test_enriquecer_documentos_copia_docs_e_rotas_sem_mutar_originais():
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1100.0)])
    docs = [
        {
            "prl": "PRL-1",
            "status": "nao_aceito",
            "rotas": [
                {
                    "id": "PRL-1-01",
                    "perfil_veiculo": "TRUCK",
                    "km_rota": "40",
                    "valor_frete": "Conforme tabela",
                    "campos": {"R$ Frete": "Conforme tabela"},
                }
            ],
        }
    ]

    resultado = enriquecer_documentos(docs, provedor)

    assert resultado[0]["rotas"][0]["valor_spot"] == 1100.0
    assert resultado[0]["rotas"][0]["valor_spot_fonte"] == "tabela"
    assert "valor_spot" not in docs[0]["rotas"][0]
    assert resultado[0] is not docs[0]
    assert resultado[0]["rotas"][0] is not docs[0]["rotas"][0]


def test_carregar_tabela_frete_le_excel_real():
    faixas = carregar_tabela_frete()
    indice = montar_indice_km(faixas)

    assert len(faixas) == 720
    assert indice.resolver("Truck", 25) == (1121.23, "ok")
    assert indice.resolver("Truck", 75) == (1366.5, "ok")
    assert indice.resolver("CARRETA - EXPRESSA", 25) == (1741.33, "ok")
    assert indice.resolver("TRUCK - EXPRESSA", 75) == (1711.67, "ok")


def test_carregar_tabela_frete_arquivo_ausente_vira_tabela_indisponivel(tmp_path):
    with pytest.raises(TabelaIndisponivel):
        carregar_tabela_frete(tmp_path / "nao-existe.xlsx")


def test_api_enriquece_itens_com_provedor_e_nao_altera_redis(redis_client):
    from flask import Flask
    from flask_login import LoginManager, UserMixin, login_user

    class _Usuario(UserMixin):
        def __init__(self, user_id):
            self.id = user_id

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

    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1100.0)])
    app.register_blueprint(criar_blueprint_taskforce(redis_client, provedor_valores=provedor))

    store = TaskForceStore(redis_client)
    agora = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
    store.registrar_pedido(
        prl="PRL-5057",
        thread_id="t-1",
        message_id="m-1",
        assunto="Transferência Spot PRL-5057",
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        recebido_em=agora,
        rotas=[
            {
                "rota": "LSP-126",
                "origem": "SOC SP33",
                "destino": "LSP-126",
                "perfil_veiculo": "TRUCK",
                "km_rota": "40",
                "valor_frete": "Conforme tabela",
                "jira": "PRL-5057",
                "tipo_operacao": "Task Force",
                "campos": {"R$ Frete": "Conforme tabela"},
            }
        ],
        agora=agora,
    )

    client = app.test_client()
    assert client.get("/test-login").status_code == 200
    dados = client.get("/api/taskforce").get_json()

    rota = dados["items"][0]["rotas"][0]
    assert rota["valor_spot"] == 1100.0
    assert rota["valor_spot_fonte"] == "tabela"
    assert rota["valor_spot_status"] == "ok"

    salvo = store.obter("PRL-5057")
    assert "valor_spot" not in salvo["rotas"][0]


def test_api_forcar_tabela_dispara_nova_leitura(redis_client, monkeypatch):
    from flask import Flask
    from flask_login import LoginManager, UserMixin, login_user

    class _Usuario(UserMixin):
        def __init__(self, user_id):
            self.id = user_id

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

    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1100.0)])
    chamadas = []
    original = provedor.obter_indice

    def espiar(forcar=False):
        chamadas.append(bool(forcar))
        return original(forcar=forcar)

    monkeypatch.setattr(provedor, "obter_indice", espiar)
    app.register_blueprint(criar_blueprint_taskforce(redis_client, provedor_valores=provedor))

    store = TaskForceStore(redis_client)
    agora = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)
    store.registrar_pedido(
        prl="PRL-5057",
        thread_id="t-1",
        message_id="m-1",
        assunto="Transferência Spot PRL-5057",
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        recebido_em=agora,
        rotas=[
            {
                "rota": "LSP-126",
                "origem": "SOC SP33",
                "destino": "LSP-126",
                "perfil_veiculo": "TRUCK",
                "km_rota": "40",
                "valor_frete": "Conforme tabela",
                "jira": "PRL-5057",
                "tipo_operacao": "Task Force",
                "campos": {"R$ Frete": "Conforme tabela"},
            }
        ],
        agora=agora,
    )

    client = app.test_client()
    assert client.get("/test-login").status_code == 200
    client.get("/api/taskforce")
    client.get("/api/taskforce?forcar_tabela=1")

    assert chamadas == [False, True]
