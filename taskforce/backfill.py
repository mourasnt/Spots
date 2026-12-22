import argparse
import json
import os
import re
from datetime import datetime, timedelta, timezone

import redis
from google.auth.transport.requests import Request
from google.oauth2.credentials import Credentials
from googleapiclient.discovery import build

from taskforce.parser import grupos_somente_insumos, parse_email_taskforce
from taskforce.replies import (
    analisar_resposta,
    data_da_mensagem,
    extrair_html_do_payload,
    obter_cabecalho,
)
from taskforce.store import TaskForceStore

SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"]
TOKEN_FILE = os.getenv("GMAIL_TOKEN_FILE", "token.json")
REDIS_URL = os.getenv("REDIS_URL", "redis://spots_redis:6379/0")
TAMANHO_PAGINA = 100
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


def _listar_mensagens(service, query):
    ids = []
    page_token = None
    while True:
        kwargs = {"userId": "me", "q": query, "maxResults": TAMANHO_PAGINA}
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


def _avaliar_documento(doc, store_thread, agora):
    """Atualiza o doc com a melhor resposta histórica ou o status temporal."""
    if doc.get("status") == "aceito":
        return

    monitorado_ate = _parse_iso(doc.get("monitorado_ate"))
    prazo = _parse_iso(doc.get("prazo_resposta_em"))

    melhor = None
    for thread in doc.get("threads") or []:
        thread_id = thread.get("thread_id")
        if not thread_id:
            continue
        mensagens = store_thread(thread_id)
        pedido_ids = set(thread.get("message_ids") or [])
        avaliadas = thread.setdefault("mensagens_avaliadas", [])
        for msg in mensagens:
            msg_id = msg.get("id")
            if not msg_id or msg_id in pedido_ids:
                continue
            evidencia = analisar_resposta(msg)
            if msg_id not in avaliadas:
                avaliadas.append(msg_id)
            if not evidencia:
                continue
            try:
                enviada_em = data_da_mensagem(msg)
            except (KeyError, TypeError, ValueError):
                continue
            if monitorado_ate is not None and enviada_em > monitorado_ate:
                continue
            if melhor is None or enviada_em < melhor[0]:
                melhor = (enviada_em, evidencia)

    doc["ultima_verificacao_em"] = _iso(agora)
    if melhor is not None:
        doc["status"] = "aceito"
        doc["resposta"] = melhor[1]
        doc["proxima_verificacao_em"] = None
        doc["verificacao_final_em"] = None
        return

    if doc.get("status") == "aguardando_resposta" and prazo is not None and agora >= prazo:
        doc["status"] = "nao_aceito"

    if monitorado_ate is not None and agora >= monitorado_ate:
        doc["verificacao_final_em"] = _iso(agora)
        doc["proxima_verificacao_em"] = None


def executar_backfill(service, store, dias=90, agora=None):
    """Importa pedidos e respostas Task Force dos últimos `dias`."""
    if dias <= 0:
        raise ValueError("dias deve ser maior que zero")
    agora = _normalizar_agora(agora)
    from_epoch = int((agora - timedelta(days=dias)).timestamp())
    query = (
        'from:operacao@3zx.com.br subject:"Transferência Spot" '
        f"after:{from_epoch}"
    )

    ids = _listar_mensagens(service, query)
    ids_avaliados = []
    tocados = {}
    criados = set()
    emails_avaliados = 0

    for msg_id in ids:
        if store.email_avaliado(msg_id):
            continue

        msg = service.users().messages().get(userId="me", id=msg_id, format="full").execute()
        emails_avaliados += 1
        ids_avaliados.append(msg_id)

        assunto = obter_cabecalho(msg, "Subject")
        if not assunto:
            continue

        html = extrair_html_do_payload(msg.get("payload") or {})
        grupos = parse_email_taskforce(assunto, html or "")
        if _RE_ASSUNTO_RESPOSTA.match(assunto) and not grupos_somente_insumos(grupos):
            continue
        if not grupos:
            continue

        recebido_em = data_da_mensagem(msg)
        remetente = obter_cabecalho(msg, "From")
        thread_id = msg.get("threadId") or ""
        for grupo in grupos:
            prl = grupo["prl"]
            existente = store.obter(prl)
            doc = store.registrar_pedido(
                prl=prl,
                thread_id=thread_id,
                message_id=msg_id,
                assunto=assunto,
                remetente=remetente,
                recebido_em=recebido_em,
                rotas=grupo["rotas"],
                agora=agora,
            )
            if existente is None:
                criados.add(prl)
            tocados[prl] = doc

    cache_threads = {}

    def obter_thread(thread_id):
        if thread_id not in cache_threads:
            completo = service.users().threads().get(
                userId="me", id=thread_id, format="full"
            ).execute()
            cache_threads[thread_id] = completo.get("messages") or []
        return cache_threads[thread_id]

    aceitos = nao_aceitos = aguardando = 0
    for prl, doc in tocados.items():
        _avaliar_documento(doc, obter_thread, agora)
        store.salvar(doc, agora)
        if doc.get("status") == "aceito":
            aceitos += 1
        elif doc.get("status") == "nao_aceito":
            nao_aceitos += 1
        elif doc.get("status") == "aguardando_resposta":
            aguardando += 1

    for msg_id in ids_avaliados:
        store.marcar_email_avaliado(msg_id)

    return {
        "emails_avaliados": emails_avaliados,
        "prls_criados": len(criados),
        "prls_atualizados": len(tocados),
        "aceitos": aceitos,
        "nao_aceitos": nao_aceitos,
        "aguardando": aguardando,
    }


def obter_credenciais_gmail():
    if not os.path.exists(TOKEN_FILE):
        raise RuntimeError(f"{TOKEN_FILE} não encontrado; autentique o Gmail antes do backfill.")
    creds = Credentials.from_authorized_user_file(TOKEN_FILE, SCOPES)
    if creds and creds.expired and creds.refresh_token:
        creds.refresh(Request())
        with open(TOKEN_FILE, "w") as token:
            token.write(creds.to_json())
    if not creds or not creds.valid:
        raise RuntimeError("Credenciais do Gmail inválidas; renove o token antes do backfill.")
    return creds


def main(argv=None):
    parser = argparse.ArgumentParser(description="Backfill de pedidos Spot Task Force.")
    parser.add_argument("--dias", type=int, default=90, help="Janela em dias (padrão: 90)")
    args = parser.parse_args(argv)

    creds = obter_credenciais_gmail()
    service = build("gmail", "v1", credentials=creds)
    cliente_redis = redis.Redis.from_url(REDIS_URL, decode_responses=True)
    store = TaskForceStore(cliente_redis)

    resumo = executar_backfill(service, store, dias=args.dias)
    print(json.dumps(resumo, ensure_ascii=False))
    return resumo


if __name__ == "__main__":
    main()
