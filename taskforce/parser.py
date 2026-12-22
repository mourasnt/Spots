import re
import unicodedata

from bs4 import BeautifulSoup

PRL_RE = re.compile(r"PRL\s*[-\u2013\u2014]?\s*(\d+)", re.IGNORECASE)

CAMPOS_CANONICOS = (
    "rota",
    "origem",
    "destino",
    "km_rota",
    "data_coleta",
    "horario_coleta",
    "quantidade_viagens",
    "perfil_veiculo",
    "precisa_ajudantes",
    "qtd_ajudantes",
    "material",
    "tipo_operacao",
    "transportadora",
    "valor_frete",
    "valor_spot",
    "solicitante",
    "jira",
)

ALIASES_CABECALHO = {
    "origem": "origem",
    "destino": "destino",
    "rota": "rota",
    "km da rota": "km_rota",
    "km da rota somente ida": "km_rota",
    "data da coleta": "data_coleta",
    "horario da coleta": "horario_coleta",
    "quantidade de viagens": "quantidade_viagens",
    "perfil do veiculo": "perfil_veiculo",
    "precisa de ajudantes": "precisa_ajudantes",
    "se sim quantos": "qtd_ajudantes",
    "material": "material",
    "tipo de operacao": "tipo_operacao",
    "solicitante": "solicitante",
    "transportadora": "transportadora",
    "r frete": "valor_frete",
    "frete": "valor_frete",
    "valor do frete": "valor_frete",
    "valor frete": "valor_frete",
    "valor do spot": "valor_spot",
    "valor spot": "valor_spot",
    "jira": "jira",
    "prl": "jira",
}

TIPOS_MONITORADOS = {
    "task force",
    "transferencia de insumos",
    "transferencia insumos",
}

TIPOS_INSUMOS = {
    "transferencia de insumos",
    "transferencia insumos",
}


def normalizar_chave(texto):
    """Normaliza cabeçalhos/valores: sem acento, minúsculo, só alfanumérico."""
    if texto is None:
        return ""
    decomposto = unicodedata.normalize("NFKD", str(texto))
    sem_acento = "".join(c for c in decomposto if not unicodedata.combining(c))
    apenas_alnum = re.sub(r"[^a-z0-9]+", " ", sem_acento.casefold())
    return " ".join(apenas_alnum.split())


def canonical_prl(valor):
    """Extrai o primeiro PRL do texto e devolve no formato PRL-<dígitos>."""
    if not valor:
        return None
    match = PRL_RE.search(str(valor))
    if not match:
        return None
    return f"PRL-{match.group(1)}"


def _limpar_valor(texto):
    return " ".join(str(texto or "").split())


def _celulas(tr):
    return tr.find_all(["th", "td"])


def _cabecalhos_da_linha(tr):
    return [_limpar_valor(c.get_text(" ", strip=True)) for c in _celulas(tr)]


def linha_e_task_force(cabecalhos, valores):
    """Informa se a linha é monitorável como Task Force (Task Force ou Insumos)."""
    mapa = {}
    for indice, cabecalho in enumerate(cabecalhos or []):
        campo = ALIASES_CABECALHO.get(normalizar_chave(cabecalho))
        if campo:
            mapa[campo] = indice

    indice_tipo = mapa.get("tipo_operacao")
    if indice_tipo is None or indice_tipo >= len(valores or []):
        return False
    return normalizar_chave(valores[indice_tipo]) in TIPOS_MONITORADOS


def grupos_somente_insumos(grupos):
    """Informa se todos os grupos de rotas são de Insumos."""
    rotas = [rota for grupo in grupos or [] for rota in grupo.get("rotas") or []]
    if not rotas:
        return False
    return all(
        normalizar_chave(rota.get("tipo_operacao")) in TIPOS_INSUMOS
        for rota in rotas
    )


def parse_email_taskforce(assunto, html):
    """Extrai grupos de rotas Task Force agrupados por PRL.

    Retorna uma lista de {"prl": str, "rotas": [dict, ...]} na ordem em que
    cada PRL aparece no e-mail. Rotas idênticas dentro do mesmo PRL são unidas.
    """
    if not html:
        return []

    sopa = BeautifulSoup(html, "html.parser")
    grupos = {}
    vistas_por_prl = {}

    for tabela in sopa.find_all("table"):
        linhas = tabela.find_all("tr")
        for indice_cabecalho, tr_cabecalho in enumerate(linhas):
            cabecalhos = _cabecalhos_da_linha(tr_cabecalho)
            mapa = {}
            for indice, cabecalho in enumerate(cabecalhos):
                campo = ALIASES_CABECALHO.get(normalizar_chave(cabecalho))
                if campo and campo not in mapa:
                    mapa[campo] = indice

            if "tipo_operacao" not in mapa:
                continue

            for tr in linhas[indice_cabecalho + 1:]:
                valores = _cabecalhos_da_linha(tr)
                if len(valores) < 2:
                    continue
                if not linha_e_task_force(cabecalhos, valores):
                    continue

                campos = {}
                for indice, cabecalho in enumerate(cabecalhos):
                    if indice < len(valores):
                        campos[cabecalho] = valores[indice]

                rota = {campo: "" for campo in CAMPOS_CANONICOS}
                for campo, indice in mapa.items():
                    if indice < len(valores):
                        rota[campo] = valores[indice]
                rota["campos"] = campos

                prl = canonical_prl(rota.get("jira")) or canonical_prl(assunto)
                if not prl:
                    continue

                chave_dedup = tuple(sorted(campos.items()))
                vistas = vistas_por_prl.setdefault(prl, set())
                if chave_dedup in vistas:
                    continue
                vistas.add(chave_dedup)

                grupo = grupos.setdefault(prl, {"prl": prl, "rotas": []})
                grupo["rotas"].append(rota)

            break

    return list(grupos.values())
