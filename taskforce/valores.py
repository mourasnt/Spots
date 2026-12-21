"""Valores dos spots Task Force vindos do e-mail ou da tabela do Google Sheets."""

import math
import os
import re
import threading
import time
import unicodedata
from dataclasses import dataclass

from taskforce.parser import normalizar_chave

SHEET_ID_PADRAO = "1KieVP10o2zpy_DrXpFNT1rdOztEb-mb9Mwq6DerlCWE"
SHEET_TAB_PADRAO = "Página1"
SHEET_CREDENCIAIS_PADRAO = "credentials_sheets.json"
SHEET_TTL_PADRAO = 600
SHEETS_SCOPES = ["https://www.googleapis.com/auth/spreadsheets.readonly"]

STATUS_OK = "ok"
STATUS_SEM_CORRESPONDENCIA = "sem_correspondencia"
STATUS_AMBIGUO = "ambiguo"
STATUS_SEM_VALOR_VALIDO = "sem_valor_valido"
STATUS_TABELA_INDISPONIVEL = "tabela_indisponivel"

_CAMPOS_EMAIL = ("valor_spot", "valor_frete")
_CHAVES_EMAIL = (
    "valor do spot",
    "valor spot",
    "r frete",
    "frete",
    "valor do frete",
    "valor frete",
)
_RE_FAIXA_KM = re.compile(r"\bate\s*(\d+(?:[.,]\d+)?)\s*km\b")
_RE_NUMERO = re.compile(r"\d+(?:[.,]\d+)?")


class TabelaIndisponivel(RuntimeError):
    """A tabela de valores não pôde ser lida ou está em formato inválido."""


def normalizar_codigo(texto):
    """Normaliza códigos de origem/destino/veículo para comparação."""
    if texto is None:
        return ""
    decomposto = unicodedata.normalize("NFKD", str(texto))
    sem_acento = "".join(c for c in decomposto if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]+", "", sem_acento.casefold())


def parse_money(valor):
    """Converte moeda brasileira em float; textos sem valor retornam None."""
    if isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)):
        numero = float(valor)
        if not math.isfinite(numero) or numero < 0:
            return None
        return round(numero, 2)
    if valor is None:
        return None

    texto = str(valor).replace("\xa0", " ").strip()
    if not texto:
        return None
    texto = re.sub(r"^R\$\s*", "", texto, flags=re.IGNORECASE).strip()
    if not texto or not re.fullmatch(r"\d[\d.,\s]*", texto):
        return None
    texto = re.sub(r"\s+", "", texto)
    if texto.endswith((".", ",")):
        return None

    if "," in texto and "." in texto:
        if texto.rfind(",") > texto.rfind("."):
            texto = texto.replace(".", "").replace(",", ".")
        else:
            texto = texto.replace(",", "")
    elif "," in texto:
        partes = texto.split(",")
        if len(partes) == 2 and 1 <= len(partes[1]) <= 2:
            texto = texto.replace(",", ".")
        else:
            return None
    elif "." in texto:
        partes = texto.split(".")
        if len(partes) == 2:
            if len(partes[1]) <= 2:
                pass
            elif len(partes[1]) == 3:
                texto = texto.replace(".", "")
            else:
                return None
        elif all(len(parte) == 3 for parte in partes[1:]):
            texto = texto.replace(".", "")
        else:
            return None

    if texto.count(".") > 1:
        return None
    try:
        numero = float(texto)
    except ValueError:
        return None
    if not math.isfinite(numero) or numero < 0:
        return None
    return round(numero, 2)


def parse_km(valor):
    if valor is None or isinstance(valor, bool):
        return None
    if isinstance(valor, (int, float)):
        if not math.isfinite(float(valor)) or float(valor) < 0:
            return None
        return float(valor)
    match = _RE_NUMERO.search(str(valor))
    if not match:
        return None
    try:
        numero = float(match.group(0).replace(",", "."))
    except ValueError:
        return None
    if not math.isfinite(numero) or numero < 0:
        return None
    return numero


def _faixa_km(operacao):
    match = _RE_FAIXA_KM.search(normalizar_chave(operacao))
    if not match:
        return None
    try:
        return float(match.group(1).replace(",", "."))
    except ValueError:
        return None


@dataclass(frozen=True)
class LinhaTabela:
    origem: str
    destino: str
    veiculo: str
    veiculo_normalizado: str
    operacao: str
    cliente: str
    tipo_servico: str
    valor: float | None
    valor_bruto: str
    task_force: bool
    faixa_km: float | None


def _indices_cabecalho(cabecalhos):
    mapa = {}
    for indice, cabecalho in enumerate(cabecalhos or []):
        chave = normalizar_chave(cabecalho)
        if not chave:
            continue
        if chave in ("cod origem", "codigo origem", "codigo de origem") and "origem" not in mapa:
            mapa["origem"] = indice
        elif chave in ("cod destino", "codigo destino", "codigo de destino") and "destino" not in mapa:
            mapa["destino"] = indice
        elif chave in ("veiculo", "perfil do veiculo") and "veiculo" not in mapa:
            mapa["veiculo"] = indice
        elif chave in ("operacao", "tipo de operacao") and "operacao" not in mapa:
            mapa["operacao"] = indice
        elif chave in ("cliente",) and "cliente" not in mapa:
            mapa["cliente"] = indice
        elif chave in ("tipo de servico", "servico") and "servico" not in mapa:
            mapa["servico"] = indice
        elif chave.startswith("valor do servico") and "valor" not in mapa:
            mapa["valor"] = indice

    obrigatorios = ("origem", "destino", "valor")
    if any(campo not in mapa for campo in obrigatorios):
        raise TabelaIndisponivel(
            "Cabeçalhos obrigatórios não encontrados: COD. ORIGEM, COD. DESTINO e VALOR DO SERVIÇO."
        )
    return mapa


def _celula(linha, indice):
    if indice is None or indice >= len(linha):
        return ""
    return str(linha[indice] or "").strip()


def montar_indice(valores_planilha):
    """Monta o índice consultável a partir das linhas retornadas pelo Sheets."""
    linhas = list(valores_planilha or [])
    if not linhas:
        raise TabelaIndisponivel("Planilha de valores vazia.")
    cabecalhos = linhas[0]
    mapa = _indices_cabecalho(cabecalhos)
    indice = IndiceValores()

    for bruta in linhas[1:]:
        origem = _celula(bruta, mapa["origem"])
        destino = _celula(bruta, mapa["destino"])
        if not origem and not destino:
            continue
        veiculo = _celula(bruta, mapa.get("veiculo"))
        operacao = _celula(bruta, mapa.get("operacao"))
        cliente = _celula(bruta, mapa.get("cliente"))
        tipo_servico = _celula(bruta, mapa.get("servico"))
        valor_bruto = _celula(bruta, mapa["valor"])
        operacao_chave = normalizar_chave(operacao)
        cliente_chave = normalizar_chave(cliente)
        task_force = "task force" in operacao_chave or "task force" in cliente_chave

        linha = LinhaTabela(
            origem=origem,
            destino=destino,
            veiculo=veiculo,
            veiculo_normalizado=normalizar_codigo(veiculo),
            operacao=operacao,
            cliente=cliente,
            tipo_servico=tipo_servico,
            valor=parse_money(valor_bruto),
            valor_bruto=valor_bruto,
            task_force=task_force,
            faixa_km=_faixa_km(operacao),
        )
        indice.adicionar(linha)

    return indice


class IndiceValores:
    def __init__(self):
        self._por_par = {}
        self.total_linhas = 0
        self.linhas_com_valor = 0

    def adicionar(self, linha):
        chave = (normalizar_codigo(linha.origem), normalizar_codigo(linha.destino))
        if not chave[0] or not chave[1]:
            return
        self._por_par.setdefault(chave, []).append(linha)
        self.total_linhas += 1
        if linha.valor is not None:
            self.linhas_com_valor += 1

    def resolver(self, origem, destino, veiculo="", km=None):
        chave = (normalizar_codigo(origem), normalizar_codigo(destino))
        if not chave[0] or not chave[1]:
            return None, STATUS_SEM_CORRESPONDENCIA
        linhas = self._por_par.get(chave)
        if not linhas:
            return None, STATUS_SEM_CORRESPONDENCIA

        validas = [linha for linha in linhas if linha.valor is not None]
        if not validas:
            return None, STATUS_SEM_VALOR_VALIDO

        task_force = [linha for linha in validas if linha.task_force]
        candidatas = task_force or validas

        veiculo_normalizado = normalizar_codigo(veiculo)
        if veiculo_normalizado:
            do_veiculo = [linha for linha in candidatas if linha.veiculo_normalizado == veiculo_normalizado]
            if not do_veiculo:
                return None, STATUS_SEM_CORRESPONDENCIA
            candidatas = do_veiculo

        com_faixa = [linha for linha in candidatas if linha.faixa_km is not None]
        if com_faixa:
            if km is not None:
                cobrem = [linha for linha in com_faixa if km <= linha.faixa_km]
                if not cobrem:
                    return None, STATUS_SEM_CORRESPONDENCIA
                menor_faixa = min(linha.faixa_km for linha in cobrem)
                candidatas = [linha for linha in cobrem if linha.faixa_km == menor_faixa]
            else:
                candidatas = com_faixa

        valores = {round(linha.valor, 2) for linha in candidatas}
        if len(valores) == 1:
            return next(iter(valores)), STATUS_OK
        if len(valores) > 1:
            return None, STATUS_AMBIGUO
        return None, STATUS_SEM_VALOR_VALIDO


class ProvedorValoresTabela:
    """Cache em memória da tabela, preservando a última leitura boa em falhas."""

    def __init__(self, loader, ttl_segundos=SHEET_TTL_PADRAO, clock=time.monotonic):
        self._loader = loader
        self._ttl = ttl_segundos
        self._clock = clock
        self._lock = threading.Lock()
        self._indice = None
        self._carregado_em = None
        self._ultimo_erro = None

    def obter_indice(self, forcar=False):
        with self._lock:
            agora = self._clock()
            cache_valido = (
                self._indice is not None
                and self._carregado_em is not None
                and (agora - self._carregado_em) < self._ttl
            )
            if not forcar and cache_valido:
                return self._indice

            try:
                linhas = self._loader()
                indice = montar_indice(linhas)
            except Exception as exc:
                self._ultimo_erro = str(exc)
                if self._indice is not None:
                    self._carregado_em = agora
                    return self._indice
                raise TabelaIndisponivel(f"Não foi possível carregar a tabela de valores: {exc}") from exc

            self._indice = indice
            self._carregado_em = agora
            self._ultimo_erro = None
            return indice


def _valor_do_email(rota):
    for campo in _CAMPOS_EMAIL:
        valor = parse_money(rota.get(campo))
        if valor is not None:
            return valor
    campos = rota.get("campos")
    if isinstance(campos, dict):
        for chave, valor_bruto in campos.items():
            if normalizar_chave(chave) in _CHAVES_EMAIL:
                valor = parse_money(valor_bruto)
                if valor is not None:
                    return valor
    return None


def _resolver_email(rota):
    valor_email = _valor_do_email(rota)
    if valor_email is None:
        return None
    return {
        "valor_spot": valor_email,
        "valor_spot_fonte": "email",
        "valor_spot_status": STATUS_OK,
    }


def _resolver_tabela(rota, indice):
    if indice is None:
        return {
            "valor_spot": None,
            "valor_spot_fonte": None,
            "valor_spot_status": STATUS_TABELA_INDISPONIVEL,
        }
    valor, status = indice.resolver(
        rota.get("origem"),
        rota.get("destino"),
        veiculo=rota.get("perfil_veiculo") or "",
        km=parse_km(rota.get("km_rota")),
    )
    return {
        "valor_spot": valor,
        "valor_spot_fonte": "tabela" if status == STATUS_OK else None,
        "valor_spot_status": status,
    }


def resolver_valor_rota(rota, provedor=None, forcar=False):
    """Resolve o valor de uma rota: e-mail tem prioridade, depois a tabela."""
    rota = rota if isinstance(rota, dict) else {}
    por_email = _resolver_email(rota)
    if por_email is not None:
        return por_email

    if provedor is None:
        return _resolver_tabela(rota, None)

    try:
        indice = provedor.obter_indice(forcar=forcar)
    except Exception:
        indice = None
    return _resolver_tabela(rota, indice)


def enriquecer_documentos(docs, provedor=None, forcar=False):
    """Devolve cópias dos documentos com os campos de valor em cada rota."""
    indice_forcado = None
    usou_forcado = False
    if forcar and provedor is not None:
        usou_forcado = True
        try:
            indice_forcado = provedor.obter_indice(forcar=True)
        except Exception:
            indice_forcado = None

    resultado = []
    for doc in docs or []:
        copia = dict(doc)
        rotas = []
        for rota in doc.get("rotas") or []:
            rota_copia = dict(rota) if isinstance(rota, dict) else {}
            por_email = _resolver_email(rota_copia)
            if por_email is not None:
                campos_valor = por_email
            elif usou_forcado:
                campos_valor = _resolver_tabela(rota_copia, indice_forcado)
            else:
                campos_valor = resolver_valor_rota(rota_copia, provedor=provedor, forcar=False)
            rota_copia.update(campos_valor)
            rotas.append(rota_copia)
        copia["rotas"] = rotas
        resultado.append(copia)
    return resultado


def _credenciais_servico(caminho):
    from google.oauth2.service_account import Credentials

    return Credentials.from_service_account_file(caminho, scopes=SHEETS_SCOPES)


def carregar_planilha(sheet_id=None, tab=None, credenciais=None):
    sheet_id = sheet_id or os.getenv("TASKFORCE_SHEET_ID", SHEET_ID_PADRAO)
    tab = tab or os.getenv("TASKFORCE_SHEET_TAB", SHEET_TAB_PADRAO)
    credenciais = (
        credenciais
        or os.getenv("TASKFORCE_SHEETS_CREDENTIALS", SHEET_CREDENCIAIS_PADRAO)
    )
    try:
        creds = _credenciais_servico(credenciais)
        import gspread

        cliente = gspread.authorize(creds)
        planilha = cliente.open_by_key(sheet_id)
        return planilha.worksheet(tab).get_all_values()
    except Exception as exc:
        raise TabelaIndisponivel(f"Não foi possível ler a planilha de valores: {exc}") from exc


def criar_provedor_padrao():
    return ProvedorValoresTabela(loader=carregar_planilha)
