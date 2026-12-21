"""Valores dos spots Task Force por faixa de KM da tabela local de frete."""

import math
import os
import re
import threading
import time
import unicodedata
from dataclasses import dataclass
from pathlib import Path

from taskforce.parser import normalizar_chave

TABELA_FRETE_PADRAO = Path(__file__).resolve().parent.parent / "data" / "tabela_frete_spot_taskforce.xlsx"
TABELA_TTL_PADRAO = 600

STATUS_OK = "ok"
STATUS_SEM_CORRESPONDENCIA = "sem_correspondencia"
STATUS_SEM_KM = "sem_km"
STATUS_KM_FORA_FAIXA = "km_fora_faixa"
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
_RE_NUMERO = re.compile(r"\d+(?:[.,]\d+)?")
_ALIASES_VEICULO = {
    "carretaexpressa": "carretarotaexpressa",
    "truckexpressa": "truckrotaexpressa",
}


class TabelaIndisponivel(RuntimeError):
    """A tabela de frete não pôde ser lida ou está em formato inválido."""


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


def _texto_ou_none(valor):
    if valor is None:
        return None
    texto = str(valor).strip()
    return texto or None


def _normalizar_veiculo(veiculo):
    chave = normalizar_codigo(veiculo)
    return _ALIASES_VEICULO.get(chave, chave)


@dataclass(frozen=True)
class FaixaKm:
    veiculo: str
    veiculo_normalizado: str
    km_inicio: float
    km_fim: float
    valor: float | None
    custo: float | None = None
    ranking: str | None = None
    status_distancia: str | None = None


class IndiceFaixasKm:
    def __init__(self):
        self._por_veiculo = {}
        self.total_faixas = 0
        self.faixas_com_valor = 0

    def adicionar(self, faixa):
        chave = _normalizar_veiculo(faixa.veiculo)
        if not chave:
            return
        self._por_veiculo.setdefault(chave, []).append(faixa)
        self.total_faixas += 1
        if faixa.valor is not None:
            self.faixas_com_valor += 1

    def resolver(self, veiculo, km):
        chave = _normalizar_veiculo(veiculo)
        if not chave:
            return None, STATUS_SEM_CORRESPONDENCIA
        faixas = self._por_veiculo.get(chave)
        if not faixas:
            return None, STATUS_SEM_CORRESPONDENCIA

        km_numero = parse_km(km)
        if km_numero is None:
            return None, STATUS_SEM_KM

        validas = [faixa for faixa in faixas if faixa.valor is not None]
        if not validas:
            return None, STATUS_SEM_VALOR_VALIDO

        cobrem = [
            faixa
            for faixa in validas
            if faixa.km_inicio <= km_numero <= faixa.km_fim
        ]
        if not cobrem:
            return None, STATUS_KM_FORA_FAIXA

        precos = {
            (
                round(faixa.valor, 2),
                None if faixa.custo is None else round(faixa.custo, 2),
            )
            for faixa in cobrem
        }
        if len(precos) == 1:
            return cobrem[0], STATUS_OK
        return None, STATUS_AMBIGUO


def _indices_cabecalho(cabecalhos):
    mapa = {}
    for indice, cabecalho in enumerate(cabecalhos or []):
        chave = normalizar_chave(cabecalho)
        if chave in ("veiculo", "perfil do veiculo") and "veiculo" not in mapa:
            mapa["veiculo"] = indice
        elif chave in ("status distancia", "status da distancia") and "status_distancia" not in mapa:
            mapa["status_distancia"] = indice
        elif chave in ("distancia inicio km", "distancia inicial km") and "km_inicio" not in mapa:
            mapa["km_inicio"] = indice
        elif chave in ("distancia fim km", "distancia final km") and "km_fim" not in mapa:
            mapa["km_fim"] = indice
        elif chave in ("tarifa", "valor", "valor do servico") and "valor" not in mapa:
            mapa["valor"] = indice
        elif chave in ("posicao ranking", "posicao no ranking", "ranking") and "ranking" not in mapa:
            mapa["ranking"] = indice
        elif chave in ("custo motorista", "custo do motorista") and "custo" not in mapa:
            mapa["custo"] = indice

    obrigatorios = ("veiculo", "km_inicio", "km_fim", "valor", "custo")
    if any(campo not in mapa for campo in obrigatorios):
        raise TabelaIndisponivel(
            "Cabeçalhos obrigatórios não encontrados: Veículo, Distância_Início_Km, "
            "Distância_Fim_Km, Tarifa e Custo motorista."
        )
    return mapa


def _celula(linha, indice):
    if indice is None or indice >= len(linha):
        return None
    return linha[indice]


def carregar_tabela_frete(caminho=None):
    """Lê o Excel local e devolve as faixas de frete por veículo e KM."""
    caminho = caminho or os.getenv("TASKFORCE_TABELA_FRETE") or TABELA_FRETE_PADRAO
    try:
        from openpyxl import load_workbook

        workbook = load_workbook(filename=str(caminho), read_only=True, data_only=True)
    except Exception as exc:
        raise TabelaIndisponivel(f"Não foi possível abrir a tabela de frete: {exc}") from exc

    try:
        nome_aba = "Tabela de Frete" if "Tabela de Frete" in workbook.sheetnames else workbook.sheetnames[0]
        worksheet = workbook[nome_aba]
        linhas = worksheet.iter_rows(values_only=True)
        next(linhas, None)
        cabecalhos = next(linhas, None)
        mapa = _indices_cabecalho(cabecalhos)

        faixas = []
        for bruta in linhas:
            veiculo = _celula(bruta, mapa["veiculo"])
            if not str(veiculo or "").strip():
                continue
            km_inicio = parse_km(_celula(bruta, mapa["km_inicio"]))
            km_fim = parse_km(_celula(bruta, mapa["km_fim"]))
            valor = parse_money(_celula(bruta, mapa["valor"]))
            custo = parse_money(_celula(bruta, mapa["custo"]))
            ranking = _texto_ou_none(_celula(bruta, mapa.get("ranking")))
            status_distancia = _texto_ou_none(_celula(bruta, mapa.get("status_distancia")))
            if km_inicio is None or km_fim is None or km_fim < km_inicio:
                continue
            faixas.append(
                {
                    "veiculo": str(veiculo).strip(),
                    "km_inicio": km_inicio,
                    "km_fim": km_fim,
                    "valor": valor,
                    "custo": custo,
                    "ranking": ranking,
                    "status_distancia": status_distancia,
                }
            )
    finally:
        workbook.close()

    if not faixas:
        raise TabelaIndisponivel("Tabela de frete vazia.")
    return faixas


def montar_indice_km(faixas):
    """Monta o índice consultável a partir das faixas lidas do Excel."""
    indice = IndiceFaixasKm()
    for bruta in faixas or []:
        if not isinstance(bruta, dict):
            continue
        veiculo = str(bruta.get("veiculo") or "").strip()
        km_inicio = parse_km(bruta.get("km_inicio"))
        km_fim = parse_km(bruta.get("km_fim"))
        valor = parse_money(bruta.get("valor"))
        custo = parse_money(bruta.get("custo"))
        ranking = _texto_ou_none(bruta.get("ranking"))
        status_distancia = _texto_ou_none(bruta.get("status_distancia"))
        if not veiculo or km_inicio is None or km_fim is None or km_fim < km_inicio:
            continue
        indice.adicionar(
            FaixaKm(
                veiculo=veiculo,
                veiculo_normalizado=_normalizar_veiculo(veiculo),
                km_inicio=km_inicio,
                km_fim=km_fim,
                valor=valor,
                custo=custo,
                ranking=ranking,
                status_distancia=status_distancia,
            )
        )

    if indice.total_faixas == 0:
        raise TabelaIndisponivel("Tabela de frete sem faixas válidas.")
    return indice


class ProvedorValoresTabela:
    """Cache em memória da tabela, preservando a última leitura boa em falhas."""

    def __init__(self, loader, ttl_segundos=TABELA_TTL_PADRAO, clock=time.monotonic):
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
                faixas = self._loader()
                indice = montar_indice_km(faixas)
            except Exception as exc:
                self._ultimo_erro = str(exc)
                if self._indice is not None:
                    self._carregado_em = agora
                    return self._indice
                raise TabelaIndisponivel(f"Não foi possível carregar a tabela de frete: {exc}") from exc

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


def _resultado_rota(rota, indice):
    """Combina valor de e-mail e faixa de KM no resultado completo da rota."""
    valor_email = _valor_do_email(rota)
    if indice is None:
        faixa, status_tabela = None, STATUS_TABELA_INDISPONIVEL
    else:
        faixa, status_tabela = indice.resolver(
            rota.get("perfil_veiculo"),
            rota.get("km_rota"),
        )

    if valor_email is not None:
        valor_spot = valor_email
        valor_spot_fonte = "email"
        valor_spot_status = STATUS_OK
    else:
        valor_spot = faixa.valor if faixa is not None else None
        valor_spot_fonte = "tabela" if status_tabela == STATUS_OK else None
        valor_spot_status = status_tabela

    custo_motorista = faixa.custo if faixa is not None else None
    margem_spot = None
    margem_spot_percentual = None
    if valor_spot is not None and custo_motorista is not None:
        margem_spot = round(valor_spot - custo_motorista, 2)
        if valor_spot > 0:
            margem_spot_percentual = round(margem_spot / valor_spot * 100, 2)

    return {
        "valor_spot": valor_spot,
        "valor_spot_fonte": valor_spot_fonte,
        "valor_spot_status": valor_spot_status,
        "veiculo_tabela": faixa.veiculo if faixa is not None else None,
        "custo_motorista": custo_motorista,
        "margem_spot": margem_spot,
        "margem_spot_percentual": margem_spot_percentual,
        "posicao_ranking": faixa.ranking if faixa is not None else None,
        "status_distancia": faixa.status_distancia if faixa is not None else None,
        "faixa_km_inicio": faixa.km_inicio if faixa is not None else None,
        "faixa_km_fim": faixa.km_fim if faixa is not None else None,
    }


def _obter_indice(provedor, forcar=False):
    if provedor is None:
        return None
    try:
        return provedor.obter_indice(forcar=forcar)
    except Exception:
        return None


def resolver_valor_rota(rota, provedor=None, forcar=False):
    """Resolve valor, custo, margem e faixa de uma rota; e-mail tem prioridade."""
    rota = rota if isinstance(rota, dict) else {}
    indice = _obter_indice(provedor, forcar=forcar)
    return _resultado_rota(rota, indice)


def enriquecer_documentos(docs, provedor=None, forcar=False):
    """Devolve cópias dos documentos com os campos de valor em cada rota."""
    indice = _obter_indice(provedor, forcar=forcar)

    resultado = []
    for doc in docs or []:
        copia = dict(doc)
        rotas = []
        for rota in doc.get("rotas") or []:
            rota_copia = dict(rota) if isinstance(rota, dict) else {}
            rota_copia.update(_resultado_rota(rota_copia, indice))
            rotas.append(rota_copia)
        copia["rotas"] = rotas
        resultado.append(copia)
    return resultado


def criar_provedor_padrao():
    return ProvedorValoresTabela(loader=carregar_tabela_frete)
