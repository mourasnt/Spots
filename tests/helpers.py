import base64
from datetime import datetime, timezone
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


def b64url(texto):
    return base64.urlsafe_b64encode(texto.encode("utf-8")).decode("ascii").rstrip("=")


def montar_mensagem_gmail(
    msg_id="msg-1",
    remetente="Emmanuel Souza <emmanuel.souza@3zx.com.br>",
    texto=None,
    html=None,
    recebido_em=None,
    labels=None,
    assunto="Re: [3ZX] Transferência Spot (PRL-4744)",
    thread_id="thread-1",
):
    recebido_em = recebido_em or datetime(2026, 11, 19, 17, 36, tzinfo=timezone.utc)
    headers = [
        {"name": "From", "value": remetente},
        {"name": "Subject", "value": assunto},
    ]

    if texto is not None and html is not None:
        payload = {
            "mimeType": "multipart/alternative",
            "headers": headers,
            "parts": [
                {"mimeType": "text/plain", "body": {"data": b64url(texto)}},
                {"mimeType": "text/html", "body": {"data": b64url(html)}},
            ],
        }
    elif html is not None:
        payload = {"mimeType": "text/html", "headers": headers, "body": {"data": b64url(html)}}
    else:
        payload = {
            "mimeType": "text/plain",
            "headers": headers,
            "body": {"data": b64url(texto if texto is not None else "")},
        }

    return {
        "id": msg_id,
        "threadId": thread_id,
        "labelIds": labels if labels is not None else ["INBOX"],
        "internalDate": str(int(recebido_em.timestamp() * 1000)),
        "payload": payload,
    }
