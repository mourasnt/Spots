(function () {
  "use strict";

  const core = window.TFCore;
  const ui = window.TFUI;
  const PAGE_SIZE = 12;

  const STATUS_LIST = [
    { key: "aceito", label: "Aceito", color: "#0E7A57" },
    { key: "nao_aceito", label: "Não aceito", color: "#B23A3F" },
    { key: "aguardando_resposta", label: "Aguardando resposta", color: "#B7791F" },
  ];
  const STATUS_ORDER = { aceito: 0, aguardando_resposta: 1, nao_aceito: 2 };

  const state = {
    all: [],
    status: "todos",
    periodo: "90",
    de: "",
    ate: "",
    veiculo: "",
    origem: "",
    q: "",
    selectedPrl: "",
    sort: "recebido_em",
    dir: "desc",
    page: 1,
    modo: { evolucao: "pedidos", status: "pedidos", oportunidades: "origem_veiculo" },
  };

  let loading = false;
  let searchTimer = null;
  let lastFilteredCount = 0;

  const spDateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const spHourFormatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const percentFormatter = new Intl.NumberFormat("pt-BR", {
    style: "percent",
    maximumFractionDigits: 1,
  });
  const numberFormatter = new Intl.NumberFormat("pt-BR");
  const currencyFormatter = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const currencyCompactFormatter = new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    notation: "compact",
    maximumFractionDigits: 1,
  });

  function byId(id) {
    return document.getElementById(id);
  }

  function formatCurrency(value) {
    const numero = Number(value);
    if (value == null || !Number.isFinite(numero)) return "—";
    return currencyFormatter.format(numero);
  }

  function formatCurrencyCompact(value) {
    const numero = Number(value);
    if (value == null || !Number.isFinite(numero)) return "—";
    return currencyCompactFormatter.format(numero);
  }

  function todaySP() {
    return spDateFormatter.format(new Date());
  }

  function addDays(dateKey, delta) {
    const [ano, mes, dia] = dateKey.split("-").map(Number);
    const data = new Date(Date.UTC(ano, mes - 1, dia + delta));
    return data.toISOString().slice(0, 10);
  }

  function diffDaysInclusive(de, ate) {
    const inicio = Date.parse(`${de}T00:00:00Z`);
    const fim = Date.parse(`${ate}T00:00:00Z`);
    if (!Number.isFinite(inicio) || !Number.isFinite(fim)) return null;
    return Math.floor((fim - inicio) / 86400000) + 1;
  }

  function setPresetDates(periodo) {
    if (periodo === "tudo") {
      state.de = "";
      state.ate = "";
      return;
    }
    state.ate = todaySP();
    state.de = addDays(state.ate, -(Number(periodo) - 1));
  }

  function parseUrlState() {
    const params = new URLSearchParams(window.location.search);
    const periodoParam = params.get("periodo");
    state.status = ["aceito", "nao_aceito", "aguardando_resposta"].includes(params.get("status"))
      ? params.get("status")
      : "todos";
    state.q = (params.get("q") || "").trim();
    state.veiculo = core.chaveVeiculo(params.get("veiculo"));
    state.origem = core.chaveOrigem(params.get("origem"));
    state.selectedPrl = params.get("prl") || "";
    state.sort = ["recebido_em", "prl", "status", "valor", "custo", "margem"].includes(
      params.get("sort")
    )
      ? params.get("sort")
      : "recebido_em";
    state.dir = params.get("dir") === "asc" ? "asc" : "desc";
    state.page = Math.max(1, parseInt(params.get("page") || "1", 10) || 1);

    if (["7", "30", "90", "tudo"].includes(periodoParam)) {
      state.periodo = periodoParam;
      setPresetDates(periodoParam);
    } else if (periodoParam === "custom" || params.get("de") || params.get("ate")) {
      state.periodo = "custom";
      state.de = params.get("de") || "";
      state.ate = params.get("ate") || "";
    } else {
      state.periodo = "90";
      setPresetDates("90");
    }
  }

  function syncFilterControls() {
    const deInput = byId("tf-de");
    const ateInput = byId("tf-ate");
    const searchInput = byId("tf-search");
    const veiculoSelect = byId("tf-veiculo");
    const origemSelect = byId("tf-origem");
    if (deInput) deInput.value = state.de;
    if (ateInput) ateInput.value = state.ate;
    if (searchInput) searchInput.value = state.q;
    if (veiculoSelect) veiculoSelect.value = state.veiculo || "";
    if (origemSelect) origemSelect.value = state.origem || "";
    document.querySelectorAll("[data-periodo]").forEach(function (button) {
      const active = button.dataset.periodo === state.periodo;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
    document.querySelectorAll("[data-status]").forEach(function (button) {
      const active = button.dataset.status === state.status;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", String(active));
    });
  }

  function popularFiltros() {
    const opcoes = core.opcoesFiltro(state.all);
    const configs = [
      { id: "tf-veiculo", itens: opcoes.veiculos, chaveEstado: "veiculo" },
      { id: "tf-origem", itens: opcoes.origens, chaveEstado: "origem" },
    ];
    configs.forEach(function (config) {
      const select = byId(config.id);
      if (!select) return;
      select.innerHTML =
        '<option value="">Todos</option>' +
        config.itens
          .map(
            (item) =>
              `<option value="${ui.escapeHtml(item.chave)}">${ui.escapeHtml(item.rotulo)}</option>`
          )
          .join("");
      const atual = state[config.chaveEstado] || "";
      const existe = config.itens.some((item) => item.chave === atual);
      if (atual && !existe) state[config.chaveEstado] = "";
      select.value = state[config.chaveEstado] || "";
    });
    syncFilterControls();
  }

  function syncSortIndicators() {
    document.querySelectorAll("[data-sort-th]").forEach(function (th) {
      const key = th.dataset.sortTh;
      if (key === state.sort) {
        th.setAttribute("aria-sort", state.dir === "asc" ? "ascending" : "descending");
      } else {
        th.setAttribute("aria-sort", "none");
      }
    });
  }

  function syncValueToggles() {
    document.querySelectorAll("[data-value-toggle]").forEach(function (button) {
      const painel = button.dataset.valueToggle;
      const ativo = (state.modo[painel] || "pedidos") === button.dataset.mode;
      button.classList.toggle("is-active", ativo);
      button.setAttribute("aria-pressed", String(ativo));
    });
  }

  function updateUrl() {
    const params = new URLSearchParams();
    params.set("periodo", state.periodo);
    if (state.periodo === "custom") {
      if (state.de) params.set("de", state.de);
      if (state.ate) params.set("ate", state.ate);
    }
    if (state.status !== "todos") params.set("status", state.status);
    if (state.veiculo) params.set("veiculo", state.veiculo);
    if (state.origem) params.set("origem", state.origem);
    if (state.q) params.set("q", state.q);
    if (state.selectedPrl) params.set("prl", state.selectedPrl);
    if (state.sort !== "recebido_em") params.set("sort", state.sort);
    if (state.dir !== "desc") params.set("dir", state.dir);
    if (state.page > 1) params.set("page", String(state.page));
    const query = params.toString();
    const novaUrl = `${window.location.pathname}${query ? `?${query}` : ""}`;
    window.history.replaceState(null, "", novaUrl);
  }

  function formatPercent(fraction) {
    if (fraction == null || !Number.isFinite(fraction)) return "—";
    return percentFormatter.format(fraction);
  }

  function formatDuration(ms) {
    if (ms == null || !Number.isFinite(ms)) return "—";
    const minutos = ms / 60000;
    if (minutos < 1) return "< 1 min";
    if (minutos < 60) return `${Math.round(minutos)} min`;
    const horas = Math.floor(minutos / 60);
    const resto = Math.round(minutos % 60);
    return resto > 0 ? `${horas}h ${resto}min` : `${horas}h`;
  }

  function horaSP(value) {
    const parsed = core.parseDate(value);
    return parsed ? spHourFormatter.format(parsed) : "—";
  }

  function textoVariacao(valor, tipo) {
    if (valor == null || !Number.isFinite(valor)) return "";
    const sinal = valor > 0 ? "↑" : valor < 0 ? "↓" : "→";
    const abs = Math.abs(valor);
    if (tipo === "pp") {
      return `${sinal} ${abs.toFixed(1).replace(".", ",")} p.p. vs. período anterior`;
    }
    return `${sinal} ${Math.round(abs)}% vs. período anterior`;
  }

  function periodoEmDias() {
    if (["7", "30", "90"].includes(state.periodo)) return Number(state.periodo);
    if (state.periodo === "custom" && state.de && state.ate) {
      const dias = diffDaysInclusive(state.de, state.ate);
      return dias && dias > 0 ? dias : null;
    }
    return null;
  }

  function referenciaComparacao() {
    if (["7", "30", "90"].includes(state.periodo)) return new Date();
    if (state.periodo === "custom" && state.ate) {
      const ref = new Date(`${state.ate}T23:59:59-03:00`);
      return Number.isNaN(ref.getTime()) ? null : ref;
    }
    return null;
  }

  function definirDelta(id, texto, classe) {
    const el = byId(id);
    if (!el) return;
    el.textContent = texto || "";
    el.classList.remove("is-up", "is-down");
    if (classe) el.classList.add(classe);
  }

  function renderValoresKpis(valores) {
    const semValor = valores.rotasComValor === 0;
    const semMargem = valores.rotasComMargem === 0;
    byId("kpi-receita-total").textContent = semValor ? "—" : formatCurrency(valores.valorTotal);
    byId("kpi-receita-aceita").textContent = semValor ? "—" : formatCurrency(valores.valorAceito);
    byId("kpi-receita-recusada").textContent = semValor ? "—" : formatCurrency(valores.valorNaoAceito);
    byId("kpi-custo-total").textContent = semMargem ? "—" : formatCurrency(valores.custoTotal);
    byId("kpi-margem").textContent = semMargem ? "—" : formatCurrency(valores.margemTotal);
    byId("kpi-ticket-medio").textContent = semValor ? "—" : formatCurrency(valores.mediaPorSpot);

    const hintTotal = byId("kpi-receita-total-hint");
    if (hintTotal) {
      if (!valores.totalRotas) {
        hintTotal.textContent = "sem rotas no recorte";
      } else if (semValor) {
        hintTotal.textContent = `0 de ${numberFormatter.format(valores.totalRotas)} spots com valor — veículo ou KM sem correspondência na tabela de frete`;
      } else {
        const emAberto =
          valores.valorAguardando > 0
            ? ` · ${formatCurrency(valores.valorAguardando)} em aberto`
            : "";
        hintTotal.textContent = `${numberFormatter.format(valores.rotasComValor)} de ${numberFormatter.format(valores.totalRotas)} spots com valor (${formatPercent(valores.cobertura)})${emAberto}`;
      }
    }

    const hintCusto = byId("kpi-custo-total-hint");
    if (hintCusto) {
      if (!valores.totalRotas) {
        hintCusto.textContent = "sem rotas no recorte";
      } else if (semMargem) {
        hintCusto.textContent = "sem custo na tabela para as rotas do recorte";
      } else {
        hintCusto.textContent = `${numberFormatter.format(valores.rotasComMargem)} de ${numberFormatter.format(valores.totalRotas)} spots com custo`;
      }
    }

    const hintMargem = byId("kpi-margem-hint");
    if (hintMargem) {
      if (!valores.totalRotas) {
        hintMargem.textContent = "sem rotas no recorte";
      } else if (semMargem) {
        hintMargem.textContent = "sem margem na tabela para as rotas do recorte";
      } else {
        hintMargem.textContent = `${formatPercent(valores.margemPercentual != null ? valores.margemPercentual / 100 : null)} sobre a receita das rotas com margem`;
      }
    }

    const hintTicket = byId("kpi-ticket-medio-hint");
    if (hintTicket) {
      hintTicket.textContent = semValor ? "sem spots com valor" : "por spot com valor";
    }
  }

  function renderKpis(filtered) {
    const resumo = core.resumir(filtered);
    byId("kpi-total").textContent = ui.formatNumber(resumo.total);
    byId("kpi-taxa").textContent = formatPercent(resumo.taxaAceite);
    byId("kpi-aceitos").textContent = ui.formatNumber(resumo.aceitos);
    byId("kpi-nao-aceitos").textContent = ui.formatNumber(resumo.naoAceitos);
    byId("kpi-aguardando").textContent = ui.formatNumber(resumo.aguardando);
    byId("kpi-tempo").textContent = formatDuration(resumo.tempoMedioRespostaMs);
    renderValoresKpis(core.resumirValores(filtered));

    const dias = periodoEmDias();
    const ref = referenciaComparacao();
    if (!dias || !ref) {
      definirDelta("kpi-total-delta", "período selecionado");
      definirDelta("kpi-taxa-delta", "dos pedidos encerrados");
      return;
    }

    const docsComp = core.filtrarPedidos(state.all, {
      status: state.status,
      veiculo: state.veiculo,
      origem: state.origem,
      q: state.q,
    });
    const comp = core.compararPeriodoAnterior(docsComp, dias, ref);

    if (comp.variacaoTotal == null) {
      definirDelta("kpi-total-delta", "sem base anterior");
    } else {
      const classe = comp.variacaoTotal > 0 ? "is-up" : comp.variacaoTotal < 0 ? "is-down" : "";
      definirDelta("kpi-total-delta", textoVariacao(comp.variacaoTotal, "total"), classe);
    }

    if (comp.variacaoTaxaPp == null) {
      definirDelta("kpi-taxa-delta", "dos pedidos encerrados");
    } else {
      const classe = comp.variacaoTaxaPp > 0 ? "is-up" : comp.variacaoTaxaPp < 0 ? "is-down" : "";
      definirDelta("kpi-taxa-delta", textoVariacao(comp.variacaoTaxaPp, "pp"), classe);
    }
  }

  function escalaY(maxVal) {
    if (maxVal <= 0) return { top: 1, ticks: [0, 1] };
    if (maxVal <= 4) return { top: maxVal, ticks: Array.from({ length: maxVal + 1 }, (_, i) => i) };
    const raw = maxVal / 4;
    const exp = Math.pow(10, Math.floor(Math.log10(raw)));
    const frac = raw / exp;
    const nice = frac <= 1 ? 1 : frac <= 2 ? 2 : frac <= 5 ? 5 : 10;
    const passo = nice * exp;
    const top = Math.ceil(maxVal / passo) * passo;
    const ticks = [];
    for (let valor = 0; valor <= top + 1e-9; valor += passo) {
      ticks.push(Math.round(valor * 100) / 100);
    }
    return { top, ticks };
  }

  function bindTooltips(root) {
    const tip = byId("chart-tooltip");
    if (!tip || !root) return;

    function posicionar(el, event) {
      const rect = el.getBoundingClientRect();
      const useMouse = event && typeof event.clientX === "number" && (event.clientX !== 0 || event.clientY !== 0);
      const x = useMouse ? event.clientX : rect.left + rect.width / 2;
      const y = useMouse ? event.clientY : rect.top;
      tip.hidden = false;
      tip.setAttribute("aria-hidden", "false");
      const tipRect = tip.getBoundingClientRect();
      let left = x + 12;
      let top = y - tipRect.height - 10;
      if (left + tipRect.width > window.innerWidth - 8) left = window.innerWidth - tipRect.width - 8;
      if (left < 8) left = 8;
      if (top < 8) top = y + 18;
      tip.style.left = `${left}px`;
      tip.style.top = `${top}px`;
    }

    function esconder() {
      tip.hidden = true;
      tip.setAttribute("aria-hidden", "true");
    }

    root.querySelectorAll("[data-tooltip]").forEach(function (el) {
      const texto = el.getAttribute("data-tooltip");
      if (!texto) return;
      function mostrar(event) {
        tip.textContent = texto;
        posicionar(el, event);
      }
      el.addEventListener("mouseenter", mostrar);
      el.addEventListener("mousemove", mostrar);
      el.addEventListener("mouseleave", esconder);
      el.addEventListener("focus", mostrar);
      el.addEventListener("blur", esconder);
    });
  }

  function esconderTooltip() {
    const tip = byId("chart-tooltip");
    if (tip) {
      tip.hidden = true;
      tip.setAttribute("aria-hidden", "true");
    }
  }

  function emptyChart(message) {
    return `<div class="chart-empty"><span>${ui.escapeHtml(message)}</span></div>`;
  }

  function textoMargensNegativas(negativas, incluidaNoRanking) {
    if (negativas <= 0) return "";
    if (incluidaNoRanking) {
      return negativas === 1
        ? "1 rota com margem negativa no período (incluída no ranking, sem barra)."
        : `${numberFormatter.format(negativas)} rotas com margem negativa no período (incluídas no ranking, sem barra).`;
    }
    return negativas === 1
      ? "1 rota com margem negativa fora do gráfico."
      : `${numberFormatter.format(negativas)} rotas com margem negativa fora do gráfico.`;
  }

  function renderEvolution(filtered) {
    const modo = ["pedidos", "receita", "custo", "margem"].includes(state.modo.evolucao)
      ? state.modo.evolucao
      : "pedidos";
    const financeiro = modo !== "pedidos";
    const subtitulo = byId("evolution-subtitle");
    const legenda = byId("evolution-legend");
    const container = byId("chart-evolution");
    const tableWrap = byId("evolution-table");
    const warning = byId("evolution-warning");

    let intervalo = periodoEmDias();
    if (!intervalo && filtered.length) {
      const datas = filtered
        .map((doc) => core.localDateKey(doc.recebido_em))
        .filter(Boolean)
        .sort();
      if (datas.length) intervalo = diffDaysInclusive(datas[0], datas[datas.length - 1]);
    }
    const granularidade = intervalo && intervalo > 31 ? "semana" : "dia";
    const unidade = granularidade === "semana" ? "semana" : "dia";

    if (subtitulo) {
      const subtitulos = {
        pedidos: `Pedidos por ${unidade}`,
        receita: `Receita dos spots por ${unidade}`,
        custo: `Custo motorista por ${unidade}`,
        margem: `Margem dos spots por ${unidade}`,
      };
      subtitulo.textContent = subtitulos[modo];
    }

    const negativas = modo === "margem" ? core.contarMargensNegativas(filtered) : 0;
    if (warning) {
      const texto = textoMargensNegativas(negativas, false);
      warning.textContent = texto;
      warning.hidden = !texto;
    }

    const serie = core.agruparSerieMetrica(filtered, granularidade, modo);
    if (legenda) {
      legenda.innerHTML = STATUS_LIST.map(
        (item) =>
          `<span class="legend-item"><i style="background:${item.color}"></i>${ui.escapeHtml(item.label)}</span>`
      ).join("");
    }
    if (!serie.length) {
      container.innerHTML = emptyChart("Nenhum pedido no período selecionado.");
      if (tableWrap) tableWrap.innerHTML = "";
      return;
    }
    if (financeiro && !serie.some((ponto) => ponto.total > 0)) {
      container.innerHTML = emptyChart(
        modo === "margem" ? "Sem margem no período." : "Sem valores mapeados no período."
      );
      if (tableWrap) tableWrap.innerHTML = "";
      return;
    }

    const W = 780;
    const H = 270;
    const margem = { top: 22, right: 14, bottom: 38, left: financeiro ? 64 : 40 };
    const plotW = W - margem.left - margem.right;
    const plotH = H - margem.top - margem.bottom;
    const maxValor = Math.max(...serie.map((p) => p.total), financeiro ? 0.01 : 1);
    const escala = escalaY(maxValor);
    const slot = plotW / serie.length;
    const barW = Math.max(4, Math.min(30, slot * 0.58));
    const yBase = margem.top + plotH;
    const descricao = `Evolução de ${subtitulo ? subtitulo.textContent.toLowerCase() : "pedidos"}`;

    const partes = [
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${ui.escapeHtml(descricao)}">`,
    ];

    escala.ticks.forEach(function (tick) {
      const y = margem.top + plotH - (tick / escala.top) * plotH;
      partes.push(
        `<line x1="${margem.left}" y1="${y.toFixed(1)}" x2="${W - margem.right}" y2="${y.toFixed(1)}" stroke="#E3EAF4" stroke-width="1"/>`
      );
      partes.push(
        `<text x="${margem.left - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-family="IBM Plex Mono, monospace" font-size="10" fill="#7A879E">${ui.escapeHtml(financeiro ? formatCurrencyCompact(tick) : tick)}</text>`
      );
    });

    const passoRotulo = serie.length <= 12 ? 1 : Math.ceil(serie.length / 8);

    serie.forEach(function (ponto, indice) {
      const x = margem.left + slot * indice + (slot - barW) / 2;
      const tooltip = financeiro
        ? `${ponto.rotulo} · Total ${formatCurrency(ponto.total)} · Aceitos ${formatCurrency(ponto.aceito)} · Não aceitos ${formatCurrency(ponto.naoAceito)} · Aguardando ${formatCurrency(ponto.aguardando)}`
        : `${ponto.rotulo} · Total ${ponto.total} · Aceitos ${ponto.aceito} · Não aceitos ${ponto.naoAceito} · Aguardando ${ponto.aguardando}`;
      let cursorY = yBase;

      STATUS_LIST.forEach(function (status) {
        const count =
          status.key === "aceito"
            ? ponto.aceito
            : status.key === "nao_aceito"
              ? ponto.naoAceito
              : ponto.aguardando;
        if (!count) return;
        const alturaTotal = (count / escala.top) * plotH;
        cursorY -= alturaTotal;
        const altura = Math.max(alturaTotal - 1, 1.5);
        partes.push(
          `<rect x="${x.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${barW.toFixed(1)}" height="${altura.toFixed(1)}" rx="2" fill="${status.color}" tabindex="0" data-tooltip="${ui.escapeHtml(tooltip)}" aria-label="${ui.escapeHtml(tooltip)}"/>`
        );
      });

      if (serie.length <= 14) {
        const alturaTotalBarra = (ponto.total / escala.top) * plotH;
        const rotuloTotal = financeiro ? formatCurrencyCompact(ponto.total) : ponto.total;
        partes.push(
          `<text x="${(x + barW / 2).toFixed(1)}" y="${(yBase - alturaTotalBarra - 6).toFixed(1)}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="${financeiro ? 9 : 10}" font-weight="600" fill="#2F3C5A">${ui.escapeHtml(rotuloTotal)}</text>`
        );
      }

      if (indice % passoRotulo === 0 || indice === serie.length - 1) {
        partes.push(
          `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 12}" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="10" fill="#7A879E">${ui.escapeHtml(ponto.rotulo)}</text>`
        );
      }
    });

    partes.push(
      `<line x1="${margem.left}" y1="${yBase}" x2="${W - margem.right}" y2="${yBase}" stroke="#C7D4E7" stroke-width="1"/>`
    );
    partes.push("</svg>");
    container.innerHTML = partes.join("");

    if (tableWrap) {
      const formatar = financeiro ? formatCurrency : (valor) => valor;
      const linhas = serie
        .map(
          (p) =>
            `<tr><td>${ui.escapeHtml(p.rotulo)}</td><td>${ui.escapeHtml(formatar(p.aceito))}</td><td>${ui.escapeHtml(formatar(p.naoAceito))}</td><td>${ui.escapeHtml(formatar(p.aguardando))}</td><td>${ui.escapeHtml(formatar(p.total))}</td></tr>`
        )
        .join("");
      tableWrap.innerHTML = `<div class="table-wrap"><table class="mini-table"><thead><tr><th scope="col">Período</th><th scope="col">Aceitos</th><th scope="col">Não aceitos</th><th scope="col">Aguardando</th><th scope="col">Total</th></tr></thead><tbody>${linhas}</tbody></table></div>`;
    }
    bindTooltips(container);
  }

  function renderStatus(filtered) {
    const container = byId("chart-status");
    const subtitle = byId("status-subtitle");
    const warning = byId("status-warning");
    const modo = ["pedidos", "receita", "margem"].includes(state.modo.status)
      ? state.modo.status
      : "pedidos";
    const financeiro = modo !== "pedidos";
    const subtitulos = {
      pedidos: "Distribuição dos pedidos no recorte",
      receita: "Receita dos spots por status no recorte",
      margem: "Margem dos spots por status no recorte",
    };
    if (subtitle) subtitle.textContent = subtitulos[modo];

    const negativas = modo === "margem" ? core.contarMargensNegativas(filtered) : 0;
    if (warning) {
      const texto = textoMargensNegativas(negativas, false);
      warning.textContent = texto;
      warning.hidden = !texto;
    }

    if (!filtered.length) {
      container.innerHTML = emptyChart("Sem pedidos para distribuir por status.");
      return;
    }
    const dist = core.distribuicaoStatus(filtered, modo);
    const total = dist.total;
    if (financeiro && total <= 0) {
      container.innerHTML = emptyChart(
        modo === "margem" ? "Sem margem no período." : "Sem valores mapeados no período."
      );
      return;
    }

    const valores = dist.valores;
    const raio = 70;
    const circunferencia = 2 * Math.PI * raio;
    const gap = total > 1 ? 2 : 0;
    let offset = 0;
    const arcos = STATUS_LIST.map(function (item) {
      const count = valores[item.key] || 0;
      if (!count) return "";
      const tamanho = (count / total) * circunferencia;
      const arco = Math.max(tamanho - gap, 0.5);
      const dash = `${arco.toFixed(2)} ${(circunferencia - arco).toFixed(2)}`;
      const elemento = `<circle cx="110" cy="110" r="${raio}" fill="none" stroke="${item.color}" stroke-width="24" stroke-dasharray="${dash}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 110 110)"/>`;
      offset += tamanho;
      return elemento;
    }).join("");

    const formatar = financeiro ? formatCurrency : ui.formatNumber;
    const legenda = STATUS_LIST.map(function (item) {
      const count = valores[item.key] || 0;
      const percentual = total ? count / total : 0;
      return `<li class="donut-legend__item"><span class="status-pill ${ui.statusClass(item.key)}">${ui.escapeHtml(item.label)}</span><span class="donut-legend__value"><strong>${ui.escapeHtml(formatar(count))}</strong><small>${formatPercent(percentual)}</small></span></li>`;
    }).join("");
    const rotuloMetrica =
      modo === "receita" ? "Receita por status" : modo === "margem" ? "Margem por status" : "Pedidos por status";
    const descricao = `${rotuloMetrica}: ${STATUS_LIST.map(
      (item) => `${formatar(valores[item.key] || 0)} ${item.label.toLowerCase()}`
    ).join(", ")}`;
    const centro = financeiro ? formatCurrencyCompact(total) : ui.formatNumber(total);
    const rotuloCentro = modo === "receita" ? "RECEITA" : modo === "margem" ? "MARGEM" : "PEDIDOS";

    container.innerHTML = `
      <div class="donut-layout">
        <svg viewBox="0 0 220 220" role="img" aria-label="${ui.escapeHtml(descricao)}">
          <circle cx="110" cy="110" r="${raio}" fill="none" stroke="#E8EEF7" stroke-width="24"/>
          ${arcos}
          <text x="110" y="106" text-anchor="middle" font-family="Space Grotesk, sans-serif" font-size="${financeiro ? 21 : 34}" font-weight="600" fill="#121A35">${ui.escapeHtml(centro)}</text>
          <text x="110" y="128" text-anchor="middle" font-family="IBM Plex Mono, monospace" font-size="9.5" letter-spacing="0.12em" fill="#64708B">${rotuloCentro}</text>
        </svg>
        <ul class="donut-legend">${legenda}</ul>
      </div>`;
  }

  function renderOportunidades(filtered) {
    const container = byId("chart-oportunidades");
    const subtitle = byId("oportunidades-subtitle");
    const warning = byId("oportunidades-warning");
    const dimensao = ["origem_veiculo", "veiculo", "origem"].includes(state.modo.oportunidades)
      ? state.modo.oportunidades
      : "origem_veiculo";
    const subtitulos = {
      origem_veiculo: "Margem recusada por origem × veículo · clique para filtrar a tabela",
      veiculo: "Margem recusada por veículo · clique para filtrar a tabela",
      origem: "Margem recusada por origem · clique para filtrar a tabela",
    };
    if (subtitle) subtitle.textContent = subtitulos[dimensao];

    const negativas = core.contarMargensNegativas(filtered);
    if (warning) {
      const texto = textoMargensNegativas(negativas, true);
      warning.textContent = texto;
      warning.hidden = !texto;
    }

    const ranking = core.rankingOportunidades(filtered, dimensao, 8);
    if (!ranking.length) {
      container.innerHTML = emptyChart("Sem oportunidades com margem no período.");
      return;
    }
    const maior = Math.max(...ranking.map((item) => Math.max(0, item.margemRecusada)), 0) || 1;
    container.innerHTML = `<div class="rank-list">${ranking
      .map(function (item) {
        const margemRecusada = item.margemRecusada;
        const largura =
          margemRecusada > 0 ? Math.max(4, Math.round((margemRecusada / maior) * 100)) : 0;
        const taxa = item.taxaAceite == null ? "sem encerrados" : `${formatPercent(item.taxaAceite)} de aceite`;
        const pedidos =
          item.pedidos === 1 ? "1 pedido" : `${numberFormatter.format(item.pedidos)} pedidos`;
        const subrotulo = item.subrotulo
          ? `<span class="opportunity-sub">${ui.escapeHtml(item.subrotulo)}</span>`
          : "";
        const nomeCompleto = item.subrotulo ? `${item.rotulo} × ${item.subrotulo}` : item.rotulo;
        const dados = [
          `data-origem-chave="${ui.escapeHtml(item.origemChave)}"`,
          `data-veiculo-chave="${ui.escapeHtml(item.veiculoChave)}"`,
        ].join(" ");
        return `<button type="button" class="rank-item opportunity-item" ${dados} aria-label="Filtrar pedidos por ${ui.escapeHtml(nomeCompleto)}">
          <span class="rank-item__top">
            <span class="opportunity-title">
              <span class="rank-name" title="${ui.escapeHtml(item.rotulo)}">${ui.escapeHtml(item.rotulo)}</span>
              ${subrotulo}
            </span>
            <span class="rank-count opportunity-count">${ui.escapeHtml(formatCurrency(margemRecusada))}</span>
          </span>
          <span class="rank-bar"><span style="width:${largura}%"></span></span>
          <span class="rank-meta">
            <span>${ui.escapeHtml(pedidos)} · ${ui.escapeHtml(taxa)}</span>
            <span>margem total ${ui.escapeHtml(formatCurrency(item.margemTotal))}</span>
          </span>
        </button>`;
      })
      .join("")}</div>`;
  }

  function roundMoney(value) {
    return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
  }

  function custoPedido(doc) {
    const rotas = Array.isArray(doc && doc.rotas) ? doc.rotas : [];
    let total = 0;
    let comCusto = 0;
    for (const rota of rotas) {
      const custo = core.custoRota(rota);
      if (custo == null) continue;
      total += custo;
      comCusto += 1;
    }
    return { total: roundMoney(total), comCusto: comCusto, totalRotas: rotas.length };
  }

  function margemPedido(doc) {
    const rotas = Array.isArray(doc && doc.rotas) ? doc.rotas : [];
    let total = 0;
    let comMargem = 0;
    let receitaComMargem = 0;
    for (const rota of rotas) {
      const margem = core.margemRota(rota);
      if (margem == null) continue;
      total += margem;
      comMargem += 1;
      const valor = core.valorRota(rota);
      if (valor != null) receitaComMargem += valor;
    }
    return {
      total: roundMoney(total),
      comMargem: comMargem,
      receitaComMargem: roundMoney(receitaComMargem),
      percentual:
        receitaComMargem > 0 ? roundMoney((total / receitaComMargem) * 100) : null,
      totalRotas: rotas.length,
    };
  }

  function ordenarDocs(docs) {
    const lista = docs.slice();
    lista.sort(function (a, b) {
      if (state.sort === "valor" || state.sort === "custo" || state.sort === "margem") {
        let va;
        let vb;
        let aTem;
        let bTem;
        if (state.sort === "valor") {
          va = core.valorPedido(a);
          vb = core.valorPedido(b);
          aTem = va.comValor > 0;
          bTem = vb.comValor > 0;
        } else if (state.sort === "custo") {
          va = custoPedido(a);
          vb = custoPedido(b);
          aTem = va.comCusto > 0;
          bTem = vb.comCusto > 0;
        } else {
          va = margemPedido(a);
          vb = margemPedido(b);
          aTem = va.comMargem > 0;
          bTem = vb.comMargem > 0;
        }
        if (aTem !== bTem) return aTem ? -1 : 1;
        let cmp = 0;
        if (aTem && bTem) cmp = va.total - vb.total;
        if (cmp === 0) cmp = core.canonicalPrl(a.prl).localeCompare(core.canonicalPrl(b.prl), "pt-BR");
        return state.dir === "asc" ? cmp : -cmp;
      }
      let cmp = 0;
      if (state.sort === "recebido_em") {
        cmp = new Date(a.recebido_em).getTime() - new Date(b.recebido_em).getTime();
      } else if (state.sort === "prl") {
        cmp = core.canonicalPrl(a.prl).localeCompare(core.canonicalPrl(b.prl), "pt-BR");
      } else {
        cmp = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
      }
      if (cmp === 0) cmp = core.canonicalPrl(a.prl).localeCompare(core.canonicalPrl(b.prl), "pt-BR");
      return state.dir === "asc" ? cmp : -cmp;
    });
    return lista;
  }

  function corridorsHtml(doc) {
    const rotas = Array.isArray(doc.rotas) ? doc.rotas : [];
    if (!rotas.length) return '<span class="cell-muted">Sem rota</span>';
    const visiveis = rotas.slice(0, 2);
    const html = visiveis
      .map(
        (rota) => `<span class="corridor corridor--stacked">
          <span class="corridor__node" title="${ui.escapeHtml(rota.origem || "")}">${ui.escapeHtml(rota.origem || "—")}</span>
          <span class="corridor__line"></span>
          <span class="corridor__node" title="${ui.escapeHtml(rota.destino || "")}">${ui.escapeHtml(rota.destino || "—")}</span>
        </span>`
      )
      .join("");
    const extra = rotas.length > 2 ? `<span class="cell-sub">+${rotas.length - 2} rota(s)</span>` : "";
    return `<div class="order-corridors">${html}${extra}</div>`;
  }

  function valorHtml(doc) {
    const valor = core.valorPedido(doc);
    if (!valor.totalRotas) return '<span class="cell-muted">—</span>';
    if (!valor.comValor) {
      return `<span class="cell-muted">—</span><span class="cell-sub">0 de ${valor.totalRotas} ${valor.totalRotas === 1 ? "spot" : "spots"} com valor</span>`;
    }
    return `<span class="cell-main mono">${ui.escapeHtml(formatCurrency(valor.total))}</span><span class="cell-sub">${valor.comValor} de ${valor.totalRotas} ${valor.totalRotas === 1 ? "spot" : "spots"} com valor</span>`;
  }

  function custoHtml(doc) {
    const custo = custoPedido(doc);
    if (!custo.totalRotas) return '<span class="cell-muted">—</span>';
    if (!custo.comCusto) {
      return '<span class="cell-muted">—</span><span class="cell-sub">sem custo na tabela</span>';
    }
    return `<span class="cell-main mono">${ui.escapeHtml(formatCurrency(custo.total))}</span><span class="cell-sub">${custo.comCusto} de ${custo.totalRotas} ${custo.totalRotas === 1 ? "spot" : "spots"} com custo</span>`;
  }

  function margemHtml(doc) {
    const margem = margemPedido(doc);
    if (!margem.totalRotas) return '<span class="cell-muted">—</span>';
    if (!margem.comMargem) {
      return '<span class="cell-muted">—</span><span class="cell-sub">sem margem na tabela</span>';
    }
    const sub =
      margem.percentual != null
        ? `${formatPercent(margem.percentual / 100)} de margem`
        : `${margem.comMargem} de ${margem.totalRotas} ${margem.totalRotas === 1 ? "spot" : "spots"} com margem`;
    return `<span class="cell-main mono">${ui.escapeHtml(formatCurrency(margem.total))}</span><span class="cell-sub">${ui.escapeHtml(sub)}</span>`;
  }

  function respostaHtml(doc) {
    if (!doc.resposta) return '<span class="cell-muted">Sem resposta</span>';
    const nome = doc.resposta.nome || doc.resposta.remetente || "Resposta";
    return `<span class="cell-main">${ui.escapeHtml(nome)}</span><span class="cell-sub">${ui.escapeHtml(ui.formatDateTimeSP(doc.resposta.recebido_em))}</span>`;
  }

  function prazoHtml(doc) {
    const prazo = core.parseDate(doc.prazo_resposta_em);
    const dataPrazo = ui.formatDateTimeSP(doc.prazo_resposta_em);
    if (doc.resposta) {
      return `<span class="deadline deadline--ok">Respondido</span><span class="cell-sub">${ui.escapeHtml(dataPrazo)}</span>`;
    }
    const expirado = !prazo || prazo.getTime() < Date.now();
    return `<span class="deadline ${expirado ? "deadline--expirado" : "deadline--aberto"}">${expirado ? "Expirado" : "Em aberto"}</span><span class="cell-sub">${ui.escapeHtml(dataPrazo)}</span>`;
  }

  function renderTable(ordered) {
    const tbody = byId("orders-tbody");
    const total = ordered.length;
    const totalPaginas = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const pagina = Math.min(Math.max(1, state.page), totalPaginas);
    state.page = pagina;
    const inicio = (pagina - 1) * PAGE_SIZE;
    const fim = Math.min(inicio + PAGE_SIZE, total);

    if (!total) {
      const vazioBanco = state.all.length === 0;
      tbody.innerHTML = `<tr><td colspan="9"><div class="empty-state"><strong>${vazioBanco ? "Nenhum pedido Task Force no banco" : "Nenhum pedido encontrado"}</strong><p>${vazioBanco ? "O monitor preenche os pedidos conforme eles chegam." : "Ajuste o período, o status, o veículo, a origem ou a busca para ver outros pedidos."}</p></div></td></tr>`;
    } else {
      tbody.innerHTML = ordered
        .slice(inicio, fim)
        .map(function (doc) {
          const selected = state.selectedPrl && core.canonicalPrl(state.selectedPrl) === core.canonicalPrl(doc.prl);
          const rotas = Array.isArray(doc.rotas) ? doc.rotas.length : 0;
          return `<tr class="order-row${selected ? " is-selected" : ""}" data-prl="${ui.escapeHtml(doc.prl)}" tabindex="0" aria-label="Abrir detalhe do ${ui.escapeHtml(doc.prl)}, ${ui.escapeHtml(ui.statusLabel(doc.status))}">
            <td><span class="mono order-prl">${ui.escapeHtml(doc.prl)}</span><span class="cell-sub">${rotas === 1 ? "1 rota" : `${rotas} rotas`}</span></td>
            <td><span class="status-pill ${ui.statusClass(doc.status)}">${ui.escapeHtml(ui.statusLabel(doc.status))}</span></td>
            <td><span class="mono">${ui.escapeHtml(ui.formatDateSP(doc.recebido_em))}</span><span class="cell-sub">${ui.escapeHtml(horaSP(doc.recebido_em))}</span></td>
            <td>${corridorsHtml(doc)}</td>
            <td>${valorHtml(doc)}</td>
            <td>${custoHtml(doc)}</td>
            <td>${margemHtml(doc)}</td>
            <td>${respostaHtml(doc)}</td>
            <td>${prazoHtml(doc)}</td>
          </tr>`;
        })
        .join("");
    }

    const info = byId("orders-page-info");
    if (info) {
      info.textContent = total
        ? `Mostrando ${inicio + 1}–${fim} de ${numberFormatter.format(total)} pedidos`
        : "Nenhum pedido para exibir";
    }
    const prev = byId("orders-prev");
    const next = byId("orders-next");
    if (prev) prev.disabled = pagina <= 1;
    if (next) next.disabled = pagina >= totalPaginas;
  }

  function renderAll() {
    esconderTooltip();
    const filtrados = core.filtrarPedidos(state.all, {
      status: state.status,
      veiculo: state.veiculo,
      origem: state.origem,
      de: state.de,
      ate: state.ate,
      q: state.q,
    });
    const ordenados = ordenarDocs(filtrados);
    lastFilteredCount = filtrados.length;

    const contador = byId("tf-result-count");
    if (contador) {
      contador.textContent = `${numberFormatter.format(filtrados.length)} ${filtrados.length === 1 ? "pedido" : "pedidos"} no recorte`;
    }
    const exportar = byId("tf-export");
    if (exportar) exportar.disabled = !filtrados.length || loading;

    renderKpis(filtrados);
    renderEvolution(filtrados);
    renderStatus(filtrados);
    renderOportunidades(filtrados);
    renderTable(ordenados);
    syncSortIndicators();
    updateUrl();
  }

  function detailField(label, value) {
    if (value === null || value === undefined || String(value).trim() === "") return "";
    return `<div class="detail-field"><dt>${ui.escapeHtml(label)}</dt><dd>${ui.escapeHtml(value)}</dd></div>`;
  }

  function ajudantesTexto(rota) {
    const precisa = String(rota.precisa_ajudantes || "").trim();
    const qtd = String(rota.qtd_ajudantes || "").trim();
    if (!precisa && !qtd) return "";
    if (/^n[aã]o$/i.test(precisa)) return "Não";
    if (qtd) return `${precisa ? "Sim" : precisa} · ${qtd}`;
    return precisa;
  }

  const kmFormatter = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2 });

  function numeroOpcional(valor) {
    if (typeof valor === "number") return Number.isFinite(valor) ? valor : null;
    if (typeof valor === "string" && valor.trim() !== "") {
      const parsed = Number(valor.trim().replace(",", "."));
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  function textoKm(valor) {
    const numero = numeroOpcional(valor);
    if (numero != null) return `${kmFormatter.format(numero)} km`;
    const texto = valor == null ? "" : String(valor).trim();
    return texto ? `${texto}${/\bkm\b/i.test(texto) ? "" : " km"}` : "";
  }

  function precoMargemHtml(rota) {
    const valor = core.valorRota(rota);
    const custo = core.custoRota(rota);
    const margem = core.margemRota(rota);
    const status = rota.valor_spot_status;
    const fonte =
      rota.valor_spot_fonte === "email"
        ? "E-mail"
        : rota.valor_spot_fonte === "tabela"
          ? "Faixa de KM"
          : "";
    const percentual =
      margem != null && valor != null && valor > 0 ? (margem / valor) * 100 : null;
    const inicio = numeroOpcional(rota.faixa_km_inicio);
    const fim = numeroOpcional(rota.faixa_km_fim);
    const faixa =
      inicio != null && fim != null
        ? `${kmFormatter.format(inicio)}–${kmFormatter.format(fim)} km`
        : "";
    const veiculo =
      String(rota.veiculo_tabela || rota.perfil_veiculo || "").trim() || "—";
    const motivos = {
      sem_correspondencia: "Perfil do veículo sem correspondência na tabela de frete.",
      sem_km: "KM da rota não informado no e-mail.",
      km_fora_faixa: "KM da rota fora das faixas da tabela (0 a 3000 km).",
      ambiguo: "Mais de um valor possível na tabela para esta faixa.",
      sem_valor_valido: "A tabela não tem valor válido para esta faixa.",
      tabela_indisponivel: "Tabela de frete indisponível no momento.",
    };

    let mensagem = "";
    if (valor == null) {
      mensagem = status
        ? motivos[status] || "Valor não disponível."
        : "Valor não disponível.";
    } else if (margem == null) {
      mensagem =
        "Custo motorista e margem não estão disponíveis para esta rota (sem faixa de KM correspondente na tabela).";
    }

    const receitaHtml =
      valor != null
        ? `<strong class="route-pricing__amount mono">${ui.escapeHtml(formatCurrency(valor))}</strong>${fonte ? `<small>${ui.escapeHtml(fonte)}</small>` : ""}`
        : '<strong class="route-pricing__amount route-pricing__amount--empty mono">—</strong>';
    const custoHtmlVal =
      custo != null
        ? `<strong class="route-pricing__amount mono">${ui.escapeHtml(formatCurrency(custo))}</strong>`
        : '<strong class="route-pricing__amount route-pricing__amount--empty mono">—</strong>';
    const margemTexto =
      margem != null
        ? `<strong class="route-pricing__amount mono">${ui.escapeHtml(formatCurrency(margem))}</strong>${percentual != null ? `<small>${ui.escapeHtml(formatPercent(percentual / 100))}</small>` : ""}`
        : '<strong class="route-pricing__amount route-pricing__amount--empty mono">—</strong>';

    function item(rotulo, conteudo) {
      return `<div class="route-pricing__item"><dt>${ui.escapeHtml(rotulo)}</dt><dd>${conteudo}</dd></div>`;
    }

    const itens = [
      item("Receita", receitaHtml),
      item("Custo motorista", custoHtmlVal),
      item("Margem", margemTexto),
      item("KM da rota", ui.escapeHtml(textoKm(rota.km_rota) || "—")),
      item("Veículo", ui.escapeHtml(veiculo)),
      item("Faixa de KM", ui.escapeHtml(faixa || "—")),
      item("Posição ranking", ui.escapeHtml(rota.posicao_ranking || "—")),
      item("Status distância", ui.escapeHtml(rota.status_distancia || "—")),
    ].join("");

    return `<div class="route-pricing${valor == null ? " route-pricing--empty" : ""}">
      <p class="route-pricing__label">Preço e margem</p>
      <dl class="route-pricing__grid">${itens}</dl>
      ${mensagem ? `<p class="route-pricing__message">${ui.escapeHtml(mensagem)}</p>` : ""}
    </div>`;
  }

  function buildRouteDetail(rota, index) {
    const origem = rota.origem || "—";
    const destino = rota.destino || "—";
    const campos = [
      detailField("Data da coleta", rota.data_coleta),
      detailField("Horário da coleta", rota.horario_coleta),
      detailField("Quantidade de viagens", rota.quantidade_viagens),
      detailField("Ajudantes", ajudantesTexto(rota)),
      detailField("Material", rota.material),
      detailField("Solicitante", rota.solicitante),
      detailField("Transportadora", rota.transportadora),
      detailField("R$ Frete", rota.valor_frete),
      detailField("JIRA", rota.jira),
    ]
      .filter(Boolean)
      .join("");

    const camposBrutos = Object.entries(rota.campos || {});
    const brutos = camposBrutos.length
      ? `<details class="raw-fields"><summary>Campos originais</summary><dl class="raw-grid">${camposBrutos
          .map(([chave, valor]) => `<div><dt>${ui.escapeHtml(chave)}</dt><dd>${ui.escapeHtml(valor || "—")}</dd></div>`)
          .join("")}</dl></details>`
      : "";

    const nomeRota = rota.rota || rota.jira || "—";
    return `<article class="route-detail">
      <header class="route-detail__head">
        <p class="eyebrow">Rota ${String(index + 1).padStart(2, "0")}</p>
        <h4 class="route-detail__name">${ui.escapeHtml(nomeRota)}</h4>
        <div class="corridor corridor--stacked">
          <span class="corridor__node" title="${ui.escapeHtml(origem)}">${ui.escapeHtml(origem)}</span>
          <span class="corridor__line"></span>
          <span class="corridor__node" title="${ui.escapeHtml(destino)}">${ui.escapeHtml(destino)}</span>
        </div>
      </header>
      ${precoMargemHtml(rota)}
      ${campos ? `<dl class="detail-grid">${campos}</dl>` : ""}
      ${brutos}
    </article>`;
  }

  function buildDrawerHtml(doc) {
    const rotas = Array.isArray(doc.rotas) ? doc.rotas : [];
    const resposta = doc.resposta;
    const prazo = core.parseDate(doc.prazo_resposta_em);
    const expirado = !resposta && (!prazo || prazo.getTime() < Date.now());

    let respostaLabel = "Sem resposta";
    let respostaValor = "Encerrado sem resposta";
    let respostaClasse = "is-late";
    if (resposta) {
      respostaLabel = "Resposta registrada";
      respostaValor = ui.formatDateTimeSP(resposta.recebido_em);
      respostaClasse = "is-ok";
    } else if (doc.status === "aguardando_resposta" && !expirado) {
      respostaLabel = "Aguardando resposta";
      respostaValor = "Dentro do prazo";
      respostaClasse = "is-open";
    } else if (doc.status === "nao_aceito" && !doc.verificacao_final_em) {
      respostaLabel = "Sem resposta";
      respostaValor = "Em acompanhamento para resposta atrasada";
      respostaClasse = "is-late";
    }

    const timeline = `<ol class="timeline">
      <li class="timeline__step"><span class="timeline__dot" aria-hidden="true"></span><div><span class="timeline__label">Pedido recebido</span><strong>${ui.escapeHtml(ui.formatDateTimeSP(doc.recebido_em))}</strong></div></li>
      <li class="timeline__step"><span class="timeline__dot" aria-hidden="true"></span><div><span class="timeline__label">Prazo de resposta</span><strong>${ui.escapeHtml(ui.formatDateTimeSP(doc.prazo_resposta_em))}</strong></div></li>
      <li class="timeline__step ${respostaClasse}"><span class="timeline__dot" aria-hidden="true"></span><div><span class="timeline__label">${ui.escapeHtml(respostaLabel)}</span><strong>${ui.escapeHtml(respostaValor)}</strong></div></li>
    </ol>`;

    const evidencia = resposta
      ? `<div class="evidence">
          <div class="evidence__head"><span class="status-pill status-pill--aceito">Aceito</span><span class="mono">${ui.escapeHtml(ui.formatDateTimeSP(resposta.recebido_em))}</span></div>
          <p class="evidence__who"><strong>${ui.escapeHtml(resposta.nome || "Resposta")}</strong> <span class="mono">${ui.escapeHtml(resposta.remetente || "")}</span></p>
          <blockquote>${ui.escapeHtml(resposta.trecho || "Sem trecho registrado.")}</blockquote>
        </div>`
      : `<div class="evidence evidence--none">
          <p class="evidence__who"><strong>${ui.escapeHtml(ui.statusLabel(doc.status))}</strong></p>
          <p>${doc.status === "aguardando_resposta" ? "O pedido ainda está dentro da janela de resposta." : "Nenhuma resposta válida de pessoa @3zx.com.br foi registrada para este pedido."}</p>
        </div>`;

    const rotasHtml = rotas.length
      ? rotas.map(buildRouteDetail).join("")
      : '<div class="empty-state"><strong>Sem rotas registradas</strong><p>Este pedido não trouxe linhas Task Force na tabela.</p></div>';

    return `<div class="drawer__actions">
        <button type="button" class="btn btn-secondary btn-sm" data-copy-prl="${ui.escapeHtml(doc.prl)}">Copiar PRL</button>
        ${rotas.length ? `<span class="cell-sub">${rotas.length === 1 ? "1 rota Task Force" : `${rotas.length} rotas Task Force`}</span>` : ""}
      </div>
      <section class="drawer__section">
        <h3>Linha do tempo</h3>
        ${timeline}
      </section>
      <section class="drawer__section">
        <h3>Resposta</h3>
        ${evidencia}
      </section>
      <section class="drawer__section">
        <h3>Rotas Task Force</h3>
        ${rotasHtml}
      </section>`;
  }

  function marcarLinhaSelecionada() {
    document.querySelectorAll(".order-row").forEach(function (row) {
      const selected = state.selectedPrl && core.canonicalPrl(row.dataset.prl) === core.canonicalPrl(state.selectedPrl);
      row.classList.toggle("is-selected", Boolean(selected));
    });
  }

  function abrirDetalhe(doc, options) {
    const opts = options || {};
    state.selectedPrl = doc.prl;
    byId("drawer-title").textContent = doc.prl;
    byId("drawer-status").innerHTML = `<span class="status-pill ${ui.statusClass(doc.status)}">${ui.escapeHtml(ui.statusLabel(doc.status))}</span>`;
    byId("drawer-body").innerHTML = buildDrawerHtml(doc);
    marcarLinhaSelecionada();
    if (!opts.skipUrl) updateUrl();
    ui.openDrawer("order-drawer");
  }

  function limparSelecao() {
    if (!state.selectedPrl) return;
    state.selectedPrl = "";
    marcarLinhaSelecionada();
    updateUrl();
  }

  async function fetchAllDocs(forcarTabela) {
    let offset = 0;
    let total = null;
    const todos = [];
    for (let pagina = 0; pagina < 100; pagina += 1) {
      const extra = forcarTabela && pagina === 0 ? "&forcar_tabela=1" : "";
      const resposta = await fetch(`/api/taskforce?limit=200&offset=${offset}${extra}`, {
        credentials: "same-origin",
        headers: { Accept: "application/json" },
      });
      if (!resposta.ok) throw new Error(`A API respondeu ${resposta.status}.`);
      const contentType = resposta.headers.get("content-type") || "";
      if (!contentType.includes("application/json")) throw new Error("Sessão expirada. Entre novamente no painel.");
      const dados = await resposta.json();
      if (!dados.success) throw new Error(dados.error || "Erro ao carregar os pedidos.");
      const itens = Array.isArray(dados.items) ? dados.items : [];
      todos.push(...itens);
      offset += itens.length;
      if (Number.isFinite(Number(dados.total))) total = Number(dados.total);
      if (!itens.length || (total != null && offset >= total)) break;
    }
    return todos;
  }

  function setLoadingState(on) {
    loading = on;
    const loadingBox = byId("tf-loading");
    const errorBox = byId("tf-error");
    const content = byId("tf-content");
    const refresh = byId("tf-refresh");
    const exportar = byId("tf-export");
    if (loadingBox) loadingBox.hidden = !on;
    if (on) {
      if (errorBox) errorBox.hidden = true;
      if (content) content.hidden = true;
    }
    if (refresh) refresh.disabled = on;
    if (exportar) exportar.disabled = on || !lastFilteredCount;
  }

  async function carregarDados(forcarTabela) {
    if (loading) return;
    setLoadingState(true);
    try {
      const docs = await fetchAllDocs(Boolean(forcarTabela));
      state.all = docs;
      popularFiltros();
      loading = false;
      byId("tf-loading").hidden = true;
      byId("tf-error").hidden = true;
      byId("tf-content").hidden = false;
      byId("tf-refresh").disabled = false;
      renderAll();
      if (state.selectedPrl) {
        const alvo = state.all.find((d) => core.canonicalPrl(d.prl) === core.canonicalPrl(state.selectedPrl));
        if (alvo) abrirDetalhe(alvo, { skipUrl: true });
        else limparSelecao();
      }
    } catch (erro) {
      loading = false;
      byId("tf-loading").hidden = true;
      byId("tf-content").hidden = true;
      const errorBox = byId("tf-error");
      const detail = byId("tf-error-detail");
      if (detail) detail.textContent = erro && erro.message ? erro.message : "Tente novamente em instantes.";
      if (errorBox) errorBox.hidden = false;
      const refresh = byId("tf-refresh");
      if (refresh) refresh.disabled = false;
      const contador = byId("tf-result-count");
      if (contador) contador.textContent = "Falha ao carregar os pedidos";
      const exportar = byId("tf-export");
      if (exportar) exportar.disabled = true;
    }
  }

  function exportarCsv() {
    if (!state.all.length) return;
    const filtrados = core.filtrarPedidos(state.all, {
      status: state.status,
      veiculo: state.veiculo,
      origem: state.origem,
      de: state.de,
      ate: state.ate,
      q: state.q,
    });
    if (!filtrados.length) return;
    const csv = "\ufeff" + core.paraCsv(filtrados);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `taskforce_${todaySP()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    ui.showToast(`CSV exportado com ${filtrados.length} pedido(s).`, { type: "success" });
  }

  function bindEvents() {
    document.querySelectorAll("[data-periodo]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.periodo = button.dataset.periodo;
        setPresetDates(state.periodo);
        state.page = 1;
        syncFilterControls();
        if (state.all.length) renderAll();
        else updateUrl();
      });
    });

    function aplicarDatas() {
      const deInput = byId("tf-de");
      const ateInput = byId("tf-ate");
      let de = deInput.value;
      let ate = ateInput.value;
      if (de && ate && de > ate) {
        [de, ate] = [ate, de];
        deInput.value = de;
        ateInput.value = ate;
        ui.showToast("Período ajustado para manter a data inicial antes da final.", { type: "info" });
      }
      state.periodo = "custom";
      state.de = de;
      state.ate = ate;
      state.page = 1;
      syncFilterControls();
      if (state.all.length) renderAll();
      else updateUrl();
    }
    byId("tf-de").addEventListener("change", aplicarDatas);
    byId("tf-ate").addEventListener("change", aplicarDatas);

    document.querySelectorAll("[data-status]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.status = button.dataset.status;
        state.page = 1;
        syncFilterControls();
        if (state.all.length) renderAll();
        else updateUrl();
      });
    });

    [
      { id: "tf-veiculo", chaveEstado: "veiculo" },
      { id: "tf-origem", chaveEstado: "origem" },
    ].forEach(function (config) {
      const select = byId(config.id);
      if (!select) return;
      select.addEventListener("change", function () {
        state[config.chaveEstado] = select.value || "";
        state.page = 1;
        syncFilterControls();
        if (state.all.length) renderAll();
        else updateUrl();
      });
    });

    const searchInput = byId("tf-search");
    searchInput.addEventListener("input", function () {
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(function () {
        state.q = searchInput.value.trim();
        state.page = 1;
        if (state.all.length) renderAll();
        else updateUrl();
      }, 160);
    });

    byId("tf-clear").addEventListener("click", function () {
      state.periodo = "90";
      setPresetDates("90");
      state.status = "todos";
      state.veiculo = "";
      state.origem = "";
      state.q = "";
      state.sort = "recebido_em";
      state.dir = "desc";
      state.page = 1;
      state.selectedPrl = "";
      ui.closeDrawer("order-drawer");
      syncFilterControls();
      if (state.all.length) renderAll();
      else updateUrl();
    });

    byId("tf-refresh").addEventListener("click", function () {
      carregarDados(true);
    });
    byId("tf-retry").addEventListener("click", function () {
      carregarDados(false);
    });

    document.querySelectorAll("[data-value-toggle]").forEach(function (button) {
      button.addEventListener("click", function () {
        const painel = button.dataset.valueToggle;
        if (!painel || !state.modo[painel]) return;
        state.modo[painel] = button.dataset.mode;
        syncValueToggles();
        if (state.all.length) renderAll();
      });
    });
    byId("tf-export").addEventListener("click", exportarCsv);

    document.querySelectorAll(".sort-button").forEach(function (button) {
      button.addEventListener("click", function () {
        const chave = button.dataset.sort;
        if (state.sort === chave) {
          state.dir = state.dir === "asc" ? "desc" : "asc";
        } else {
          state.sort = chave;
          state.dir = chave === "recebido_em" ? "desc" : "asc";
        }
        state.page = 1;
        if (state.all.length) renderAll();
      });
    });

    const tbody = byId("orders-tbody");
    tbody.addEventListener("click", function (event) {
      const row = event.target.closest(".order-row");
      if (!row) return;
      const doc = state.all.find((d) => core.canonicalPrl(d.prl) === core.canonicalPrl(row.dataset.prl));
      if (doc) abrirDetalhe(doc);
    });
    tbody.addEventListener("keydown", function (event) {
      if (event.key !== "Enter" && event.key !== " ") return;
      const row = event.target.closest(".order-row");
      if (!row) return;
      event.preventDefault();
      const doc = state.all.find((d) => core.canonicalPrl(d.prl) === core.canonicalPrl(row.dataset.prl));
      if (doc) abrirDetalhe(doc);
    });

    byId("orders-prev").addEventListener("click", function () {
      if (state.page > 1) {
        state.page -= 1;
        if (state.all.length) renderAll();
      }
    });
    byId("orders-next").addEventListener("click", function () {
      const filtrados = core.filtrarPedidos(state.all, {
        status: state.status,
        veiculo: state.veiculo,
        origem: state.origem,
        de: state.de,
        ate: state.ate,
        q: state.q,
      });
      const totalPaginas = Math.max(1, Math.ceil(filtrados.length / PAGE_SIZE));
      if (state.page < totalPaginas) {
        state.page += 1;
        if (state.all.length) renderAll();
      }
    });

    byId("chart-oportunidades").addEventListener("click", function (event) {
      const button = event.target.closest(".opportunity-item");
      if (!button) return;
      const dimensao = state.modo.oportunidades;
      if (dimensao === "origem_veiculo") {
        state.origem = button.dataset.origemChave || "";
        state.veiculo = button.dataset.veiculoChave || "";
      } else if (dimensao === "veiculo") {
        state.veiculo = button.dataset.veiculoChave || "";
      } else {
        state.origem = button.dataset.origemChave || "";
      }
      state.page = 1;
      syncFilterControls();
      if (state.all.length) renderAll();
      const wrap = byId("orders-table-wrap");
      if (wrap && typeof wrap.scrollIntoView === "function") {
        wrap.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });

    const drawer = byId("order-drawer");
    drawer.addEventListener("click", function (event) {
      if (event.target.closest("[data-drawer-close]")) {
        limparSelecao();
        return;
      }
      const copyButton = event.target.closest("[data-copy-prl]");
      if (copyButton) {
        const prl = copyButton.dataset.copyPrl;
        ui.copyText(prl)
          .then(function () {
            ui.showToast(`PRL ${prl} copiado.`, { type: "success" });
          })
          .catch(function () {
            ui.showToast("Não foi possível copiar o PRL.", { type: "error" });
          });
      }
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.selectedPrl) limparSelecao();
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    if (!byId("tf-content")) return;
    parseUrlState();
    syncFilterControls();
    syncValueToggles();
    bindEvents();
    carregarDados(false);
  });
})();
