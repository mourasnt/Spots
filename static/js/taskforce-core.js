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

  function filtrarPedidos(docs, filtros) {
    const opts = filtros || {};
    const status = opts.status && opts.status !== "todos" ? opts.status : null;
    const de = normalizarFiltroData(opts.de);
    const ate = normalizarFiltroData(opts.ate);
    const prl = opts.prl ? canonicalPrl(opts.prl) : null;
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
      return true;
    });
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
    ];
    const linhas = [cabecalho.map(csvCell).join(",")];

    for (const doc of docs || []) {
      const rotas = Array.isArray(doc.rotas) && doc.rotas.length ? doc.rotas : [null];
      const resposta = doc.resposta || {};
      for (const rota of rotas) {
        const r = rota || {};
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
    filtrarPedidos: filtrarPedidos,
    resumir: resumir,
    agruparSerie: agruparSerie,
    rankingRotas: rankingRotas,
    matrizRitmo: matrizRitmo,
    paraCsv: paraCsv,
    compararPeriodoAnterior: compararPeriodoAnterior,
  };
});
