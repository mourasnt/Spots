from html import escape

CABECALHOS_TASKFORCE = [
    "Origem",
    "Destino",
    "Rota",
    "KM da Rota (somente ida)",
    "Data da coleta",
    "Horário da coleta",
    "Quantidade de viagens",
    "Perfil do Veículo",
    "Precisa de ajudantes?",
    "Se Sim, Quantos?",
    "Material",
    "Tipo de operação",
    "Solicitante",
    "Transportadora",
    "R$ Frete",
    "JIRA",
]

LINHA_TASKFORCE_5057 = [
    "SOC SP33",
    "LSP-126",
    "LSP-126",
    "155",
    "segunda-feira, 21 de dezembro de 2026",
    "13:00",
    "1",
    "TRUCK",
    "Não",
    "",
    "Enxoval",
    "Task Force",
    "anderson.rsilva@shopee.com",
    "",
    "Conforme tabela",
    "PRL-5057",
]


def montar_tabela_html(cabecalhos, linhas):
    ths = "".join(f"<th>{escape(str(c))}</th>" for c in cabecalhos)
    trs = "".join(
        "<tr>" + "".join(f"<td>{escape(str(v))}</td>" for v in linha) + "</tr>"
        for linha in linhas
    )
    return f"<table><tr>{ths}</tr>{trs}</table>"


def montar_email_taskforce(linhas, cabecalhos=None, assunto="Transferência Spot PRL-5057 | LSP-126 | 21/12/2026"):
    cabecalhos = cabecalhos or CABECALHOS_TASKFORCE
    return assunto, f"<html><body><p>Prezados,</p>{montar_tabela_html(cabecalhos, linhas)}</body></html>"
