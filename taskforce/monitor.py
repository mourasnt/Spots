import logging
import re
from datetime import datetime, timedelta, timezone

from taskforce.parser import grupos_somente_insumos, parse_email_taskforce
from taskforce.replies import (
    analisar_resposta,
    data_da_mensagem,
    extrair_html_do_payload,
    obter_cabecalho,
)

logger = logging.getLogger(__name__)

JANELA_INICIAL = timedelta(days=90)
OVERLAP_BUSCA = timedelta(minutes=5)
PRAZO_RESPOSTA = timedelta(hours=1)
JANELA_MONITORAMENTO = timedelta(days=7)
INTERVALO_VERIFICACAO_ATE_24H = timedelta(minutes=30)
INTERVALO_VERIFICACAO_APOS_24H = timedelta(hours=6)
TAMANHO_PAGINA_GMAIL = 100

_RE_ASSUNTO_RESPOSTA = re.compile(r"^\s*(re|res|fwd|fw|enc)\s*:", re.IGNORECASE)


def _iso(quando):
    return quando.astimezone(timezone.utc).isoformat()


def _parse_iso(valor):
    if not valor:
        return None
    return datetime.fromisoformat(str(valor).replace("Z", "+00:00")).astimezone(timezone.utc)


def _normalizar_agora(agora):
    if agora is None:
        return datetime.now(timezone.utc)
    if agora.tzinfo is None:
        return agora.replace(tzinfo=timezone.utc)
    return agora.astimezone(timezone.utc)


def _listar_ids_mensagens(service, query):
    ids = []
    page_token = None
    while True:
        kwargs = {"userId": "me", "q": query, "maxResults": TAMANHO_PAGINA_GMAIL}
        if page_token:
            kwargs["pageToken"] = page_token
        resposta = service.users().messages().list(**kwargs).execute()
        for mensagem in resposta.get("messages") or []:
            if mensagem.get("id"):
                ids.append(mensagem["id"])
        page_token = resposta.get("nextPageToken")
        if not page_token:
            break
    return ids


def _descobrir_pedidos(service, store, agora):
    ultimo_scan = store.obter_ultimo_scan()
    importacao_inicial = not store.janela_inicial_concluida()
    if importacao_inicial:
        store.limpar_emails_avaliados()
    if importacao_inicial or not ultimo_scan:
        base = agora - JANELA_INICIAL
    else:
        base = ultimo_scan - OVERLAP_BUSCA
    query = (
        'from:operacao@3zx.com.br subject:"Transferência Spot" '
        f"after:{int(base.timestamp())}"
    )

    avaliados = 0
    criados = 0

    for msg_id in _listar_ids_mensagens(service, query):
        if store.email_avaliado(msg_id):
            continue

        msg = service.users().messages().get(userId="me", id=msg_id, format="full").execute()
        avaliados += 1

        assunto = obter_cabecalho(msg, "Subject")
        if not assunto:
            store.marcar_email_avaliado(msg_id)
            continue

        html = extrair_html_do_payload(msg.get("payload") or {})
        grupos = parse_email_taskforce(assunto, html or "")

        if _RE_ASSUNTO_RESPOSTA.match(assunto) and not grupos_somente_insumos(grupos):
            store.marcar_email_avaliado(msg_id)
            continue

        if grupos:
            recebido_em = data_da_mensagem(msg)
            remetente = obter_cabecalho(msg, "From")
            thread_id = msg.get("threadId") or ""
            for grupo in grupos:
                prl = grupo["prl"]
                novo = store.obter(prl) is None
                store.registrar_pedido(
                    prl=prl,
                    thread_id=thread_id,
                    message_id=msg_id,
                    assunto=assunto,
                    remetente=remetente,
                    recebido_em=recebido_em,
                    rotas=grupo["rotas"],
                    agora=agora,
                )
                if novo:
                    criados += 1

        store.marcar_email_avaliado(msg_id)

    return avaliados, criados, importacao_inicial


def _tem_novas_mensagens(service, thread):
    thread_id = thread.get("thread_id")
    if not thread_id:
        return None, []
    minimal = service.users().threads().get(userId="me", id=thread_id, format="minimal").execute()
    ids_thread = [m.get("id") for m in (minimal.get("messages") or []) if m.get("id")]
    conhecidos = set(thread.get("message_ids") or []) | set(thread.get("mensagens_avaliadas") or [])
    novos = [msg_id for msg_id in ids_thread if msg_id not in conhecidos]
    return thread_id, novos


def _verificar_doc(service, doc, agora):
    recebido = _parse_iso(doc.get("recebido_em"))
    prazo = _parse_iso(doc.get("prazo_resposta_em"))
    monitorado_ate = _parse_iso(doc.get("monitorado_ate"))

    melhor = None
    houve_falha_em_thread = False
    for thread in doc.get("threads") or []:
        try:
            thread_id, novos_ids = _tem_novas_mensagens(service, thread)
            if not thread_id:
                continue
            if not novos_ids:
                continue

            completo = service.users().threads().get(userId="me", id=thread_id, format="full").execute()
            mensagens_por_id = {m.get("id"): m for m in (completo.get("messages") or [])}
            avaliadas = thread.setdefault("mensagens_avaliadas", [])

            for msg_id in novos_ids:
                if msg_id in avaliadas:
                    continue
                msg = mensagens_por_id.get(msg_id)
                if msg is None:
                    avaliadas.append(msg_id)
                    continue
                avaliadas.append(msg_id)

                evidencia = analisar_resposta(msg)
                if not evidencia:
                    continue

                try:
                    enviada_em = data_da_mensagem(msg)
                except (KeyError, TypeError, ValueError):
                    logger.warning("Mensagem %s sem internalDate válido", msg_id)
                    continue

                if monitorado_ate is not None and enviada_em > monitorado_ate:
                    continue

                if melhor is None or enviada_em < melhor[0]:
                    melhor = (enviada_em, evidencia)
        except Exception:
            houve_falha_em_thread = True
            logger.exception(
                "Erro ao verificar thread %s do PRL %s",
                thread.get("thread_id"),
                doc.get("prl"),
            )
            continue

    doc["ultima_verificacao_em"] = _iso(agora)

    if melhor is not None:
        doc["status"] = "aceito"
        doc["resposta"] = melhor[1]
        doc["proxima_verificacao_em"] = None
        return

    if doc.get("status") == "aguardando_resposta" and prazo is not None and agora >= prazo:
        doc["status"] = "nao_aceito"

    if houve_falha_em_thread:
        doc["proxima_verificacao_em"] = None
        return

    if monitorado_ate is not None and agora >= monitorado_ate:
        doc["verificacao_final_em"] = _iso(agora)
        doc["proxima_verificacao_em"] = None
    elif doc.get("status") == "nao_aceito":
        if recebido is not None and agora < recebido + timedelta(hours=24):
            intervalo = INTERVALO_VERIFICACAO_ATE_24H
        else:
            intervalo = INTERVALO_VERIFICACAO_APOS_24H
        doc["proxima_verificacao_em"] = _iso(agora + intervalo)
    else:
        doc["proxima_verificacao_em"] = None


def _avaliar_prls(service, store, agora):
    verificados = 0
    for doc in store.listar():
        if doc.get("status") == "aceito" or doc.get("verificacao_final_em"):
            continue

        monitorado_ate = _parse_iso(doc.get("monitorado_ate"))
        finalizada = monitorado_ate is not None and agora >= monitorado_ate
        proxima = _parse_iso(doc.get("proxima_verificacao_em"))

        if doc.get("status") == "nao_aceito" and not finalizada and proxima is not None and agora < proxima:
            continue

        verificados += 1
        try:
            _verificar_doc(service, doc, agora)
            store.salvar(doc, agora)
        except Exception:
            logger.exception("Erro ao avaliar o PRL %s", doc.get("prl"))
            continue

    return verificados


def processar_taskforce(service, store, agora=None):
    """Executa um ciclo de descoberta e acompanhamento dos Spots Task Force."""
    agora = _normalizar_agora(agora)
    avaliados, criados, importacao_inicial = _descobrir_pedidos(service, store, agora)
    store.salvar_ultimo_scan(agora)
    if importacao_inicial:
        store.marcar_janela_inicial_concluida(agora)
    verificados = _avaliar_prls(service, store, agora)
    return {
        "pedidos_avaliados": avaliados,
        "prls_criados": criados,
        "prls_verificados": verificados,
    }
