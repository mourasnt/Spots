from datetime import datetime, timezone

import pytest

from taskforce.api import criar_blueprint_taskforce
from taskforce.store import TaskForceStore
from taskforce.valores import (
    IndiceValores,
    ProvedorValoresTabela,
    TabelaIndisponivel,
    carregar_planilha,
    enriquecer_documentos,
    montar_indice,
    normalizar_codigo,
    parse_money,
    resolver_valor_rota,
)

CABECALHOS = [
    "ROTA",
    "CLIENTE",
    "OPERAÇÃO",
    "VEÍCULO",
    "CARROCERIA",
    "TIPO DE SERVIÇO",
    "COD. ORIGEM",
    "COD. DESTINO",
    "ORIGEM",
    "UF ORIGEM",
    "DESTINO",
    "UF DESTINO",
    "VALOR DO SERVIÇO (Com ICMS e PIS/COFINS e SEM PEDAGIO)",
]


def linha(
    origem="SOC-SP33",
    destino="LSP-126",
    veiculo="TRUCK",
    operacao="TASK & FORCE - ATÉ 50 KM",
    valor="R$ 1.100,00",
    cliente="SHOPEE TASK & FORCE",
    tipo_servico="FRETE",
):
    return [
        "ROTA-X",
        cliente,
        operacao,
        veiculo,
        "BAÚ",
        tipo_servico,
        origem,
        destino,
        "Origem",
        "SP",
        "Destino",
        "SP",
        valor,
    ]


def montar(*linhas):
    return montar_indice([CABECALHOS] + list(linhas))


def test_normalizar_codigo_ignora_caixa_espacos_acentos_e_pontuacao():
    assert normalizar_codigo("SOC SP33") == "socsp33"
    assert normalizar_codigo("soc-sp33") == "socsp33"
    assert normalizar_codigo("SOC - SP25") == "socsp25"
    assert normalizar_codigo("HUB_Itajaí") == "hubitajai"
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
        ("SEM VIGENCIA", None),
        ("#VALUE!", None),
        ("CRJ", None),
        ("ATÉ 50 KM", None),
        ("", None),
        (None, None),
        ("-R$ 10,00", None),
        ("R$ 12,345", None),
    ],
)
def test_parse_money_aceita_moeda_brasileira_e_rejeita_textos_sem_valor(bruto, esperado):
    assert parse_money(bruto) == esperado


def test_montar_indice_exige_cabecalhos_essenciais():
    with pytest.raises(TabelaIndisponivel):
        montar_indice([["ROTA", "CLIENTE"], ["x", "y"]])


def test_resolver_prioriza_linha_task_force_do_par_e_veiculo():
    indice = montar(
        linha(veiculo="TRUCK", operacao="LINE HAUL", valor="R$ 500,00", cliente="SHOPEE"),
        linha(veiculo="TRUCK", operacao="TASK & FORCE - ATÉ 50 KM", valor="R$ 1.100,00"),
        linha(veiculo="CARRETA", operacao="TASK & FORCE - ATÉ 50 KM", valor="R$ 1.500,00"),
    )

    valor, status = indice.resolver("SOC SP33", "LSP-126", veiculo="TRUCK")

    assert (valor, status) == (1100.0, "ok")


def test_resolver_ignora_placeholders_e_informa_sem_valor_valido():
    indice = montar(
        linha(valor="SEM VIGÊNCIA RJ-ABRIL"),
        linha(valor="SEM VIGENCIA"),
        linha(valor="#VALUE!"),
    )

    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="TRUCK") == (None, "sem_valor_valido")


def test_resolver_informa_sem_correspondencia_quando_par_nao_existe():
    indice = montar(linha(origem="OUTRA", destino="OUTRO"))

    assert indice.resolver("SOC SP33", "LSP-126", veiculo="TRUCK") == (None, "sem_correspondencia")


def test_resolver_nao_escolhe_veiculo_quando_email_tem_perfil_diferente():
    indice = montar(linha(veiculo="TRUCK", valor="R$ 1.100,00"))

    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="FIORINO") == (None, "sem_correspondencia")


def test_resolver_usa_faixa_de_km_mais_estreita_que_cobre_a_rota():
    indice = montar(
        linha(operacao="TASK & FORCE - ATÉ 50 KM", valor="R$ 800,00"),
        linha(operacao="TASK & FORCE - ATÉ 100 KM", valor="R$ 1.100,00"),
        linha(operacao="TASK & FORCE - ATÉ 150 KM", valor="R$ 1.500,00"),
    )

    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="TRUCK", km=80) == (1100.0, "ok")
    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="TRUCK", km=40) == (800.0, "ok")


def test_resolver_marca_ambiguo_quando_sobra_mais_de_um_valor():
    indice = montar(
        linha(operacao="TASK & FORCE - ATÉ 50 KM", valor="R$ 800,00"),
        linha(operacao="TASK & FORCE - ATÉ 100 KM", valor="R$ 1.100,00"),
    )

    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="TRUCK") == (None, "ambiguo")


def test_resolver_nao_marca_ambiguo_quando_linhas_repetem_o_mesmo_valor():
    indice = montar(
        linha(operacao="TASK & FORCE - ATÉ 50 KM", valor="R$ 1.100,00"),
        linha(operacao="TASK & FORCE - ATÉ 50 KM", valor="  R$ 1.100,00 "),
    )

    assert indice.resolver("SOC-SP33", "LSP-126", veiculo="TRUCK") == (1100.0, "ok")


def test_resolver_valor_rota_prioriza_email_mesmo_com_tabela_disponivel():
    indice = montar(linha(valor="R$ 900,00"))
    provedor = ProvedorValoresTabela(lambda: [CABECALHOS, linha(valor="R$ 900,00")])
    rota = {"origem": "SOC SP33", "destino": "LSP-126", "perfil_veiculo": "TRUCK", "valor_frete": "R$ 1.234,56"}

    resultado = resolver_valor_rota(rota, provedor)

    assert resultado == {
        "valor_spot": 1234.56,
        "valor_spot_fonte": "email",
        "valor_spot_status": "ok",
    }
    assert indice.resolver("SOC-SP33", "LSP-126", "TRUCK")[0] == 900.0


def test_resolver_valor_rota_usa_tabela_quando_frete_e_conforme_tabela():
    provedor = ProvedorValoresTabela(lambda: [CABECALHOS, linha(valor="R$ 1.100,00")])
    rota = {
        "origem": "SOC SP33",
        "destino": "LSP-126",
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "Conforme tabela",
    }

    assert resolver_valor_rota(rota, provedor) == {
        "valor_spot": 1100.0,
        "valor_spot_fonte": "tabela",
        "valor_spot_status": "ok",
    }


def test_resolver_valor_rota_aceita_cabecalho_futuro_valor_do_spot():
    rota = {
        "origem": "SOC SP33",
        "destino": "LSP-126",
        "valor_frete": "Conforme tabela",
        "valor_spot": "R$ 777,00",
    }

    resultado = resolver_valor_rota(rota, None)

    assert resultado["valor_spot"] == 777.0
    assert resultado["valor_spot_fonte"] == "email"


def test_resolver_valor_rota_sem_provedor_marca_tabela_indisponivel():
    rota = {"origem": "SOC SP33", "destino": "LSP-126", "valor_frete": "Conforme tabela"}

    assert resolver_valor_rota(rota, None) == {
        "valor_spot": None,
        "valor_spot_fonte": None,
        "valor_spot_status": "tabela_indisponivel",
    }


def test_resolver_valor_rota_marca_indisponivel_quando_loader_falha_sem_cache():
    def loader_com_erro():
        raise RuntimeError("sem rede")

    provedor = ProvedorValoresTabela(loader_com_erro)
    rota = {"origem": "SOC SP33", "destino": "LSP-126", "valor_frete": "Conforme tabela"}

    assert resolver_valor_rota(rota, provedor)["valor_spot_status"] == "tabela_indisponivel"


def test_provedor_cacheia_leitura_e_mantem_ultima_leitura_boa_em_falha():
    chamadas = []
    estado = {"falhar": False, "agora": 100.0}

    def loader():
        chamadas.append(1)
        if estado["falhar"]:
            raise RuntimeError("fora do ar")
        return [CABECALHOS, linha(valor="R$ 1.100,00")]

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
        return [CABECALHOS, linha(valor=f"R$ {100 * len(chamadas)},00")]

    provedor = ProvedorValoresTabela(loader, ttl_segundos=600, clock=lambda: 1.0)

    provedor.obter_indice()
    indice = provedor.obter_indice(forcar=True)

    assert len(chamadas) == 2
    assert indice.resolver("SOC-SP33", "LSP-126", "TRUCK") == (200.0, "ok")


def test_enriquecer_documentos_copia_docs_e_rotas_sem_mutar_originais():
    provedor = ProvedorValoresTabela(lambda: [CABECALHOS, linha(valor="R$ 1.100,00")])
    docs = [
        {
            "prl": "PRL-1",
            "status": "nao_aceito",
            "rotas": [
                {
                    "id": "PRL-1-01",
                    "origem": "SOC SP33",
                    "destino": "LSP-126",
                    "perfil_veiculo": "TRUCK",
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

    provedor = ProvedorValoresTabela(lambda: [CABECALHOS, linha(valor="R$ 1.100,00")])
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

    provedor = ProvedorValoresTabela(lambda: [CABECALHOS])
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


def test_carregar_planilha_erro_vira_tabela_indisponivel(monkeypatch):
    class _GspreadFalha:
        @staticmethod
        def authorize(_creds):
            raise RuntimeError("falha sheets")

    class _CredenciaisFalha:
        @staticmethod
        def from_service_account_file(_path, scopes=None):
            return object()

    monkeypatch.setitem(__import__("sys").modules, "gspread", _GspreadFalha)
    monkeypatch.setattr(
        "taskforce.valores._credenciais_servico",
        lambda _path: object(),
    )

    with pytest.raises(TabelaIndisponivel):
        carregar_planilha("sheet-id", "Página1", "credenciais.json")
