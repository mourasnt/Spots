from tests.helpers import (
    CABECALHOS_TASKFORCE,
    LINHA_TASKFORCE_5057,
    montar_email_taskforce,
    montar_tabela_html,
)
from taskforce.parser import (
    canonical_prl,
    linha_e_task_force,
    normalizar_chave,
    parse_email_taskforce,
)


def test_canonical_prl_aceita_formatos_variados():
    assert canonical_prl("PRL-5057") == "PRL-5057"
    assert canonical_prl("PRL 5057") == "PRL-5057"
    assert canonical_prl("prl-0042") == "PRL-0042"
    assert canonical_prl("sem codigo") is None
    assert canonical_prl(None) is None


def test_normalizar_chave_remove_acentos_e_simbolos():
    assert normalizar_chave("  Tipo de Operação  ") == "tipo de operacao"
    assert normalizar_chave("R$ Frete") == "r frete"
    assert normalizar_chave("Se Sim, Quantos?") == "se sim quantos"


def test_parse_exemplo_taskforce_real():
    assunto, html = montar_email_taskforce([LINHA_TASKFORCE_5057])
    grupos = parse_email_taskforce(assunto, html)

    assert len(grupos) == 1
    grupo = grupos[0]
    assert grupo["prl"] == "PRL-5057"
    assert len(grupo["rotas"]) == 1

    rota = grupo["rotas"][0]
    assert rota["origem"] == "SOC SP33"
    assert rota["destino"] == "LSP-126"
    assert rota["rota"] == "LSP-126"
    assert rota["km_rota"] == "155"
    assert rota["data_coleta"] == "segunda-feira, 21 de dezembro de 2026"
    assert rota["horario_coleta"] == "13:00"
    assert rota["quantidade_viagens"] == "1"
    assert rota["perfil_veiculo"] == "TRUCK"
    assert rota["precisa_ajudantes"] == "Não"
    assert rota["material"] == "Enxoval"
    assert rota["tipo_operacao"] == "Task Force"
    assert rota["solicitante"] == "anderson.rsilva@shopee.com"
    assert rota["valor_frete"] == "Conforme tabela"
    assert rota["jira"] == "PRL-5057"
    assert rota["campos"]["JIRA"] == "PRL-5057"
    assert rota["campos"]["R$ Frete"] == "Conforme tabela"


def test_monitora_transferencia_de_insumos_como_task_force():
    linha = list(LINHA_TASKFORCE_5057)
    linha[11] = "Transferência de Insumos"
    assunto, html = montar_email_taskforce([linha])

    grupos = parse_email_taskforce(assunto, html)

    assert len(grupos) == 1
    grupo = grupos[0]
    assert grupo["prl"] == "PRL-5057"
    assert len(grupo["rotas"]) == 1
    assert grupo["rotas"][0]["tipo_operacao"] == "Transferência de Insumos"


def test_monitora_transferencia_insumos_sem_preposicao():
    linha = list(LINHA_TASKFORCE_5057)
    linha[11] = "Transferência Insumos"
    assunto, html = montar_email_taskforce([linha])

    grupos = parse_email_taskforce(assunto, html)

    assert len(grupos) == 1
    assert grupos[0]["prl"] == "PRL-5057"


def test_monitora_taskforce_e_insumos_no_mesmo_email():
    insumos = list(LINHA_TASKFORCE_5057)
    insumos[11] = "Transferência de Insumos"
    insumos[2] = "LSP-999"
    insumos[15] = "PRL-5058"
    assunto, html = montar_email_taskforce([insumos, LINHA_TASKFORCE_5057])

    grupos = parse_email_taskforce(assunto, html)

    assert [g["prl"] for g in grupos] == ["PRL-5058", "PRL-5057"]
    assert [r["rota"] for r in grupos[0]["rotas"]] == ["LSP-999"]
    assert [r["rota"] for r in grupos[1]["rotas"]] == ["LSP-126"]


def test_grupos_somente_insumos_detecta_apenas_insumos():
    from taskforce.parser import grupos_somente_insumos

    insumos = [{"prl": "PRL-1", "rotas": [{"tipo_operacao": "Transferência de Insumos"}]}]
    taskforce = [{"prl": "PRL-2", "rotas": [{"tipo_operacao": "Task Force"}]}]
    misto = [
        {"prl": "PRL-3", "rotas": [{"tipo_operacao": "Task Force"}, {"tipo_operacao": "Transferência de Insumos"}]}
    ]

    assert grupos_somente_insumos(insumos) is True
    assert grupos_somente_insumos(taskforce) is False
    assert grupos_somente_insumos(misto) is False
    assert grupos_somente_insumos([]) is False


def test_ignora_tipos_fora_do_escopo_do_monitor():
    for tipo in ("Campanha", "Devolução Spot RTS", "Transferência de Equipamento"):
        linha = list(LINHA_TASKFORCE_5057)
        linha[11] = tipo
        assunto, html = montar_email_taskforce([linha])
        assert parse_email_taskforce(assunto, html) == []


def test_mapeia_colunas_por_cabecalho_com_ordem_diferente_e_coluna_extra():
    cabecalhos = ["JIRA", "Tipo de operação", "Rota", "Origem", "Destino", "R$ Frete", "Observação"]
    linha = ["PRL-5057", "Task Force", "LSP-126", "SOC SP33", "LSP-126", "Conforme tabela", "extra"]
    assunto, html = montar_email_taskforce([linha], cabecalhos=cabecalhos)

    grupos = parse_email_taskforce(assunto, html)

    rota = grupos[0]["rotas"][0]
    assert rota["rota"] == "LSP-126"
    assert rota["origem"] == "SOC SP33"
    assert rota["destino"] == "LSP-126"
    assert rota["valor_frete"] == "Conforme tabela"
    assert rota["quantidade_viagens"] == ""
    assert rota["campos"]["Observação"] == "extra"


def test_prl_usa_jira_com_fallback_para_assunto_e_descarta_sem_prl():
    cabecalhos = ["Origem", "Tipo de operação", "JIRA"]
    assunto, html = montar_email_taskforce(
        [["SOC SP33", "Task Force", ""]], cabecalhos=cabecalhos, assunto="Transferência Spot PRL-5057 | LSP-126"
    )
    assert parse_email_taskforce(assunto, html)[0]["prl"] == "PRL-5057"

    assunto, html = montar_email_taskforce(
        [["SOC SP33", "Task Force", "PRL-5057"]], cabecalhos=cabecalhos, assunto="Transferência Spot PRL-9999"
    )
    assert parse_email_taskforce(assunto, html)[0]["prl"] == "PRL-5057"

    assunto, html = montar_email_taskforce(
        [["SOC SP33", "Task Force", ""]], cabecalhos=cabecalhos, assunto="Transferência Spot sem codigo"
    )
    assert parse_email_taskforce(assunto, html) == []


def test_deduplica_linhas_identicas_e_agrupa_por_prl():
    segunda_rota = list(LINHA_TASKFORCE_5057)
    segunda_rota[2] = "LSP-127"
    segunda_rota[3] = "LSP-127"
    outro_prl = list(LINHA_TASKFORCE_5057)
    outro_prl[15] = "PRL-5058"
    assunto, html = montar_email_taskforce(
        [LINHA_TASKFORCE_5057, list(LINHA_TASKFORCE_5057), segunda_rota, outro_prl]
    )

    grupos = parse_email_taskforce(assunto, html)

    assert [g["prl"] for g in grupos] == ["PRL-5057", "PRL-5058"]
    assert [r["rota"] for r in grupos[0]["rotas"]] == ["LSP-126", "LSP-127"]
    assert [r["rota"] for r in grupos[1]["rotas"]] == ["LSP-126"]


def test_linha_e_task_force_detecta_tipos_monitorados():
    assert linha_e_task_force(["Origem", "Tipo de operação"], ["X", "Task Force"]) is True
    assert linha_e_task_force(["Origem", "Tipo de operação"], ["X", "Transferência de Insumos"]) is True
    assert linha_e_task_force(["Origem", "Tipo de operação"], ["X", "Transferência Insumos"]) is True
    assert linha_e_task_force(["Origem", "Tipo de operação"], ["X", "Campanha"]) is False
    assert linha_e_task_force(["Origem", "Destino"], ["X", "Task Force"]) is False


def test_html_sem_tabela_retorna_vazio():
    assert parse_email_taskforce("Transferência Spot PRL-5057", "<p>sem tabela</p>") == []
