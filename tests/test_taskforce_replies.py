from datetime import datetime, timezone

from tests.helpers import b64url, montar_mensagem_gmail
from taskforce.replies import (
    REMETENTE_IGNORADO,
    analisar_resposta,
    data_da_mensagem,
    extrair_html_do_payload,
    obter_cabecalho,
)


def test_resposta_real_de_pessoa_3zx_e_aceita_como_evidencia():
    msg = montar_mensagem_gmail(
        msg_id="msg-ok",
        remetente="Emmanuel Souza <emmanuel.souza@3zx.com.br>",
        texto="OK, iremos atender. @Operação 3ZX\n\nEm qui., 19 de nov. de 2026 às 14:11, Ykaro escreveu:\n> Prezados",
        recebido_em=datetime(2026, 11, 19, 17, 36, tzinfo=timezone.utc),
    )

    evidencia = analisar_resposta(msg)

    assert evidencia == {
        "message_id": "msg-ok",
        "remetente": "emmanuel.souza@3zx.com.br",
        "nome": "Emmanuel Souza",
        "recebido_em": "2026-11-19T17:36:00+00:00",
        "trecho": "OK, iremos atender. @Operação 3ZX",
    }


def test_resposta_html_remove_citacao_e_assinatura():
    html = (
        "<div>OK, iremos atender.</div>"
        "<div class='gmail_quote'>Prezados, solicitamos...</div>"
        "<div class='gmail_signature'>Emmanuel Souza</div>"
    )
    msg = montar_mensagem_gmail(html=html)

    evidencia = analisar_resposta(msg)

    assert evidencia is not None
    assert evidencia["trecho"] == "OK, iremos atender."


def test_html_so_com_citacao_e_assinatura_nao_conta():
    html = (
        "<div class='gmail_quote'>Prezados, solicitamos...</div>"
        "<div data-smartmail='gmail_signature'>Emmanuel Souza</div>"
    )
    msg = montar_mensagem_gmail(html=html)

    assert analisar_resposta(msg) is None


def test_texto_plano_remove_citacao_marcada_por_maior_e_assinatura():
    texto = (
        "OK, iremos atender.\n"
        "Em qui., 19 de nov. de 2026 às 14:11, Ykaro <ykaro.passo@shopee.com> escreveu:\n"
        "> Prezados,\n"
        "> Solicitamos...\n"
        "-- \n"
        "Emmanuel Souza\n"
        "3ZX"
    )
    msg = montar_mensagem_gmail(texto=texto)

    evidencia = analisar_resposta(msg)

    assert evidencia is not None
    assert evidencia["trecho"] == "OK, iremos atender."


def test_texto_plano_com_atribuicao_quebrada_em_varias_linhas_nao_conta():
    texto = (
        "Em seg., 21 de dez. de 2026 às 11:30, Operação 3ZX <\n"
        "operacao@3zx.com.br> escreveu:\n"
        "\n"
        "> Prezados"
    )
    msg = montar_mensagem_gmail(texto=texto)

    assert analisar_resposta(msg) is None


def test_texto_plano_com_atribuicao_quebrada_mantem_apenas_texto_proprio():
    texto = (
        "OK, iremos atender.\n"
        "\n"
        "Em seg., 21 de dez. de 2026 às 11:30, Operação 3ZX <\n"
        "operacao@3zx.com.br> escreveu:\n"
        "\n"
        "> Prezados"
    )
    msg = montar_mensagem_gmail(texto=texto)

    evidencia = analisar_resposta(msg)

    assert evidencia is not None
    assert evidencia["trecho"] == "OK, iremos atender."


def test_texto_plano_so_com_assinatura_nao_conta():
    msg = montar_mensagem_gmail(texto="-- \nEmmanuel Souza\n3ZX")

    assert analisar_resposta(msg) is None


def test_alias_operacao_nao_conta_como_resposta():
    assert REMETENTE_IGNORADO == "operacao@3zx.com.br"
    msg = montar_mensagem_gmail(
        remetente="Operação 3ZX <operacao@3zx.com.br>",
        texto="OK, iremos atender.",
    )

    assert analisar_resposta(msg) is None


def test_dominio_externo_nao_conta_como_resposta():
    msg = montar_mensagem_gmail(
        remetente="Cliente <cliente@shopee.com>",
        texto="OK, iremos atender.",
    )

    assert analisar_resposta(msg) is None


def test_remetente_automatico_nao_conta_como_resposta():
    for remetente in (
        "No Reply <no-reply@3zx.com.br>",
        "Noreply <noreply@3zx.com.br>",
        "Mailer Daemon <mailer-daemon@3zx.com.br>",
    ):
        msg = montar_mensagem_gmail(remetente=remetente, texto="OK, iremos atender.")
        assert analisar_resposta(msg) is None


def test_multipart_so_com_chip_de_mencao_nao_conta():
    msg = montar_mensagem_gmail(
        texto="+Operação 3ZX <Operacao@3zx.com.br>\r\n\r\nEm qui., 24 de set. de 2026 às 14:46, Ykaro escreveu:\r\n> Prezados",
        html=(
            '<div dir="ltr"><a class="gmail_plusreply" href="mailto:Operacao@3zx.com.br">+Operação 3ZX</a><br></div>'
            '<div class="gmail_quote">Prezados, solicitamos...</div>'
        ),
    )

    assert analisar_resposta(msg) is None


def test_multipart_prioriza_conteudo_proprio_do_html():
    msg = montar_mensagem_gmail(
        texto="+Operação 3ZX <Operacao@3zx.com.br>\r\n\r\nEm qui., 24 de set. de 2026, Ykaro escreveu:\r\n> Prezados",
        html='<div>OK, iremos atender.</div><div class="gmail_quote">Prezados, solicitamos...</div>',
    )

    evidencia = analisar_resposta(msg)

    assert evidencia is not None
    assert evidencia["trecho"] == "OK, iremos atender."


def test_corpo_so_com_chip_de_mencao_do_gmail_nao_conta():
    html = "<div><a class='gmail_plusreply' href='mailto:Operacao@3zx.com.br'>+Operação 3ZX</a><br></div>"
    msg = montar_mensagem_gmail(html=html)

    assert analisar_resposta(msg) is None


def test_rascunho_nao_conta_como_resposta():
    msg = montar_mensagem_gmail(texto="OK, iremos atender.", labels=["DRAFT"])

    assert analisar_resposta(msg) is None


def test_extrair_html_de_multipart_aninhado_sem_padding():
    payload = {
        "mimeType": "multipart/mixed",
        "parts": [
            {
                "mimeType": "multipart/alternative",
                "parts": [
                    {"mimeType": "text/plain", "body": {"data": b64url("Oi")}},
                    {"mimeType": "text/html", "body": {"data": b64url("<b>Oi</b>")}},
                ],
            }
        ],
    }

    assert extrair_html_do_payload(payload) == "<b>Oi</b>"


def test_data_e_cabecalho_da_mensagem():
    msg = montar_mensagem_gmail(
        remetente="Emmanuel Souza <emmanuel.souza@3zx.com.br>",
        recebido_em=datetime(2026, 11, 19, 17, 36, tzinfo=timezone.utc),
    )

    assert data_da_mensagem(msg) == datetime(2026, 11, 19, 17, 36, tzinfo=timezone.utc)
    assert obter_cabecalho(msg, "from") == "Emmanuel Souza <emmanuel.souza@3zx.com.br>"
    assert obter_cabecalho(msg, "Subject") == "Re: [3ZX] Transferência Spot (PRL-4744)"
    assert obter_cabecalho(msg, "In-Reply-To") == ""
