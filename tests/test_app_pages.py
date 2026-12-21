from datetime import datetime, timedelta, timezone

import pytest

from taskforce.store import TaskForceStore

UTC = timezone.utc


@pytest.fixture
def pagina_app(monkeypatch, redis_client):
    import app as app_module

    monkeypatch.setattr(app_module, "redis_client", redis_client)
    monkeypatch.setenv("ADMIN_USERNAME", "admin")
    monkeypatch.setenv("ADMIN_PASSWORD", "senha-teste")
    app_module.app.config.update(TESTING=True, WTF_CSRF_ENABLED=False)
    return app_module


def _login(client):
    resposta = client.post(
        "/login",
        data={"username": "admin", "password": "senha-teste"},
        follow_redirects=False,
    )
    assert resposta.status_code == 302
    return resposta


def test_login_renderiza_novo_design_com_assets_locais(pagina_app):
    client = pagina_app.app.test_client()

    pagina = client.get("/login").get_data(as_text=True)

    assert "Entrar no painel" in pagina
    assert "css/app.css" in pagina
    assert "js/core.js" in pagina
    assert "fonts.googleapis" not in pagina
    assert "fonts.gstatic" not in pagina
    assert 'id="toggle-password"' in pagina
    assert "<title>Entrar — 3ZX</title>" in pagina
    assert "3ZX" in pagina
    assert "3ZX Operations" not in pagina
    assert 'class="login-brand"' not in pagina
    assert "login-corridor" not in pagina
    assert "login-chips" not in pagina
    assert "Operação Shopee em um só lugar" not in pagina
    assert "3ZX" in pagina
    assert "3ZX Operations" not in pagina
    assert 'class="login-brand"' not in pagina
    assert "login-corridor" not in pagina
    assert "login-chips" not in pagina


def test_login_credenciais_invalidas_mostram_erro(pagina_app):
    client = pagina_app.app.test_client()

    resposta = client.post("/login", data={"username": "admin", "password": "errada"})

    assert resposta.status_code == 200
    assert "Usuário ou senha incorretos." in resposta.get_data(as_text=True)


def test_shell_autenticado_tem_navegacao_e_status(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    pagina = client.get("/").get_data(as_text=True)

    assert "app-shell" in pagina
    assert 'id="rail-toggle"' in pagina
    assert 'href="/taskforce"' in pagina
    assert 'href="/origens"' in pagina
    assert 'id="rail-status-label"' in pagina
    assert 'id="toast-stack"' in pagina
    assert "fonts.googleapis" not in pagina


def test_paginas_exigem_login(pagina_app):
    client = pagina_app.app.test_client()
    for rota in ("/", "/taskforce", "/origens"):
        resposta = client.get(rota)
        assert resposta.status_code == 302
        assert "/login" in resposta.headers["Location"]


def test_login_redireciona_para_visao_geral(pagina_app):
    client = pagina_app.app.test_client()

    resposta = _login(client)

    assert resposta.headers["Location"].endswith("/")
    assert client.get("/login").status_code == 302
    assert client.get("/login").headers["Location"].endswith("/")


def test_taskforce_renderiza_dashboard_e_scripts(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    pagina = client.get("/taskforce").get_data(as_text=True)

    for marcador in (
        'id="kpi-band"',
        'id="tf-values-band"',
        'id="tf-veiculo"',
        'id="tf-origem"',
        'id="chart-evolution"',
        'id="chart-status"',
        'id="chart-oportunidades"',
        'id="evolution-warning"',
        'id="status-warning"',
        'id="oportunidades-warning"',
        'data-value-toggle="evolucao"',
        'data-value-toggle="status"',
        'data-value-toggle="oportunidades"',
        'data-mode="receita"',
        'data-mode="custo"',
        'data-mode="margem"',
        'data-mode="veiculo"',
        'data-mode="origem_veiculo"',
        "Receita total",
        "Receita aceita",
        "Receita recusada",
        "Custo motorista",
        "Ticket médio por spot",
        "Oportunidades",
        "Margem recusada",
        'id="orders-table"',
        'id="order-drawer"',
        "js/taskforce-core.js",
        "js/taskforce.js",
        "Exportar CSV",
    ):
        assert marcador in pagina
    assert 'id="chart-routes"' not in pagina
    assert 'id="chart-heatmap"' not in pagina
    assert "Ritmo da operação" not in pagina


def test_visao_geral_renderiza_marcadores_e_overview_js(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    pagina = client.get("/").get_data(as_text=True)

    for marcador in (
        'id="overview-kpis"',
        'id="ov-periodo"',
        'data-ov-periodo="30"',
        'id="ov-evolution"',
        'id="ov-status"',
        'id="ov-oportunidades"',
        'id="ov-kpi-receita-aceita"',
        'id="ov-kpi-receita-recusada"',
        'id="ov-kpi-margem-aceita"',
        'id="recent-orders"',
        'id="ov-recent-list"',
        'id="monitor-panel"',
        "js/overview.js",
        "js/taskforce-core.js",
        "Últimos pedidos",
        "Onde está a margem recusada",
        "Monitor e dados",
    ):
        assert marcador in pagina
    assert 'id="chart-heatmap"' not in pagina
    assert "Custo motorista" not in pagina


def test_paginas_autenticadas_renderizam_titulos(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    assert b"Vis" in client.get("/").data
    assert b"Task Force" in client.get("/taskforce").data
    assert b"Origens" in client.get("/origens").data


def test_origens_renderiza_nova_ui_e_js(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    pagina = client.get("/origens").get_data(as_text=True)

    for marcador in (
        'id="origens-app"',
        'id="nova-origem"',
        'id="buscar-origem"',
        'id="origens-list"',
        'id="salvar-origens"',
        'id="origens-form"',
        "js/origens.js",
    ):
        assert marcador in pagina
    assert "disabled" in pagina


def test_post_origens_salva_no_redis_e_renderiza(pagina_app, redis_client):
    client = pagina_app.app.test_client()
    _login(client)

    resposta = client.post(
        "/origens",
        data={"origens": "Origem A\nOrigem B\nOrigem A\n"},
        follow_redirects=True,
    )

    assert resposta.status_code == 200
    assert redis_client.lrange("spots:origens", 0, -1) == ["Origem A", "Origem B"]
    pagina = client.get("/origens").get_data(as_text=True)
    assert "Origem A" in pagina
    assert "Origem B" in pagina


def test_api_status_mantem_campos_e_adiciona_resumo_taskforce(pagina_app, redis_client):
    store = TaskForceStore(redis_client)
    recebido = datetime(2026, 12, 16, 13, 0, tzinfo=UTC)
    agora = datetime(2026, 12, 18, 12, 0, tzinfo=UTC)

    for prl, status, finalizado in (
        ("PRL-1", "aguardando_resposta", False),
        ("PRL-2", "nao_aceito", False),
        ("PRL-3", "nao_aceito", True),
        ("PRL-4", "aceito", False),
    ):
        doc = store.registrar_pedido(
            prl=prl,
            thread_id=f"t-{prl}",
            message_id=f"m-{prl}",
            assunto=f"Transferência Spot {prl}",
            remetente="Operação 3ZX <operacao@3zx.com.br>",
            recebido_em=recebido,
            rotas=[{"rota": "R1", "campos": {"JIRA": prl}}],
            agora=agora,
        )
        doc["status"] = status
        if finalizado:
            doc["verificacao_final_em"] = agora.isoformat()
        store.salvar(doc, agora)

    ultimo_scan = datetime(2026, 12, 18, 11, 30, tzinfo=UTC)
    store.salvar_ultimo_scan(ultimo_scan)
    redis_client.rpush("spots:origens", "Origem A")
    redis_client.sadd("spots:processed_emails", "m1", "m2")

    client = pagina_app.app.test_client()
    _login(client)
    resposta = client.get("/api/status")

    assert resposta.status_code == 200
    dados = resposta.get_json()
    assert dados["success"] is True
    assert dados["database"] == "Redis"
    assert dados["redis_connected"] is True
    assert dados["origens_count"] == 1
    assert dados["emails_processed"] == 2
    assert dados["user"] == "admin"
    assert dados["taskforce_em_acompanhamento"] == 2
    assert dados["taskforce_ultimo_scan"] == ultimo_scan.isoformat()


def test_api_status_retorna_ultimo_scan_nulo_quando_ausente(pagina_app):
    client = pagina_app.app.test_client()
    _login(client)

    dados = client.get("/api/status").get_json()

    assert dados["success"] is True
    assert dados["taskforce_em_acompanhamento"] == 0
    assert dados["taskforce_ultimo_scan"] is None
