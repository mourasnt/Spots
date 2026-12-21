(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.TFCore = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const TZ = "America/Sao_Paulo";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const STATUS_LABELS = {
    aceito: "Aceito",
    nao_aceito: "Não aceito",
    aguardando_resposta: "Aguardando resposta",
  };

  const localDateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });

  const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: TZ,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const timePartsFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ,
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  });

  const WEEKDAY_INDEX = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

  function parseDate(value) {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function localDateKey(value) {
    const parsed = parseDate(value);
    if (!parsed) return null;
    return localDateFormatter.format(parsed);
  }

  function formatDateTimeSP(value) {
    const parsed = parseDate(value);
    if (!parsed) return "—";
    return dateTimeFormatter.format(parsed).replace(",", " ·");
  }

  function normalizarTexto(value) {
    return String(value == null ? "" : value)
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function canonicalPrl(value) {
    const raw = String(value == null ? "" : value).trim();
    if (!raw) return "";
    if (/^\d+$/.test(raw)) return `PRL-${raw}`;
    const match = raw.match(/PRL\s*[-–]?\s*(\d+)/i);
    return match ? `PRL-${match[1]}` : raw.toUpperCase();
  }

  function normalizarFiltroData(value) {
    if (!value) return null;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      return value.trim();
    }
    const parsed = parseDate(value);
    return parsed ? localDateKey(parsed) : null;
  }

  function textoPedido(doc) {
    const partes = [doc.prl, doc.remetente, doc.assunto, doc.status];
    if (doc.resposta) {
      partes.push(doc.resposta.remetente, doc.resposta.nome, doc.resposta.trecho);
    }
    for (const rota of doc.rotas || []) {
      partes.push(rota.rota, rota.origem, rota.destino, rota.jira);
      if (rota.campos && typeof rota.campos === "object") {
        partes.push(...Object.values(rota.campos));
      }
    }
    return normalizarTexto(partes.filter(Boolean).join(" "));
  }

  function rotaCasaFiltros(rota, origemFiltro, veiculoFiltro) {
    if (!rota || typeof rota !== "object") return false;
    if (origemFiltro && chaveOrigem(rota.origem) !== origemFiltro) return false;
    if (veiculoFiltro && chaveVeiculo(rota.perfil_veiculo) !== veiculoFiltro) return false;
    return true;
  }

  function filtrarPedidos(docs, filtros) {
    const opts = filtros || {};
    const status = opts.status && opts.status !== "todos" ? opts.status : null;
    const de = normalizarFiltroData(opts.de);
    const ate = normalizarFiltroData(opts.ate);
    const prl = opts.prl ? canonicalPrl(opts.prl) : null;
    const origemFiltro = opts.origem ? chaveOrigem(opts.origem) : "";
    const veiculoFiltro = opts.veiculo ? chaveVeiculo(opts.veiculo) : "";
    const temFiltroRota = Boolean(origemFiltro || veiculoFiltro);
    const termos = normalizarTexto(opts.q)
      .split(/\s+/)
      .filter(Boolean);

    return (docs || []).filter(function (doc) {
      if (status && doc.status !== status) return false;
      if (prl && canonicalPrl(doc.prl) !== prl) return false;
      if (de || ate) {
        const data = localDateKey(doc.recebido_em);
        if (!data) return false;
        if (de && data < de) return false;
        if (ate && data > ate) return false;
      }
      if (termos.length) {
        const haystack = textoPedido(doc);
        if (!termos.every((termo) => haystack.includes(termo))) return false;
      }
      if (temFiltroRota) {
        const rotas = Array.isArray(doc.rotas) ? doc.rotas : [];
        if (!rotas.some((rota) => rotaCasaFiltros(rota, origemFiltro, veiculoFiltro))) {
          return false;
        }
      }
      return true;
    });
  }

  function roundMoney(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  function numeroCampo(value) {
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  function valorRota(rota) {
    if (!rota || typeof rota !== "object") return null;
    return numeroCampo(rota.valor_spot);
  }

  function custoRota(rota) {
    if (!rota || typeof rota !== "object") return null;
    return numeroCampo(rota.custo_motorista);
  }

  function margemRota(rota) {
    if (!rota || typeof rota !== "object") return null;
    return numeroCampo(rota.margem_spot);
  }

  function contarMargensNegativas(docs) {
    let total = 0;
    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        const margem = margemRota(rota);
        if (margem != null && margem < 0) total += 1;
      }
    }
    return total;
  }

  function valorPedido(doc) {
    const rotas = Array.isArray(doc && doc.rotas) ? doc.rotas : [];
    let total = 0;
    let comValor = 0;
    for (const rota of rotas) {
      const valor = valorRota(rota);
      if (valor == null) continue;
      total += valor;
      comValor += 1;
    }
    return { total: roundMoney(total), comValor: comValor, totalRotas: rotas.length };
  }

  function resumirValores(docs) {
    let totalRotas = 0;
    let rotasComValor = 0;
    let valorTotal = 0;
    let valorAceito = 0;
    let valorNaoAceito = 0;
    let valorAguardando = 0;
    let custoTotal = 0;
    let custoAceito = 0;
    let custoNaoAceito = 0;
    let custoAguardando = 0;
    let margemTotal = 0;
    let margemAceita = 0;
    let margemNaoAceita = 0;
    let margemAguardando = 0;
    let receitaComMargem = 0;
    let rotasComMargem = 0;

    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        totalRotas += 1;
        const valor = valorRota(rota);
        if (valor != null) {
          rotasComValor += 1;
          valorTotal += valor;
          if (doc.status === "aceito") valorAceito += valor;
          else if (doc.status === "nao_aceito") valorNaoAceito += valor;
          else if (doc.status === "aguardando_resposta") valorAguardando += valor;
        }

        const custo = custoRota(rota);
        if (custo != null) {
          custoTotal += custo;
          if (doc.status === "aceito") custoAceito += custo;
          else if (doc.status === "nao_aceito") custoNaoAceito += custo;
          else if (doc.status === "aguardando_resposta") custoAguardando += custo;
        }

        const margem = margemRota(rota);
        if (margem != null) {
          rotasComMargem += 1;
          margemTotal += margem;
          if (valor != null) receitaComMargem += valor;
          if (doc.status === "aceito") margemAceita += margem;
          else if (doc.status === "nao_aceito") margemNaoAceita += margem;
          else if (doc.status === "aguardando_resposta") margemAguardando += margem;
        }
      }
    }

    valorTotal = roundMoney(valorTotal);
    custoTotal = roundMoney(custoTotal);
    margemTotal = roundMoney(margemTotal);
    receitaComMargem = roundMoney(receitaComMargem);
    return {
      totalRotas: totalRotas,
      rotasComValor: rotasComValor,
      valorTotal: valorTotal,
      valorAceito: roundMoney(valorAceito),
      valorNaoAceito: roundMoney(valorNaoAceito),
      valorAguardando: roundMoney(valorAguardando),
      cobertura: totalRotas > 0 ? rotasComValor / totalRotas : null,
      mediaPorSpot: rotasComValor > 0 ? roundMoney(valorTotal / rotasComValor) : null,
      custoTotal: custoTotal,
      custoAceito: roundMoney(custoAceito),
      custoNaoAceito: roundMoney(custoNaoAceito),
      custoAguardando: roundMoney(custoAguardando),
      margemTotal: margemTotal,
      margemAceita: roundMoney(margemAceita),
      margemNaoAceita: roundMoney(margemNaoAceita),
      margemAguardando: roundMoney(margemAguardando),
      receitaComMargem: receitaComMargem,
      margemPercentual:
        receitaComMargem > 0 ? roundMoney((margemTotal / receitaComMargem) * 100) : null,
      rotasComMargem: rotasComMargem,
      mediaMargemPorSpot:
        rotasComMargem > 0 ? roundMoney(margemTotal / rotasComMargem) : null,
    };
  }

  function resumir(docs) {
    const lista = docs || [];
    let aceitos = 0;
    let naoAceitos = 0;
    let aguardando = 0;
    let somaMs = 0;
    let qtdTempos = 0;

    for (const doc of lista) {
      if (doc.status === "aceito") aceitos += 1;
      else if (doc.status === "nao_aceito") naoAceitos += 1;
      else if (doc.status === "aguardando_resposta") aguardando += 1;

      if (doc.status === "aceito" && doc.resposta && doc.resposta.recebido_em) {
        const recebido = parseDate(doc.recebido_em);
        const respondido = parseDate(doc.resposta.recebido_em);
        if (recebido && respondido) {
          const diff = respondido.getTime() - recebido.getTime();
          if (Number.isFinite(diff) && diff >= 0) {
            somaMs += diff;
            qtdTempos += 1;
          }
        }
      }
    }

    const encerrados = aceitos + naoAceitos;
    return {
      total: lista.length,
      aceitos: aceitos,
      naoAceitos: naoAceitos,
      aguardando: aguardando,
      taxaAceite: encerrados > 0 ? aceitos / encerrados : null,
      tempoMedioRespostaMs: qtdTempos > 0 ? Math.round(somaMs / qtdTempos) : null,
    };
  }

  function semanaChave(dateKey) {
    const [ano, mes, dia] = dateKey.split("-").map(Number);
    const data = new Date(Date.UTC(ano, mes - 1, dia));
    const offset = (data.getUTCDay() + 6) % 7;
    data.setUTCDate(data.getUTCDate() - offset);
    return data.toISOString().slice(0, 10);
  }

  function rotuloDia(dateKey) {
    const partes = dateKey.split("-");
    return `${partes[2]}/${partes[1]}`;
  }

  function agruparSerie(docs, granularidade) {
    const porSemana = granularidade === "semana";
    const mapa = new Map();

    for (const doc of docs || []) {
      const dia = localDateKey(doc.recebido_em);
      if (!dia) continue;
      const chave = porSemana ? semanaChave(dia) : dia;
      let bucket = mapa.get(chave);
      if (!bucket) {
        bucket = {
          chave: chave,
          rotulo: rotuloDia(chave),
          aceito: 0,
          naoAceito: 0,
          aguardando: 0,
          total: 0,
        };
        mapa.set(chave, bucket);
      }
      if (doc.status === "aceito") bucket.aceito += 1;
      else if (doc.status === "nao_aceito") bucket.naoAceito += 1;
      else if (doc.status === "aguardando_resposta") bucket.aguardando += 1;
      bucket.total = bucket.aceito + bucket.naoAceito + bucket.aguardando;
    }

    return Array.from(mapa.values()).sort((a, b) => a.chave.localeCompare(b.chave));
  }

  function agruparSerieValores(docs, granularidade) {
    const porSemana = granularidade === "semana";
    const mapa = new Map();

    for (const doc of docs || []) {
      const dia = localDateKey(doc.recebido_em);
      if (!dia) continue;
      const chave = porSemana ? semanaChave(dia) : dia;
      let bucket = mapa.get(chave);
      if (!bucket) {
        bucket = {
          chave: chave,
          rotulo: rotuloDia(chave),
          aceito: 0,
          naoAceito: 0,
          aguardando: 0,
          total: 0,
        };
        mapa.set(chave, bucket);
      }
      for (const rota of doc.rotas || []) {
        const valor = valorRota(rota);
        if (valor == null) continue;
        bucket.total += valor;
        if (doc.status === "aceito") bucket.aceito += valor;
        else if (doc.status === "nao_aceito") bucket.naoAceito += valor;
        else if (doc.status === "aguardando_resposta") bucket.aguardando += valor;
      }
    }

    const buckets = Array.from(mapa.values()).sort((a, b) => a.chave.localeCompare(b.chave));
    for (const bucket of buckets) {
      bucket.aceito = roundMoney(bucket.aceito);
      bucket.naoAceito = roundMoney(bucket.naoAceito);
      bucket.aguardando = roundMoney(bucket.aguardando);
      bucket.total = roundMoney(bucket.total);
    }
    return buckets;
  }

  function normalizarMetrica(metrica) {
    return metrica === "receita" || metrica === "custo" || metrica === "margem"
      ? metrica
      : "pedidos";
  }

  function valorMetricaRota(rota, metrica) {
    if (metrica === "receita") return valorRota(rota);
    if (metrica === "custo") return custoRota(rota);
    if (metrica === "margem") {
      const margem = margemRota(rota);
      return margem != null && margem >= 0 ? margem : null;
    }
    return null;
  }

  function agruparSerieMetrica(docs, granularidade, metrica) {
    const modo = normalizarMetrica(metrica);
    const porSemana = granularidade === "semana";
    const mapa = new Map();

    for (const doc of docs || []) {
      const dia = localDateKey(doc.recebido_em);
      if (!dia) continue;
      const chave = porSemana ? semanaChave(dia) : dia;
      let bucket = mapa.get(chave);
      if (!bucket) {
        bucket = {
          chave: chave,
          rotulo: rotuloDia(chave),
          aceito: 0,
          naoAceito: 0,
          aguardando: 0,
          total: 0,
        };
        mapa.set(chave, bucket);
      }

      if (modo === "pedidos") {
        if (doc.status === "aceito") bucket.aceito += 1;
        else if (doc.status === "nao_aceito") bucket.naoAceito += 1;
        else if (doc.status === "aguardando_resposta") bucket.aguardando += 1;
        bucket.total = bucket.aceito + bucket.naoAceito + bucket.aguardando;
        continue;
      }

      for (const rota of doc.rotas || []) {
        const valor = valorMetricaRota(rota, modo);
        if (valor == null) continue;
        bucket.total += valor;
        if (doc.status === "aceito") bucket.aceito += valor;
        else if (doc.status === "nao_aceito") bucket.naoAceito += valor;
        else if (doc.status === "aguardando_resposta") bucket.aguardando += valor;
      }
    }

    const buckets = Array.from(mapa.values()).sort((a, b) => a.chave.localeCompare(b.chave));
    if (modo !== "pedidos") {
      for (const bucket of buckets) {
        bucket.aceito = roundMoney(bucket.aceito);
        bucket.naoAceito = roundMoney(bucket.naoAceito);
        bucket.aguardando = roundMoney(bucket.aguardando);
        bucket.total = roundMoney(bucket.total);
      }
    }
    return buckets;
  }

  function distribuicaoStatus(docs, metrica) {
    const modo = normalizarMetrica(metrica);
    const valores = { aceito: 0, nao_aceito: 0, aguardando_resposta: 0 };

    for (const doc of docs || []) {
      const status = doc.status;
      if (modo === "pedidos") {
        if (Object.prototype.hasOwnProperty.call(valores, status)) valores[status] += 1;
        continue;
      }
      if (!Object.prototype.hasOwnProperty.call(valores, status)) continue;
      for (const rota of doc.rotas || []) {
        const valor = valorMetricaRota(rota, modo);
        if (valor == null) continue;
        valores[status] += valor;
      }
    }

    if (modo !== "pedidos") {
      for (const status of Object.keys(valores)) valores[status] = roundMoney(valores[status]);
    }
    const total = roundMoney(valores.aceito + valores.nao_aceito + valores.aguardando_resposta);
    return { total: total, valores: valores };
  }

  function rankingRotas(docs, limite) {
    const maximo = Number.isInteger(limite) && limite > 0 ? limite : 8;
    const mapa = new Map();

    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        const nome = String(rota.rota || rota.jira || "").trim();
        if (!nome) continue;
        const chave = normalizarTexto(nome);
        let item = mapa.get(chave);
        if (!item) {
          item = {
            rota: nome,
            origem: rota.origem || "",
            destino: rota.destino || "",
            total: 0,
            aceitos: 0,
            naoAceitos: 0,
            aguardando: 0,
            taxaAceite: null,
          };
          mapa.set(chave, item);
        }
        if (!item.origem && rota.origem) item.origem = rota.origem;
        if (!item.destino && rota.destino) item.destino = rota.destino;
        item.total += 1;
        if (doc.status === "aceito") item.aceitos += 1;
        else if (doc.status === "nao_aceito") item.naoAceitos += 1;
        else if (doc.status === "aguardando_resposta") item.aguardando += 1;
      }
    }

    const itens = Array.from(mapa.values());
    for (const item of itens) {
      const encerrados = item.aceitos + item.naoAceitos;
      item.taxaAceite = encerrados > 0 ? item.aceitos / encerrados : null;
    }
    itens.sort(function (a, b) {
      return b.total - a.total || a.rota.localeCompare(b.rota, "pt-BR");
    });
    return itens.slice(0, maximo);
  }

  function rankingRotasValores(docs, limite) {
    const maximo = Number.isInteger(limite) && limite > 0 ? limite : 8;
    const mapa = new Map();

    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        const nome = String(rota.rota || rota.jira || "").trim();
        if (!nome) continue;
        const chave = normalizarTexto(nome);
        let item = mapa.get(chave);
        if (!item) {
          item = {
            rota: nome,
            origem: rota.origem || "",
            destino: rota.destino || "",
            total: 0,
            aceitos: 0,
            naoAceitos: 0,
            aguardando: 0,
            taxaAceite: null,
            valorTotal: 0,
            valorAceito: 0,
            valorNaoAceito: 0,
            valorAguardando: 0,
            rotasComValor: 0,
          };
          mapa.set(chave, item);
        }
        if (!item.origem && rota.origem) item.origem = rota.origem;
        if (!item.destino && rota.destino) item.destino = rota.destino;
        item.total += 1;
        if (doc.status === "aceito") item.aceitos += 1;
        else if (doc.status === "nao_aceito") item.naoAceitos += 1;
        else if (doc.status === "aguardando_resposta") item.aguardando += 1;

        const valor = valorRota(rota);
        if (valor == null) continue;
        item.rotasComValor += 1;
        item.valorTotal += valor;
        if (doc.status === "aceito") item.valorAceito += valor;
        else if (doc.status === "nao_aceito") item.valorNaoAceito += valor;
        else if (doc.status === "aguardando_resposta") item.valorAguardando += valor;
      }
    }

    const itens = Array.from(mapa.values()).filter((item) => item.rotasComValor > 0);
    for (const item of itens) {
      const encerrados = item.aceitos + item.naoAceitos;
      item.taxaAceite = encerrados > 0 ? item.aceitos / encerrados : null;
      item.valorTotal = roundMoney(item.valorTotal);
      item.valorAceito = roundMoney(item.valorAceito);
      item.valorNaoAceito = roundMoney(item.valorNaoAceito);
      item.valorAguardando = roundMoney(item.valorAguardando);
    }
    itens.sort(function (a, b) {
      return (
        b.valorTotal - a.valorTotal ||
        b.total - a.total ||
        a.rota.localeCompare(b.rota, "pt-BR")
      );
    });
    return itens.slice(0, maximo);
  }

  function chaveOrigem(valor) {
    return normalizarTexto(valor).replace(/[^a-z0-9]+/g, "");
  }

  function chaveVeiculo(valor) {
    const chave = chaveOrigem(valor);
    if (chave === "carretaexpressa") return "carretarotaexpressa";
    if (chave === "truckexpressa") return "truckrotaexpressa";
    return chave;
  }

  function rotuloMaisFrequente(valores) {
    const contagem = new Map();
    for (const valor of valores || []) {
      const texto = String(valor == null ? "" : valor).trim();
      if (!texto) continue;
      contagem.set(texto, (contagem.get(texto) || 0) + 1);
    }
    let melhor = "";
    let melhorContagem = 0;
    for (const [texto, quantidade] of contagem) {
      if (
        quantidade > melhorContagem ||
        (quantidade === melhorContagem &&
          (melhor === "" || texto.localeCompare(melhor, "pt-BR") < 0))
      ) {
        melhor = texto;
        melhorContagem = quantidade;
      }
    }
    return melhor;
  }

  function rankingOportunidades(docs, dimensao, limite) {
    const maximo = Number.isInteger(limite) && limite > 0 ? limite : 8;
    const modo = dimensao === "origem" || dimensao === "veiculo" ? dimensao : "origem_veiculo";
    const mapa = new Map();

    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        const r = rota && typeof rota === "object" ? rota : {};
        const origemChave = chaveOrigem(r.origem);
        const veiculoChave = chaveVeiculo(r.perfil_veiculo);
        if (modo !== "veiculo" && !origemChave) continue;
        if (modo !== "origem" && !veiculoChave) continue;

        let chave;
        if (modo === "origem_veiculo") chave = `${origemChave}|${veiculoChave}`;
        else if (modo === "origem") chave = origemChave;
        else chave = veiculoChave;

        let grupo = mapa.get(chave);
        if (!grupo) {
          grupo = {
            chave: chave,
            origemChave: modo === "veiculo" ? "" : origemChave,
            veiculoChave: modo === "origem" ? "" : veiculoChave,
            pedidos: 0,
            aceitos: 0,
            naoAceitos: 0,
            aguardando: 0,
            rotasComValor: 0,
            rotasComMargem: 0,
            receitaTotal: 0,
            receitaRecusada: 0,
            custoTotal: 0,
            custoRecusado: 0,
            margemTotal: 0,
            margemRecusada: 0,
            _origens: [],
            _veiculosTabela: [],
            _perfis: [],
          };
          mapa.set(chave, grupo);
        }

        if (modo !== "veiculo") grupo._origens.push(r.origem);
        if (modo !== "origem") {
          grupo._veiculosTabela.push(r.veiculo_tabela);
          grupo._perfis.push(r.perfil_veiculo);
        }

        grupo.pedidos += 1;
        if (doc.status === "aceito") grupo.aceitos += 1;
        else if (doc.status === "nao_aceito") grupo.naoAceitos += 1;
        else if (doc.status === "aguardando_resposta") grupo.aguardando += 1;

        const valor = valorRota(r);
        if (valor != null) {
          grupo.rotasComValor += 1;
          grupo.receitaTotal += valor;
          if (doc.status === "nao_aceito") grupo.receitaRecusada += valor;
        }
        const custo = custoRota(r);
        if (custo != null) {
          grupo.custoTotal += custo;
          if (doc.status === "nao_aceito") grupo.custoRecusado += custo;
        }
        const margem = margemRota(r);
        if (margem != null) {
          grupo.rotasComMargem += 1;
          grupo.margemTotal += margem;
          if (doc.status === "nao_aceito") grupo.margemRecusada += margem;
        }
      }
    }

    const itens = [];
    for (const grupo of mapa.values()) {
      if (grupo.rotasComMargem === 0) continue;
      const origemRotulo = modo === "veiculo" ? "" : rotuloMaisFrequente(grupo._origens);
      let veiculoRotulo = "";
      if (modo !== "origem") {
        veiculoRotulo =
          rotuloMaisFrequente(grupo._veiculosTabela) || rotuloMaisFrequente(grupo._perfis);
      }
      const encerrados = grupo.aceitos + grupo.naoAceitos;
      const receitaTotalBruta = grupo.receitaTotal;
      const margemTotalBruta = grupo.margemTotal;
      itens.push({
        chave: grupo.chave,
        rotulo: modo === "veiculo" ? veiculoRotulo : origemRotulo,
        subrotulo: modo === "origem_veiculo" ? veiculoRotulo : "",
        origemChave: modo === "veiculo" ? "" : grupo.origemChave,
        origemRotulo: modo === "veiculo" ? "" : origemRotulo,
        veiculoChave: modo === "origem" ? "" : grupo.veiculoChave,
        veiculoRotulo: modo === "origem" ? "" : veiculoRotulo,
        pedidos: grupo.pedidos,
        aceitos: grupo.aceitos,
        naoAceitos: grupo.naoAceitos,
        aguardando: grupo.aguardando,
        taxaAceite: encerrados > 0 ? grupo.aceitos / encerrados : null,
        rotasComValor: grupo.rotasComValor,
        rotasComMargem: grupo.rotasComMargem,
        receitaTotal: roundMoney(grupo.receitaTotal),
        receitaRecusada: roundMoney(grupo.receitaRecusada),
        custoTotal: roundMoney(grupo.custoTotal),
        custoRecusado: roundMoney(grupo.custoRecusado),
        margemTotal: roundMoney(grupo.margemTotal),
        margemRecusada: roundMoney(grupo.margemRecusada),
        ticketMedio:
          grupo.rotasComValor > 0
            ? roundMoney(receitaTotalBruta / grupo.rotasComValor)
            : null,
        margemMedia:
          grupo.rotasComMargem > 0
            ? roundMoney(margemTotalBruta / grupo.rotasComMargem)
            : null,
      });
    }

    itens.sort(function (a, b) {
      return (
        b.margemRecusada - a.margemRecusada ||
        b.margemTotal - a.margemTotal ||
        a.rotulo.localeCompare(b.rotulo, "pt-BR") ||
        a.subrotulo.localeCompare(b.subrotulo, "pt-BR")
      );
    });
    return itens.slice(0, maximo);
  }

  function opcoesFiltro(docs) {
    const origens = new Map();
    const veiculos = new Map();

    for (const doc of docs || []) {
      for (const rota of doc.rotas || []) {
        const r = rota && typeof rota === "object" ? rota : {};
        const origemChave = chaveOrigem(r.origem);
        if (origemChave) {
          let grupo = origens.get(origemChave);
          if (!grupo) {
            grupo = [];
            origens.set(origemChave, grupo);
          }
          grupo.push(r.origem);
        }
        const veiculoChave = chaveVeiculo(r.perfil_veiculo);
        if (veiculoChave) {
          let grupo = veiculos.get(veiculoChave);
          if (!grupo) {
            grupo = { tabela: [], perfil: [] };
            veiculos.set(veiculoChave, grupo);
          }
          grupo.tabela.push(r.veiculo_tabela);
          grupo.perfil.push(r.perfil_veiculo);
        }
      }
    }

    function ordenar(a, b) {
      return a.rotulo.localeCompare(b.rotulo, "pt-BR") || a.chave.localeCompare(b.chave);
    }

    const listaOrigens = Array.from(origens, ([chave, valores]) => ({
      chave: chave,
      rotulo: rotuloMaisFrequente(valores),
    })).sort(ordenar);

    const listaVeiculos = Array.from(veiculos, ([chave, grupo]) => ({
      chave: chave,
      rotulo:
        rotuloMaisFrequente(grupo.tabela) || rotuloMaisFrequente(grupo.perfil),
    })).sort(ordenar);

    return { veiculos: listaVeiculos, origens: listaOrigens };
  }

  function matrizRitmo(docs) {
    const matriz = Array.from({ length: 7 }, () => Array(6).fill(0));
    for (const doc of docs || []) {
      const parsed = parseDate(doc.recebido_em);
      if (!parsed) continue;
      const parts = timePartsFormatter.formatToParts(parsed);
      const weekdayPart = parts.find((p) => p.type === "weekday");
      const hourPart = parts.find((p) => p.type === "hour");
      if (!weekdayPart || !hourPart) continue;
      const dia = WEEKDAY_INDEX[weekdayPart.value];
      const hora = Number(hourPart.value) % 24;
      if (dia === undefined || !Number.isFinite(hora)) continue;
      matriz[dia][Math.floor(hora / 4)] += 1;
    }
    return matriz;
  }

  function csvCell(value) {
    const text = value == null ? "" : String(value);
    if (/[",\r\n]/.test(text)) {
      return `"${text.replace(/"/g, '""')}"`;
    }
    return text;
  }

  function paraCsv(docs) {
    const cabecalho = [
      "PRL",
      "Status",
      "Recebido em (SP)",
      "Prazo de resposta (SP)",
      "Rota",
      "Origem",
      "Destino",
      "Data da coleta",
      "Horário da coleta",
      "Quantidade de viagens",
      "Perfil do veículo",
      "Material",
      "Respondido por",
      "Respondido em (SP)",
      "Trecho da resposta",
      "Valor do spot (R$)",
      "Fonte do valor",
      "Custo motorista (R$)",
      "Margem do spot (R$)",
      "Margem (%)",
      "Posição ranking",
      "Status distância",
      "Faixa KM (km)",
    ];
    const linhas = [cabecalho.map(csvCell).join(",")];

    for (const doc of docs || []) {
      const rotas = Array.isArray(doc.rotas) && doc.rotas.length ? doc.rotas : [null];
      const resposta = doc.resposta || {};
      for (const rota of rotas) {
        const r = rota || {};
        const valorSpot = valorRota(r);
        const fonteSpot =
          valorSpot == null
            ? ""
            : r.valor_spot_fonte === "email"
              ? "E-mail"
              : r.valor_spot_fonte === "tabela"
                ? "Faixa de KM"
                : "";
        const custo = custoRota(r);
        const margem = margemRota(r);
        const percentual = numeroCampo(r.margem_spot_percentual);
        const faixaInicio = numeroCampo(r.faixa_km_inicio);
        const faixaFim = numeroCampo(r.faixa_km_fim);
        const faixaKm =
          faixaInicio != null && faixaFim != null ? `${faixaInicio}-${faixaFim}` : "";
        const ranking =
          r.posicao_ranking == null ? "" : String(r.posicao_ranking).trim();
        const statusDistancia =
          r.status_distancia == null ? "" : String(r.status_distancia).trim();
        linhas.push(
          [
            doc.prl,
            STATUS_LABELS[doc.status] || doc.status || "",
            formatDateTimeSP(doc.recebido_em),
            formatDateTimeSP(doc.prazo_resposta_em),
            r.rota,
            r.origem,
            r.destino,
            r.data_coleta,
            r.horario_coleta,
            r.quantidade_viagens,
            r.perfil_veiculo,
            r.material,
            resposta.remetente,
            resposta.recebido_em ? formatDateTimeSP(resposta.recebido_em) : "",
            resposta.trecho,
            valorSpot == null ? "" : valorSpot.toFixed(2),
            fonteSpot,
            custo == null ? "" : custo.toFixed(2),
            margem == null ? "" : margem.toFixed(2),
            percentual == null ? "" : percentual.toFixed(2),
            ranking,
            statusDistancia,
            faixaKm,
          ]
            .map(csvCell)
            .join(",")
        );
      }
    }
    return linhas.join("\r\n");
  }

  function compararPeriodoAnterior(docs, dias, agora) {
    const referencia = parseDate(agora || new Date());
    const quantidadeDias = Number(dias);
    const vazio = {
      totalAtual: 0,
      totalAnterior: 0,
      variacaoTotal: null,
      taxaAtual: null,
      taxaAnterior: null,
      variacaoTaxaPp: null,
      variacaoTaxaPercentual: null,
    };
    if (!referencia || !Number.isFinite(quantidadeDias) || quantidadeDias <= 0) {
      return vazio;
    }

    const fimAtual = referencia.getTime();
    const inicioAtual = fimAtual - quantidadeDias * DAY_MS;
    const inicioAnterior = inicioAtual - quantidadeDias * DAY_MS;

    const atuais = [];
    const anteriores = [];
    for (const doc of docs || []) {
      const data = parseDate(doc.recebido_em);
      if (!data) continue;
      const timestamp = data.getTime();
      if (timestamp >= inicioAtual && timestamp <= fimAtual) atuais.push(doc);
      else if (timestamp >= inicioAnterior && timestamp < inicioAtual) anteriores.push(doc);
    }

    const rAtual = resumir(atuais);
    const rAnterior = resumir(anteriores);
    const variacaoTotal =
      rAnterior.total > 0 ? ((rAtual.total - rAnterior.total) / rAnterior.total) * 100 : null;
    const variacaoTaxaPp =
      rAtual.taxaAceite != null && rAnterior.taxaAceite != null
        ? (rAtual.taxaAceite - rAnterior.taxaAceite) * 100
        : null;
    const variacaoTaxaPercentual =
      rAtual.taxaAceite != null && rAnterior.taxaAceite != null && rAnterior.taxaAceite > 0
        ? ((rAtual.taxaAceite - rAnterior.taxaAceite) / rAnterior.taxaAceite) * 100
        : null;

    return {
      totalAtual: rAtual.total,
      totalAnterior: rAnterior.total,
      variacaoTotal: variacaoTotal,
      taxaAtual: rAtual.taxaAceite,
      taxaAnterior: rAnterior.taxaAceite,
      variacaoTaxaPp: variacaoTaxaPp,
      variacaoTaxaPercentual: variacaoTaxaPercentual,
    };
  }

  return {
    STATUS_LABELS: STATUS_LABELS,
    parseDate: parseDate,
    localDateKey: localDateKey,
    formatDateTimeSP: formatDateTimeSP,
    normalizarTexto: normalizarTexto,
    canonicalPrl: canonicalPrl,
    valorRota: valorRota,
    custoRota: custoRota,
    margemRota: margemRota,
    contarMargensNegativas: contarMargensNegativas,
    valorPedido: valorPedido,
    resumirValores: resumirValores,
    filtrarPedidos: filtrarPedidos,
    resumir: resumir,
    agruparSerie: agruparSerie,
    agruparSerieValores: agruparSerieValores,
    agruparSerieMetrica: agruparSerieMetrica,
    distribuicaoStatus: distribuicaoStatus,
    rankingRotas: rankingRotas,
    rankingRotasValores: rankingRotasValores,
    chaveOrigem: chaveOrigem,
    chaveVeiculo: chaveVeiculo,
    rankingOportunidades: rankingOportunidades,
    opcoesFiltro: opcoesFiltro,
    matrizRitmo: matrizRitmo,
    paraCsv: paraCsv,
    compararPeriodoAnterior: compararPeriodoAnterior,
  };
});
