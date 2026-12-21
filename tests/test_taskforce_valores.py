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


def faixa(
    veiculo="Truck",
    inicio=0,
    fim=50,
    valor=1000.0,
    custo=800.0,
    ranking="Target SPOT",
    status_distancia="Curta distância",
):
    return {
        "veiculo": veiculo,
        "km_inicio": inicio,
        "km_fim": fim,
        "valor": valor,
        "custo": custo,
        "ranking": ranking,
        "status_distancia": status_distancia,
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

    for km, valor_esperado in ((0, 1000.0), (50, 1000.0), (51, 1100.0), (100, 1100.0)):
        resultado, status = indice.resolver("Truck", km)
        assert status == "ok"
        assert resultado.valor == valor_esperado
        assert resultado.custo == 800.0
        assert resultado.ranking == "Target SPOT"
        assert resultado.status_distancia == "Curta distância"


def test_resolver_normaliza_nome_do_veiculo():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    for nome in ("TRUCK", "truck"):
        resultado, status = indice.resolver(nome, 25)
        assert status == "ok"
        assert resultado.valor == 1000.0


def test_resolver_expressa_usa_variante_expressa_da_tabela():
    indice = montar(
        faixa(veiculo="Carreta", valor=1000.0),
        faixa(veiculo="Carreta (Rota Expressa)", valor=1500.0),
        faixa(veiculo="Truck", valor=1100.0),
        faixa(veiculo="Truck (Rota Expressa)", valor=1600.0),
    )

    resultado, status = indice.resolver("CARRETA - EXPRESSA", 25)
    assert (resultado.veiculo, resultado.valor, status) == ("Carreta (Rota Expressa)", 1500.0, "ok")
    resultado, status = indice.resolver("TRUCK - EXPRESSA", 25)
    assert (resultado.veiculo, resultado.valor, status) == ("Truck (Rota Expressa)", 1600.0, "ok")
    resultado, status = indice.resolver("CARRETA", 25)
    assert (resultado.veiculo, resultado.valor, status) == ("Carreta", 1000.0, "ok")


def test_resolver_informa_sem_correspondencia_para_veiculo_inexistente():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    assert indice.resolver("BITREM", 25) == (None, "sem_correspondencia")


def test_resolver_informa_sem_km_quando_km_ausente_ou_invalido():
    indice = montar(faixa(veiculo="Truck", valor=1000.0))

    assert indice.resolver("Truck", None) == (None, "sem_km")
    assert indice.resolver("Truck", "") == (None, "sem_km")


def test_resolver_informa_sem_valor_valido_quando_faixa_nao_tem_valor():
    indice = montar(faixa(veiculo="Truck", valor=None))

    assert indice.resolver("Truck", 25) == (None, "sem_valor_valido")


def test_resolver_informa_km_fora_da_faixa_acima_de_3000():
    indice = montar(faixa(inicio=2951, fim=3000, valor=20000.0))

    resultado, status = indice.resolver("Truck", 3000)
    assert (resultado.valor, status) == (20000.0, "ok")
    assert indice.resolver("Truck", 3001) == (None, "km_fora_faixa")


def test_resolver_informa_ambiguo_quando_faixas_sobrepostas_tem_precos_diferentes():
    indice = montar(
        faixa(inicio=0, fim=50, valor=1000.0, custo=800.0),
        faixa(inicio=25, fim=75, valor=1200.0, custo=900.0),
    )

    assert indice.resolver("Truck", 30) == (None, "ambiguo")


def test_resolver_aceita_faixas_sobrepostas_com_mesmo_valor_e_custo():
    indice = montar(
        faixa(inicio=0, fim=50, valor=1000.0, custo=800.0),
        faixa(inicio=25, fim=75, valor=1000.0, custo=800.0),
    )

    resultado, status = indice.resolver("Truck", 30)

    assert status == "ok"
    assert resultado.valor == 1000.0
    assert resultado.custo == 800.0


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
        "veiculo_tabela": "Truck",
        "custo_motorista": 800.0,
        "margem_spot": 434.56,
        "margem_spot_percentual": 35.2,
        "posicao_ranking": "Target SPOT",
        "status_distancia": "Curta distância",
        "faixa_km_inicio": 0.0,
        "faixa_km_fim": 50.0,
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
        "veiculo_tabela": "Truck",
        "custo_motorista": 800.0,
        "margem_spot": 300.0,
        "margem_spot_percentual": 27.27,
        "posicao_ranking": "Target SPOT",
        "status_distancia": "Curta distância",
        "faixa_km_inicio": 0.0,
        "faixa_km_fim": 50.0,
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
        "veiculo_tabela": None,
        "custo_motorista": None,
        "margem_spot": None,
        "margem_spot_percentual": None,
        "posicao_ranking": None,
        "status_distancia": None,
        "faixa_km_inicio": None,
        "faixa_km_fim": None,
    }


def test_resolver_valor_rota_marca_indisponivel_quando_loader_falha_sem_cache():
    def loader_com_erro():
        raise RuntimeError("arquivo ausente")

    provedor = ProvedorValoresTabela(loader_com_erro)
    rota = {"perfil_veiculo": "TRUCK", "km_rota": "40", "valor_frete": "Conforme tabela"}

    assert resolver_valor_rota(rota, provedor)["valor_spot_status"] == "tabela_indisponivel"


def test_resolver_valor_rota_email_menor_que_custo_gera_margem_negativa():
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1000.0, custo=800.0)])
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "R$ 500,00",
    }

    resultado = resolver_valor_rota(rota, provedor)

    assert resultado["valor_spot"] == 500.0
    assert resultado["custo_motorista"] == 800.0
    assert resultado["margem_spot"] == -300.0
    assert resultado["margem_spot_percentual"] == -60.0


def test_resolver_valor_rota_email_sem_tabela_mantem_campos_de_tabela_nulos():
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "R$ 500,00",
    }

    resultado = resolver_valor_rota(rota, None)

    assert resultado["valor_spot"] == 500.0
    assert resultado["valor_spot_fonte"] == "email"
    assert resultado["valor_spot_status"] == "ok"
    for campo in (
        "veiculo_tabela",
        "custo_motorista",
        "margem_spot",
        "margem_spot_percentual",
        "posicao_ranking",
        "status_distancia",
        "faixa_km_inicio",
        "faixa_km_fim",
    ):
        assert resultado[campo] is None


def test_resolver_valor_rota_email_sem_km_mantem_campos_de_tabela_nulos():
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1000.0)])
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "",
        "valor_frete": "R$ 500,00",
    }

    resultado = resolver_valor_rota(rota, provedor)

    assert resultado["valor_spot"] == 500.0
    assert resultado["valor_spot_fonte"] == "email"
    assert resultado["valor_spot_status"] == "ok"
    assert resultado["custo_motorista"] is None
    assert resultado["margem_spot"] is None
    assert resultado["margem_spot_percentual"] is None
    assert resultado["veiculo_tabela"] is None
    assert resultado["faixa_km_inicio"] is None


def test_resolver_valor_rota_tabela_sem_custo_mantem_margem_nula():
    provedor = ProvedorValoresTabela(
        lambda: [faixa(veiculo="Truck", valor=1100.0, custo=None)]
    )
    rota = {
        "perfil_veiculo": "TRUCK",
        "km_rota": "40",
        "valor_frete": "Conforme tabela",
    }

    resultado = resolver_valor_rota(rota, provedor)

    assert resultado["valor_spot"] == 1100.0
    assert resultado["valor_spot_fonte"] == "tabela"
    assert resultado["valor_spot_status"] == "ok"
    assert resultado["veiculo_tabela"] == "Truck"
    assert resultado["custo_motorista"] is None
    assert resultado["margem_spot"] is None
    assert resultado["margem_spot_percentual"] is None
    assert resultado["posicao_ranking"] == "Target SPOT"
    assert resultado["status_distancia"] == "Curta distância"
    assert resultado["faixa_km_inicio"] == 0.0
    assert resultado["faixa_km_fim"] == 50.0


@pytest.mark.parametrize(
    "veiculo,km,esperado",
    [
        ("BITREM", "40", "sem_correspondencia"),
        ("TRUCK", None, "sem_km"),
        ("TRUCK", "3001", "km_fora_faixa"),
    ],
)
def test_resolver_valor_rota_falha_da_tabela_sem_email_mantem_campos_nulos(veiculo, km, esperado):
    provedor = ProvedorValoresTabela(lambda: [faixa(veiculo="Truck", valor=1100.0)])
    rota = {
        "perfil_veiculo": veiculo,
        "km_rota": km,
        "valor_frete": "Conforme tabela",
    }

    resultado = resolver_valor_rota(rota, provedor)

    assert resultado["valor_spot"] is None
    assert resultado["valor_spot_fonte"] is None
    assert resultado["valor_spot_status"] == esperado
    for campo in (
        "veiculo_tabela",
        "custo_motorista",
        "margem_spot",
        "margem_spot_percentual",
        "posicao_ranking",
        "status_distancia",
        "faixa_km_inicio",
        "faixa_km_fim",
    ):
        assert resultado[campo] is None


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
    assert indice.resolver("Truck", 25)[0].valor == 200.0
    assert indice.resolver("Truck", 25)[1] == "ok"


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
    assert resultado[0]["rotas"][0]["custo_motorista"] == 800.0
    assert resultado[0]["rotas"][0]["margem_spot"] == 300.0
    assert "valor_spot" not in docs[0]["rotas"][0]
    assert resultado[0] is not docs[0]
    assert resultado[0]["rotas"][0] is not docs[0]["rotas"][0]


def test_carregar_tabela_frete_le_excel_real():
    faixas = carregar_tabela_frete()
    indice = montar_indice_km(faixas)

    assert len(faixas) == 720
    primeira = next(f for f in faixas if f["veiculo"] == "Truck" and f["km_inicio"] == 0 and f["km_fim"] == 50)
    assert primeira["valor"] == 1121.23
    assert primeira["custo"] == 856.06
    assert primeira["ranking"] == "1º Ranking"
    assert primeira["status_distancia"] == "Curta distância"

    truck_25, status = indice.resolver("Truck", 25)
    assert status == "ok"
    assert truck_25.veiculo == "Truck"
    assert truck_25.valor == 1121.23
    assert truck_25.custo == 856.06
    assert truck_25.ranking == "1º Ranking"
    assert truck_25.status_distancia == "Curta distância"

    truck_75, status = indice.resolver("Truck", 75)
    assert (truck_75.valor, status) == (1366.5, "ok")

    carreta_expressa, status = indice.resolver("CARRETA - EXPRESSA", 25)
    assert status == "ok"
    assert carreta_expressa.veiculo == "Carreta (Rota Expressa)"
    assert carreta_expressa.valor == 1741.33
    assert carreta_expressa.custo == 1329.51

    truck_expressa, status = indice.resolver("TRUCK - EXPRESSA", 75)
    assert status == "ok"
    assert truck_expressa.veiculo == "Truck (Rota Expressa)"
    assert truck_expressa.valor == 1711.67


def test_carregar_tabela_frete_arquivo_ausente_vira_tabela_indisponivel(tmp_path):
    with pytest.raises(TabelaIndisponivel):
        carregar_tabela_frete(tmp_path / "nao-existe.xlsx")


def test_carregar_tabela_frete_exige_cabecalho_custo(tmp_path):
    from openpyxl import Workbook

    caminho = tmp_path / "sem_custo.xlsx"
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Tabela de Frete"
    worksheet.append([None])
    worksheet.append(
        [
            None,
            "Tipo de operação",
            "Veículo",
            "Status_Distância",
            "Distância_Início_Km",
            "Distância_Fim_Km",
            "3PL",
            "Tarifa",
            "Posição Ranking",
        ]
    )
    worksheet.append([None, "Transf Spot", "Truck", "Curta distância", 0, 50, "3ZX", 1121.23, "1º Ranking"])
    workbook.save(caminho)

    with pytest.raises(TabelaIndisponivel):
        carregar_tabela_frete(caminho)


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
    assert rota["veiculo_tabela"] == "Truck"
    assert rota["custo_motorista"] == 800.0
    assert rota["margem_spot"] == 300.0
    assert rota["margem_spot_percentual"] == 27.27
    assert rota["posicao_ranking"] == "Target SPOT"
    assert rota["status_distancia"] == "Curta distância"
    assert rota["faixa_km_inicio"] == 0.0
    assert rota["faixa_km_fim"] == 50.0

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
