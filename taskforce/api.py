import re
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from flask import Blueprint, jsonify, request
from flask_login import login_required

from taskforce.parser import canonical_prl, normalizar_chave
from taskforce.store import TaskForceStore
from taskforce.valores import enriquecer_documentos

STATUS_VALIDOS = ("aguardando_resposta", "aceito", "nao_aceito")
FUSO_NEGOCIO = ZoneInfo("America/Sao_Paulo")
LIMITE_PADRAO = 50
LIMITE_MAXIMO = 200
_RE_DATA = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class _ParametroInvalido(ValueError):
    pass


def _erro(mensagem):
    return jsonify({"success": False, "error": mensagem}), 400


def _inteiro_parametro(nome, padrao, minimo, maximo=None):
    bruto = request.args.get(nome)
    if bruto is None:
        return padrao
    try:
        valor = int(bruto)
    except (TypeError, ValueError):
        raise _ParametroInvalido(f"Parâmetro '{nome}' deve ser um número inteiro.")
    if valor < minimo or (maximo is not None and valor > maximo):
        faixa = f"entre {minimo} e {maximo}" if maximo is not None else f"maior ou igual a {minimo}"
        raise _ParametroInvalido(f"Parâmetro '{nome}' deve ser {faixa}.")
    return valor


def _data_parametro(nome):
    bruto = request.args.get(nome)
    if bruto is None:
        return None
    bruto = bruto.strip()
    if not _RE_DATA.match(bruto):
        raise _ParametroInvalido(f"Parâmetro '{nome}' deve estar no formato YYYY-MM-DD.")
    try:
        return date.fromisoformat(bruto)
    except ValueError:
        raise _ParametroInvalido(f"Parâmetro '{nome}' não é uma data válida.")


def _data_local_recebimento(doc):
    bruto = doc.get("recebido_em")
    if not bruto:
        return None
    try:
        quando = datetime.fromisoformat(str(bruto).replace("Z", "+00:00"))
    except ValueError:
        return None
    if quando.tzinfo is None:
        quando = quando.replace(tzinfo=timezone.utc)
    return quando.astimezone(FUSO_NEGOCIO).date()


def _normalizar_prl_busca(valor):
    valor = (valor or "").strip()
    if not valor:
        return None
    if valor.isdigit():
        return f"PRL-{valor}"
    return canonical_prl(valor) or valor.upper()


def _doc_casa_com_rota(doc, termo_normalizado):
    for rota in doc.get("rotas") or []:
        for campo in ("rota", "origem", "destino"):
            if termo_normalizado in normalizar_chave(rota.get(campo)):
                return True
    return False


def criar_blueprint_taskforce(redis_client, provedor_valores=None):
    bp = Blueprint("taskforce_api", __name__)
    store = TaskForceStore(redis_client)

    @bp.route("/api/taskforce", methods=["GET"])
    @login_required
    def listar_taskforce():
        status = request.args.get("status")
        if status is not None:
            status = status.strip()
            if status not in STATUS_VALIDOS:
                return _erro(
                    "Parâmetro 'status' inválido. Use aguardando_resposta, aceito ou nao_aceito."
                )

        prl = _normalizar_prl_busca(request.args.get("prl"))
        rota = (request.args.get("rota") or "").strip()
        rota_normalizada = normalizar_chave(rota) if rota else None

        try:
            de = _data_parametro("de")
            ate = _data_parametro("ate")
            if de and ate and de > ate:
                raise _ParametroInvalido("Parâmetro 'de' não pode ser posterior a 'ate'.")
            limite = _inteiro_parametro("limit", LIMITE_PADRAO, 1, LIMITE_MAXIMO)
            offset = _inteiro_parametro("offset", 0, 0)
        except _ParametroInvalido as erro:
            return _erro(str(erro))

        todos = store.listar()
        resumo = {chave: 0 for chave in STATUS_VALIDOS}
        for doc in todos:
            if doc.get("status") in resumo:
                resumo[doc["status"]] += 1

        filtrados = []
        for doc in todos:
            if status is not None and doc.get("status") != status:
                continue
            if prl is not None and (doc.get("prl") or "").upper() != prl:
                continue

            if de is not None or ate is not None:
                data_recebimento = _data_local_recebimento(doc)
                if data_recebimento is None:
                    continue
                if de is not None and data_recebimento < de:
                    continue
                if ate is not None and data_recebimento > ate:
                    continue

            if rota_normalizada and not _doc_casa_com_rota(doc, rota_normalizada):
                continue

            filtrados.append(doc)

        total = len(filtrados)
        pagina = filtrados[offset:offset + limite]
        forcar_tabela = str(request.args.get("forcar_tabela") or "").strip().lower() in (
            "1",
            "true",
            "sim",
        )
        pagina = enriquecer_documentos(
            pagina,
            provedor=provedor_valores,
            forcar=forcar_tabela,
        )
        return jsonify(
            {
                "success": True,
                "total": total,
                "resumo": resumo,
                "items": pagina,
            }
        )

    return bp
