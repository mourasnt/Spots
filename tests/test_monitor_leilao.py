from tests.helpers import montar_tabela_html


def _html_leilao(linhas, cabecalhos=None):
    cabecalhos = cabecalhos or ["Viagem", "Número", "Origem", "Destino", "ETA Origem", "Veículo"]
    return montar_tabela_html(cabecalhos, linhas)


def test_extrai_dados_de_spot_regular_de_seis_colunas():
    from monitor_leiloes import extrair_dados_spot_leilao

    html = _html_leilao(
        [["Leilão SP", "12345", "[SoC] SoC_SP_São Bernardo do Campo", "[LSP] LSP-126", "21-12-2026", "TRUCK"]]
    )

    dados = extrair_dados_spot_leilao(html)

    assert dados == {
        "nome_viagem": "Leilão SP",
        "numero_viagem": "12345",
        "origem": "SoC_SP_São Bernardo do Campo",
        "destino": "LSP-126",
        "eta_origem": "21/12/2026",
        "veiculo": "TRUCK",
    }


def test_html_com_tipo_taskforce_nao_e_extraido_como_spot_regular():
    from monitor_leiloes import extrair_dados_spot_leilao

    html = _html_leilao(
        [["X", "12345", "[A] B", "[C] D", "Task Force", "TRUCK"]],
        cabecalhos=["Viagem", "Número", "Origem", "Destino", "Tipo de operação", "Veículo"],
    )

    assert extrair_dados_spot_leilao(html) is None


def test_tabela_com_tipo_operacao_diferente_continua_sendo_extraida():
    from monitor_leiloes import extrair_dados_spot_leilao

    html = _html_leilao(
        [["X", "12345", "[A] B", "[C] D", "Transferência Spot", "TRUCK"]],
        cabecalhos=["Viagem", "Número", "Origem", "Destino", "Tipo de operação", "Veículo"],
    )

    dados = extrair_dados_spot_leilao(html)

    assert dados is not None
    assert dados["numero_viagem"] == "12345"


def test_html_com_quebra_de_linha_ou_tags_no_cabecalho_ainda_e_taskforce():
    from monitor_leiloes import extrair_dados_spot_leilao

    html = (
        "<table><tr>"
        "<th>Viagem</th><th>Número</th><th>Origem</th><th>Destino</th>"
        "<th>Tipo de <br>operação</th><th>Veículo</th>"
        "</tr><tr>"
        "<td>X</td><td>12345</td><td>[A] B</td><td>[C] D</td>"
        "<td><span>Task</span> <span>Force</span></td><td>TRUCK</td>"
        "</tr></table>"
    )

    assert extrair_dados_spot_leilao(html) is None


def test_html_sem_tabela_ou_linha_suficiente_retorna_none():
    from monitor_leiloes import extrair_dados_spot_leilao

    assert extrair_dados_spot_leilao("<p>sem tabela</p>") is None
    assert extrair_dados_spot_leilao(_html_leilao([])) is None
