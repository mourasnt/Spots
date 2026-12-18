import base64
import re
from datetime import datetime, timezone
from email.utils import parseaddr

from bs4 import BeautifulSoup

REMETENTE_IGNORADO = "operacao@3zx.com.br"
DOMINIO_ACEITO = "3zx.com.br"

_PREFIXOS_AUTOMATICOS = (
    "noreply",
    "naoresponda",
    "mailerdaemon",
    "postmaster",
    "donotreply",
)

_RE_ATRIBUICAO_RESPOSTA = re.compile(r"^(em|on)\s+.+(escreveu|wrote):\s*$", re.IGNORECASE)
_RE_CABECALHO_ENCAMINHADO = re.compile(r"^(de|from):\s", re.IGNORECASE)
_RE_LINHA_ORIGINAL = re.compile(r"^-{2,}\s*original message\s*-{2,}$", re.IGNORECASE)


def obter_cabecalho(msg, nome):
    nome_normalizado = (nome or "").casefold()
    for header in (msg.get("payload") or {}).get("headers") or []:
        if (header.get("name") or "").casefold() == nome_normalizado:
            return header.get("value") or ""
    return ""


def data_da_mensagem(msg):
    return datetime.fromtimestamp(int(msg["internalDate"]) / 1000.0, tz=timezone.utc)


def _decodificar_data(data):
    if not data:
        return ""
    data = data.strip()
    data += "=" * (-len(data) % 4)
    try:
        return base64.urlsafe_b64decode(data.encode("ascii")).decode("utf-8", errors="replace")
    except Exception:
        return ""


def _encontrar_parte(payload, mime_type):
    if not isinstance(payload, dict):
        return None
    if payload.get("mimeType") == mime_type:
        data = (payload.get("body") or {}).get("data")
        if data:
            return data
    for parte in payload.get("parts") or []:
        encontrado = _encontrar_parte(parte, mime_type)
        if encontrado:
            return encontrado
    return None


def extrair_html_do_payload(payload):
    return _decodificar_data(_encontrar_parte(payload, "text/html")) or None


def _texto_do_payload(payload, mime_type):
    return _decodificar_data(_encontrar_parte(payload, mime_type))


def _e_inicio_atribuicao(linhas, indice):
    primeira = linhas[indice].strip()
    if not re.match(r"^(em|on)\s+", primeira, re.IGNORECASE):
        return False
    bloco = []
    for i in range(indice, min(indice + 6, len(linhas))):
        parte = linhas[i].strip()
        if not parte:
            break
        bloco.append(parte)
        if _RE_ATRIBUICAO_RESPOSTA.match(" ".join(bloco)):
            return True
    return False


def _remover_citacao_e_assinatura(texto):
    texto = (texto or "").replace("\r\n", "\n").replace("\r", "\n")
    texto = texto.replace("\xa0", " ")

    linhas_originais = texto.split("\n")
    linhas = []
    for indice, linha in enumerate(linhas_originais):
        limpa = linha.strip()
        if limpa in ("--", "-- "):
            break
        if limpa.startswith(">"):
            break
        if _e_inicio_atribuicao(linhas_originais, indice):
            break
        if _RE_CABECALHO_ENCAMINHADO.match(limpa):
            break
        if _RE_LINHA_ORIGINAL.match(limpa) or re.match(r"^_{5,}$", limpa):
            break
        linhas.append(linha)

    texto = "\n".join(linhas)
    texto = texto.replace("\u200b", "").replace("\u200c", "").replace("\u200d", "").replace("\ufeff", "")
    return " ".join(texto.split())


def _limpar_html(html):
    sopa = BeautifulSoup(html or "", "html.parser")
    for elemento in sopa.select(
        ".gmail_quote, blockquote, .gmail_signature, "
        "[data-smartmail='gmail_signature'], a.gmail_plusreply"
    ):
        elemento.decompose()
    return _remover_citacao_e_assinatura(sopa.get_text("\n"))


def _limpar_texto_plano(texto):
    return _remover_citacao_e_assinatura(texto)


def _remetente_qualificado(endereco):
    if not endereco or "@" not in endereco:
        return False
    local, dominio = endereco.rsplit("@", 1)
    if dominio.casefold() != DOMINIO_ACEITO:
        return False
    if endereco.casefold() == REMETENTE_IGNORADO:
        return False
    local_normalizado = re.sub(r"[^a-z0-9]", "", local.casefold())
    if any(local_normalizado.startswith(prefixo) for prefixo in _PREFIXOS_AUTOMATICOS):
        return False
    return True


def analisar_resposta(msg):
    """Retorna a evidência da resposta se a mensagem for um aceite válido."""
    if "DRAFT" in (msg.get("labelIds") or []):
        return None

    nome, endereco = parseaddr(obter_cabecalho(msg, "From"))
    endereco = endereco.strip().casefold()
    if not _remetente_qualificado(endereco):
        return None

    payload = msg.get("payload") or {}
    texto_plano = _limpar_texto_plano(_texto_do_payload(payload, "text/plain"))
    texto = texto_plano
    if not texto:
        texto = _limpar_html(extrair_html_do_payload(payload) or "")
    if not texto:
        return None

    return {
        "message_id": msg.get("id"),
        "remetente": endereco,
        "nome": " ".join((nome or "").split()),
        "recebido_em": data_da_mensagem(msg).isoformat(),
        "trecho": texto[:300],
    }
