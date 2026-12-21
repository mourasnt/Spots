(function () {
  "use strict";

  const core = window.TFCore;
  const ui = window.TFUI;

  const STATUS_LIST = [
    { key: "aceito", label: "Aceito", color: "#0E7A57" },
    { key: "nao_aceito", label: "Não aceito", color: "#B23A3F" },
    { key: "aguardando_resposta", label: "Aguardando resposta", color: "#B7791F" },
  ];

  const state = {
    all: [],
    status: null,
    periodo: "30",
    modo: { evolucao: "pedidos", status: "pedidos" },
  };

  let loading = false;
  let carregado = false;

  const spDateFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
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

  function formatPercent(fraction) {
    if (fraction == null || !Number.isFinite(fraction)) return "—";
    return percentFormatter.format(fraction);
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

  function periodoAtual(periodo) {
    const escolhido = ["7", "30", "90", "tudo"].includes(periodo) ? periodo : "30";
    if (escolhido === "tudo") {
      return { de: null, ate: null, dias: null, tudo: true };
    }
    const dias = Number(escolhido);
    const ate = todaySP();
    const de = addDays(ate, -(dias - 1));
    return { de: de, ate: ate, dias: dias, tudo: false };
  }

  function filtrarPeriodo(docs, periodo) {
    const intervalo = periodoAtual(periodo);
    if (intervalo.tudo) return (docs || []).slice();
    return core.filtrarPedidos(docs, { de: intervalo.de, ate: intervalo.ate });
  }

  async function fetchAllDocs() {
    let offset = 0;
    let total = null;
    const todos = [];
    for (let pagina = 0; pagina < 100; pagina += 1) {
      const resposta = await fetch(`/api/taskforce?limit=200&offset=${offset}`, {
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

  async function fetchStatus() {
    const resposta = await fetch("/api/status", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    });
    if (!resposta.ok) throw new Error(`Status respondeu ${resposta.status}.`);
    const contentType = resposta.headers.get("content-type") || "";
    if (!contentType.includes("application/json")) throw new Error("Sessão expirada. Entre novamente no painel.");
    return resposta.json();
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
    return `<div class="recent-corridors">${html}${extra}</div>`;
  }

  function emptyChart(message) {
    return `<div class="chart-empty"><span>${ui.escapeHtml(message)}</span></div>`;
  }

  function definirHint(id, texto, classe) {
    const el = byId(id);
    if (!el) return;
    el.textContent = texto || "";
    el.classList.remove("is-up", "is-down");
    if (classe) el.classList.add(classe);
  }

  function textoVariacao(variacao, sufixo) {
    if (variacao == null || !Number.isFinite(variacao)) return null;
    const sinal = variacao > 0 ? "↑" : variacao < 0 ? "↓" : "→";
    const numero = Math.abs(variacao).toFixed(1).replace(".", ",");
    return `${sinal} ${numero}${sufixo} vs. período anterior`;
  }

  function classeVariacao(variacao) {
    if (variacao == null || !Number.isFinite(variacao) || variacao === 0) return "";
    return variacao > 0 ? "is-up" : "is-down";
  }

  function renderKpis(filtered, intervalo) {
    const resumo = core.resumir(filtered);
    const valores = core.resumirValores(filtered);
    const semValor = valores.rotasComValor === 0;
    const aceitos = filtered.filter((doc) => doc.status === "aceito");
    const valoresAceitos = core.resumirValores(aceitos);
    const semMargemAceita = valoresAceitos.rotasComMargem === 0;

    byId("ov-kpi-total").textContent = ui.formatNumber(resumo.total);
    byId("ov-kpi-taxa").textContent = formatPercent(resumo.taxaAceite);
    byId("ov-kpi-receita-aceita").textContent = semValor ? "—" : formatCurrency(valores.valorAceito);
    byId("ov-kpi-receita-recusada").textContent = semValor ? "—" : formatCurrency(valores.valorNaoAceito);
    byId("ov-kpi-margem-aceita").textContent = semMargemAceita ? "—" : formatCurrency(valoresAceitos.margemAceita);
    byId("ov-kpi-aguardando").textContent = ui.formatNumber(resumo.aguardando);

    if (intervalo.tudo || !intervalo.dias) {
      definirHint("ov-hint-total", "período completo");
      definirHint("ov-hint-taxa", "dos pedidos encerrados");
    } else {
      const prevAte = addDays(intervalo.de, -1);
      const prevDe = addDays(prevAte, -(intervalo.dias - 1));
      const anteriores = core.filtrarPedidos(state.all, { de: prevDe, ate: prevAte });
      const anterior = core.resumir(anteriores);
      const variacaoTotal =
        anterior.total > 0 ? ((resumo.total - anterior.total) / anterior.total) * 100 : null;
      const variacaoTaxaPp =
        resumo.taxaAceite != null && anterior.taxaAceite != null
          ? (resumo.taxaAceite - anterior.taxaAceite) * 100
          : null;
      definirHint(
        "ov-hint-total",
        textoVariacao(variacaoTotal, "%") || "sem base anterior",
        classeVariacao(variacaoTotal)
      );
      definirHint(
        "ov-hint-taxa",
        textoVariacao(variacaoTaxaPp, " p.p.") || "dos pedidos encerrados",
        classeVariacao(variacaoTaxaPp)
      );
    }

    if (semValor) {
      const texto = valores.totalRotas ? "sem valores mapeados no período" : "sem rotas no período";
      definirHint("ov-hint-receita-aceita", texto);
      definirHint("ov-hint-receita-recusada", texto);
    } else {
      definirHint(
        "ov-hint-receita-aceita",
        valores.valorAceito > 0 ? "spots aceitos" : "nenhum spot aceito com valor"
      );
      definirHint(
        "ov-hint-receita-recusada",
        valores.valorNaoAceito > 0 ? "deixei de fazer" : "nenhum spot recusado com valor"
      );
    }

    if (semMargemAceita) {
      definirHint(
        "ov-hint-margem-aceita",
        semValor ? "sem valores mapeados no período" : "sem margem na tabela para aceitos"
      );
    } else if (valoresAceitos.margemPercentual != null) {
      definirHint(
        "ov-hint-margem-aceita",
        `${formatPercent(valoresAceitos.margemPercentual / 100)} sobre a receita aceita`
      );
    } else {
      definirHint("ov-hint-margem-aceita", "sobre a receita aceita");
    }

    definirHint(
      "ov-hint-aguardando",
      valores.valorAguardando > 0
        ? `${formatCurrency(valores.valorAguardando)} em aberto`
        : "dentro da janela de resposta"
    );
  }

  function escalaY(maxVal) {
    if (!Number.isFinite(maxVal) || maxVal <= 0) return { top: 1, ticks: [0, 1] };
    if (Number.isInteger(maxVal) && maxVal <= 4) {
      return { top: maxVal, ticks: Array.from({ length: maxVal + 1 }, (_, i) => i) };
    }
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
    return { top: top, ticks: ticks };
  }

  function granularidadeEvolucao(filtered) {
    if (state.periodo === "7" || state.periodo === "30") return "dia";
    if (state.periodo === "90") return "semana";
    let dias = null;
    if (filtered.length) {
      const datas = filtered
        .map((doc) => core.localDateKey(doc.recebido_em))
        .filter(Boolean)
        .sort();
      if (datas.length) dias = diffDaysInclusive(datas[0], datas[datas.length - 1]);
    }
    return dias && dias > 30 ? "semana" : "dia";
  }

  function renderEvolution(filtered) {
    const container = byId("ov-chart-evolution");
    const subtitle = byId("ov-evolution-subtitle");
    const legenda = byId("ov-evolution-legend");
    const warning = byId("ov-evolution-warning");
    const modo = ["pedidos", "receita", "margem"].includes(state.modo.evolucao)
      ? state.modo.evolucao
      : "pedidos";
    const financeiro = modo !== "pedidos";
    const granularidade = granularidadeEvolucao(filtered);
    const unidade = granularidade === "semana" ? "semana" : "dia";
    const subtitulos = {
      pedidos: `Pedidos por ${unidade}`,
      receita: `Receita dos spots por ${unidade}`,
      margem: `Margem dos spots por ${unidade}`,
    };
    if (subtitle) subtitle.textContent = subtitulos[modo];

    const negativas = modo === "margem" ? core.contarMargensNegativas(filtered) : 0;
    if (warning) {
      const texto =
        negativas > 0
          ? negativas === 1
            ? "1 rota com margem negativa fora do gráfico."
            : `${numberFormatter.format(negativas)} rotas com margem negativa fora do gráfico.`
          : "";
      warning.textContent = texto;
      warning.hidden = !texto;
    }

    if (legenda) {
      legenda.innerHTML = STATUS_LIST.map(
        (item) =>
          `<span class="legend-item"><i style="background:${item.color}"></i>${ui.escapeHtml(item.label)}</span>`
      ).join("");
    }

    const serie = core.agruparSerieMetrica(filtered, granularidade, modo);
    if (!serie.length) {
      container.innerHTML = emptyChart("Sem pedidos no período selecionado.");
      return;
    }
    if (financeiro && !serie.some((ponto) => ponto.total > 0)) {
      container.innerHTML = emptyChart(
        modo === "margem" ? "Sem margem no período." : "Sem valores mapeados no período."
      );
      return;
    }

    const W = 780;
    const H = 270;
    const margem = { top: 22, right: 14, bottom: 38, left: financeiro ? 64 : 40 };
    const plotW = W - margem.left - margem.right;
    const plotH = H - margem.top - margem.bottom;
    const maxValor = Math.max(...serie.map((ponto) => ponto.total), financeiro ? 0.01 : 1);
    const escala = escalaY(maxValor);
    const slot = plotW / serie.length;
    const barW = Math.max(4, Math.min(30, slot * 0.58));
    const yBase = margem.top + plotH;
    const descricao = `Evolução de ${subtitulos[modo].toLowerCase()}`;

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

      partes.push(`<g><title>${ui.escapeHtml(tooltip)}</title>`);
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
          `<rect x="${x.toFixed(1)}" y="${cursorY.toFixed(1)}" width="${barW.toFixed(1)}" height="${altura.toFixed(1)}" rx="2" fill="${status.color}"/>`
        );
      });
      partes.push("</g>");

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
  }

  function renderStatus(filtered) {
    const container = byId("ov-chart-status");
    const subtitle = byId("ov-status-subtitle");
    const warning = byId("ov-status-warning");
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
      const texto =
        negativas > 0
          ? negativas === 1
            ? "1 rota com margem negativa fora do gráfico."
            : `${numberFormatter.format(negativas)} rotas com margem negativa fora do gráfico.`
          : "";
      warning.textContent = texto;
      warning.hidden = !texto;
    }

    if (!filtered.length) {
      container.innerHTML = emptyChart("Sem pedidos para distribuir por status.");
      return;
    }
    const dist = core.distribuicaoStatus(filtered, modo);
    const total = dist.total;
    if (total <= 0) {
      container.innerHTML = emptyChart(
        modo === "margem"
          ? "Sem margem no período."
          : modo === "receita"
            ? "Sem valores mapeados no período."
            : "Sem pedidos para distribuir por status."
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
    const container = byId("ov-oportunidades-list");
    const ranking = core.rankingOportunidades(filtered, "origem_veiculo", 5);
    if (!ranking.length) {
      container.innerHTML = `<div class="empty-state"><strong>Sem margem recusada no período.</strong><p>Nenhuma origem × veículo com margem mapeada neste recorte.</p></div>`;
      return;
    }
    const maior = Math.max(...ranking.map((item) => Math.max(0, item.margemRecusada)), 0) || 1;
    const periodoLink = state.periodo === "tudo" ? "tudo" : state.periodo;
    container.innerHTML = `<div class="opportunity-list__items">${ranking
      .map(function (item) {
        const largura =
          item.margemRecusada > 0
            ? Math.max(4, Math.round((item.margemRecusada / maior) * 100))
            : 0;
        const params = new URLSearchParams();
        params.set("periodo", periodoLink);
        if (item.origemChave) params.set("origem", item.origemChave);
        if (item.veiculoChave) params.set("veiculo", item.veiculoChave);
        const href = `/taskforce?${params.toString()}`;
        const pedidos =
          item.pedidos === 1 ? "1 pedido" : `${numberFormatter.format(item.pedidos)} pedidos`;
        const nomeCompleto = item.subrotulo ? `${item.rotulo} × ${item.subrotulo}` : item.rotulo;
        return `<a class="opportunity-link" href="${ui.escapeHtml(href)}" aria-label="Abrir ${ui.escapeHtml(nomeCompleto)} no Task Force">
          <span class="opportunity-link__row">
            <span class="opportunity-link__main">
              <span class="opportunity-link__name">${ui.escapeHtml(item.rotulo)}</span>
              <span class="opportunity-link__sub">${ui.escapeHtml(item.subrotulo)} · ${ui.escapeHtml(pedidos)}</span>
            </span>
            <span class="opportunity-link__value">
              <strong>${ui.escapeHtml(formatCurrency(item.margemRecusada))}</strong>
              <small>margem recusada</small>
            </span>
          </span>
          <span class="rank-bar"><span style="width:${largura}%"></span></span>
        </a>`;
      })
      .join("")}</div>`;
  }

  function timestamp(value) {
    const parsed = core.parseDate(value);
    return parsed ? parsed.getTime() : 0;
  }

  function renderRecent(filtered) {
    const container = byId("ov-recent-list");
    if (!filtered.length) {
      container.innerHTML = `<div class="empty-state"><strong>Nenhum pedido no período selecionado.</strong><p>Ajuste o período acima para ver outros pedidos.</p></div>`;
      return;
    }
    const recentes = filtered
      .slice()
      .sort((a, b) => timestamp(b.recebido_em) - timestamp(a.recebido_em))
      .slice(0, 5);
    container.innerHTML = recentes
      .map(function (doc) {
        const href = `/taskforce?periodo=tudo&prl=${encodeURIComponent(doc.prl)}`;
        return `<a class="recent-item" href="${href}" aria-label="Abrir ${ui.escapeHtml(doc.prl)} na análise Task Force">
          <span class="recent-item__main">
            <span class="mono recent-prl">${ui.escapeHtml(doc.prl)}</span>
            <span class="status-pill ${ui.statusClass(doc.status)}">${ui.escapeHtml(ui.statusLabel(doc.status))}</span>
          </span>
          ${corridorsHtml(doc)}
          <span class="recent-item__meta">
            <span class="mono">${ui.escapeHtml(ui.formatDateTimeSP(doc.recebido_em))}</span>
            <span class="recent-arrow" aria-hidden="true">→</span>
          </span>
        </a>`;
      })
      .join("");
  }

  function renderHealth(status) {
    const redis = byId("health-redis");
    if (redis) {
      const online = Boolean(status && status.success && status.redis_connected);
      redis.innerHTML = `<span class="status-dot ${online ? "is-online" : "is-offline"}" aria-hidden="true"></span>${online ? "Conectado" : "Indisponível"}`;
    }
    const origens = byId("health-origens");
    if (origens) {
      origens.textContent = status && status.success ? ui.formatNumber(status.origens_count || 0) : "—";
    }
    const spots = byId("health-spots");
    if (spots) {
      spots.textContent = status && status.success ? ui.formatNumber(status.emails_processed || 0) : "—";
    }
    const acompanhamento = byId("health-acompanhamento");
    if (acompanhamento) {
      acompanhamento.textContent =
        status && status.success ? ui.formatNumber(status.taskforce_em_acompanhamento || 0) : "—";
    }
    const ultimoScan = byId("health-ultimo-scan");
    if (ultimoScan) {
      ultimoScan.textContent =
        status && status.success && status.taskforce_ultimo_scan
          ? ui.formatDateTimeSP(status.taskforce_ultimo_scan)
          : "Sem scan registrado";
    }
  }

  function syncPeriodButtons() {
    document.querySelectorAll("[data-ov-periodo]").forEach(function (button) {
      const ativo = button.dataset.ovPeriodo === state.periodo;
      button.classList.toggle("is-active", ativo);
      button.setAttribute("aria-pressed", String(ativo));
    });
  }

  function syncToggles() {
    document.querySelectorAll("[data-ov-toggle]").forEach(function (button) {
      const painel = button.dataset.ovToggle;
      const ativo = (state.modo[painel] || "pedidos") === button.dataset.ovMode;
      button.classList.toggle("is-active", ativo);
      button.setAttribute("aria-pressed", String(ativo));
    });
  }

  function renderAll() {
    const intervalo = periodoAtual(state.periodo);
    const filtered = filtrarPeriodo(state.all, state.periodo);
    renderKpis(filtered, intervalo);
    renderEvolution(filtered);
    renderStatus(filtered);
    renderOportunidades(filtered);
    renderRecent(filtered);
    renderHealth(state.status);
    syncPeriodButtons();
    syncToggles();
  }

  function setLoading(on) {
    loading = on;
    const loadingBox = byId("ov-loading");
    const errorBox = byId("ov-error");
    const content = byId("ov-content");
    const refresh = byId("ov-refresh");
    if (loadingBox) loadingBox.hidden = !on;
    if (on) {
      if (errorBox) errorBox.hidden = true;
      if (content) content.hidden = true;
    }
    if (refresh) refresh.disabled = on;
  }

  async function carregar() {
    if (loading) return;
    setLoading(true);
    try {
      const [docs, status] = await Promise.all([fetchAllDocs(), fetchStatus()]);
      state.all = docs;
      state.status = status;
      carregado = true;
      loading = false;
      byId("ov-loading").hidden = true;
      byId("ov-error").hidden = true;
      byId("ov-content").hidden = false;
      byId("ov-refresh").disabled = false;
      renderAll();
      byId("overview-updated").textContent = `Atualizado em ${ui.formatDateTimeSP(new Date().toISOString())}`;
    } catch (erro) {
      loading = false;
      carregado = false;
      byId("ov-loading").hidden = true;
      byId("ov-content").hidden = true;
      const errorBox = byId("ov-error");
      const detail = byId("ov-error-detail");
      if (detail) detail.textContent = erro && erro.message ? erro.message : "Tente novamente em instantes.";
      if (errorBox) errorBox.hidden = false;
      const refresh = byId("ov-refresh");
      if (refresh) refresh.disabled = false;
    }
  }

  function bindEvents() {
    document.querySelectorAll("[data-ov-periodo]").forEach(function (button) {
      button.addEventListener("click", function () {
        state.periodo = button.dataset.ovPeriodo || "30";
        syncPeriodButtons();
        if (carregado) renderAll();
      });
    });

    document.querySelectorAll("[data-ov-toggle]").forEach(function (button) {
      button.addEventListener("click", function () {
        const painel = button.dataset.ovToggle;
        if (!painel || !state.modo[painel]) return;
        state.modo[painel] = button.dataset.ovMode;
        syncToggles();
        if (carregado) renderAll();
      });
    });

    byId("ov-refresh").addEventListener("click", carregar);
    byId("ov-retry").addEventListener("click", carregar);
  }

  document.addEventListener("DOMContentLoaded", function () {
    if (!byId("ov-content")) return;
    syncPeriodButtons();
    syncToggles();
    bindEvents();
    carregar();
  });
})();
