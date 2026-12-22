import json
import re
from datetime import datetime, timedelta, timezone

CHAVE_PRLS = "taskforce:prls"
CHAVE_EMAILS_AVALIADOS = "taskforce:processed_emails"
CHAVE_ULTIMO_SCAN = "taskforce:ultimo_scan"
CHAVE_JANELA_INICIAL_CONCLUIDA = "taskforce:janela_inicial_concluida"
ESCOPO_JANELA_INICIAL = "insumos-2"


def _iso(quando):
    return quando.astimezone(timezone.utc).isoformat()


def _parse_data(valor):
    if isinstance(valor, datetime):
        return valor.astimezone(timezone.utc)
    if not valor:
        return None
    return datetime.fromisoformat(str(valor).replace("Z", "+00:00")).astimezone(timezone.utc)


def _chave_prl(prl):
    return f"taskforce:prl:{prl}"


def _chave_rota(rota):
    campos = rota.get("campos")
    if not isinstance(campos, dict):
        campos = {k: v for k, v in rota.items() if k != "id"}
    return json.dumps(campos, sort_keys=True, ensure_ascii=False, default=str)


class TaskForceStore:
    def __init__(self, redis_client):
        self.redis = redis_client

    def email_avaliado(self, message_id):
        return bool(self.redis.sismember(CHAVE_EMAILS_AVALIADOS, message_id))

    def marcar_email_avaliado(self, message_id):
        self.redis.sadd(CHAVE_EMAILS_AVALIADOS, message_id)

    def limpar_emails_avaliados(self):
        self.redis.delete(CHAVE_EMAILS_AVALIADOS)

    def obter_ultimo_scan(self):
        return _parse_data(self.redis.get(CHAVE_ULTIMO_SCAN))

    def salvar_ultimo_scan(self, quando):
        self.redis.set(CHAVE_ULTIMO_SCAN, _iso(quando))

    def janela_inicial_concluida(self):
        """Marca concluída apenas quando o escopo atual já foi importado."""
        return self.redis.get(CHAVE_JANELA_INICIAL_CONCLUIDA) == ESCOPO_JANELA_INICIAL

    def marcar_janela_inicial_concluida(self, quando):
        self.redis.set(CHAVE_JANELA_INICIAL_CONCLUIDA, ESCOPO_JANELA_INICIAL)

    def obter(self, prl):
        bruto = self.redis.get(_chave_prl(prl))
        if not bruto:
            return None
        return json.loads(bruto)

    def salvar(self, doc, agora):
        doc["atualizado_em"] = _iso(agora)
        self.redis.set(_chave_prl(doc["prl"]), json.dumps(doc, ensure_ascii=False))
        return doc

    def listar(self):
        prls = self.redis.zrevrange(CHAVE_PRLS, 0, -1)
        if not prls:
            return []
        chaves = [_chave_prl(prl) for prl in prls]
        documentos = []
        for bruto in self.redis.mget(chaves):
            if bruto:
                documentos.append(json.loads(bruto))
        return documentos

    def registrar_pedido(
        self,
        prl,
        thread_id,
        message_id,
        assunto,
        remetente,
        recebido_em,
        rotas,
        agora,
    ):
        recebido_em = _parse_data(recebido_em)
        agora = _parse_data(agora)
        recebido_iso = _iso(recebido_em)
        doc = self.obter(prl)

        if doc is None:
            doc = {
                "prl": prl,
                "status": "aguardando_resposta",
                "assunto": assunto,
                "remetente": remetente,
                "recebido_em": recebido_iso,
                "prazo_resposta_em": _iso(recebido_em + timedelta(hours=1)),
                "monitorado_ate": _iso(recebido_em + timedelta(days=7)),
                "threads": [],
                "rotas": [],
                "resposta": None,
                "ultima_verificacao_em": None,
                "proxima_verificacao_em": None,
                "verificacao_final_em": None,
                "atualizado_em": _iso(agora),
            }
        else:
            limite_atual = _parse_data(doc.get("monitorado_ate"))
            novo_limite = recebido_em + timedelta(days=7)
            if limite_atual is None or novo_limite > limite_atual:
                doc["monitorado_ate"] = _iso(novo_limite)
                if doc.get("status") != "aceito":
                    doc["verificacao_final_em"] = None
                    doc["proxima_verificacao_em"] = None

        thread = next((t for t in doc["threads"] if t.get("thread_id") == thread_id), None)
        if thread is None:
            doc["threads"].append(
                {
                    "thread_id": thread_id,
                    "message_ids": [message_id],
                    "mensagens_avaliadas": [],
                    "recebido_em": recebido_iso,
                }
            )
        elif message_id not in thread.setdefault("message_ids", []):
            thread["message_ids"].append(message_id)

        vistas = {_chave_rota(r) for r in doc["rotas"]}
        maior_sequencia = 0
        for rota in doc["rotas"]:
            match = re.search(r"-(\d+)$", str(rota.get("id") or ""))
            if match:
                maior_sequencia = max(maior_sequencia, int(match.group(1)))

        for rota in rotas or []:
            chave = _chave_rota(rota)
            if chave in vistas:
                continue
            vistas.add(chave)
            nova = dict(rota)
            nova.pop("id", None)
            maior_sequencia += 1
            nova["id"] = f"{prl}-{maior_sequencia:02d}"
            doc["rotas"].append(nova)

        doc["atualizado_em"] = _iso(agora)
        pipeline = self.redis.pipeline()
        pipeline.set(_chave_prl(prl), json.dumps(doc, ensure_ascii=False))
        pipeline.zadd(CHAVE_PRLS, {prl: recebido_em.timestamp()})
        pipeline.execute()
        return doc
