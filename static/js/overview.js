(function () {
  "use strict";

  const core = window.TFCore;
  const ui = window.TFUI;
  let loading = false;

  function byId(id) {
    return document.getElementById(id);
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

  function renderRecent(docs) {
    const container = byId("overview-recent-list");
    if (!docs.length) {
      container.innerHTML = `<div class="empty-state"><strong>Nenhum pedido Task Force registrado</strong><p>O monitor preenche a análise conforme os pedidos chegam por e-mail.</p></div>`;
      return;
    }
    const recentes = docs
      .slice()
      .sort((a, b) => new Date(b.recebido_em).getTime() - new Date(a.recebido_em).getTime())
      .slice(0, 6);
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
    const online = Boolean(status && status.success && status.redis_connected);
    redis.innerHTML = `<span class="status-dot ${online ? "is-online" : "is-offline"}" aria-hidden="true"></span>${online ? "Conectado" : "Indisponível"}`;
    byId("health-origens").textContent = status && status.success ? ui.formatNumber(status.origens_count || 0) : "—";
    byId("health-spots").textContent = status && status.success ? ui.formatNumber(status.emails_processed || 0) : "—";
    byId("health-acompanhamento").textContent =
      status && status.success ? ui.formatNumber(status.taskforce_em_acompanhamento || 0) : "—";
    byId("health-ultimo-scan").textContent =
      status && status.success && status.taskforce_ultimo_scan
        ? ui.formatDateTimeSP(status.taskforce_ultimo_scan)
        : "Sem scan registrado";
  }

  function renderOverview(docs, status) {
    const resumo = core.resumir(docs);
    byId("ov-total").textContent = ui.formatNumber(resumo.total);
    byId("ov-taxa").textContent = resumo.taxaAceite == null ? "—" : new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 }).format(resumo.taxaAceite);
    byId("ov-aguardando").textContent = ui.formatNumber(resumo.aguardando);

    const ordenados = docs.slice().sort((a, b) => new Date(b.recebido_em).getTime() - new Date(a.recebido_em).getTime());
    const ultimo = ordenados[0];
    if (ultimo) {
      byId("ov-ultimo").textContent = ui.formatDateTimeSP(ultimo.recebido_em);
      byId("ov-ultimo-hint").textContent = `${ultimo.prl} · ${ui.statusLabel(ultimo.status)}`;
    } else {
      byId("ov-ultimo").textContent = "—";
      byId("ov-ultimo-hint").textContent = "nenhum pedido registrado";
    }

    renderRecent(docs);
    renderHealth(status);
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
      loading = false;
      byId("ov-loading").hidden = true;
      byId("ov-error").hidden = true;
      byId("ov-content").hidden = false;
      byId("ov-refresh").disabled = false;
      renderOverview(docs, status);
      byId("overview-updated").textContent = `Atualizado em ${ui.formatDateTimeSP(new Date().toISOString())}`;
    } catch (erro) {
      loading = false;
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

  document.addEventListener("DOMContentLoaded", function () {
    if (!byId("ov-content")) return;
    byId("ov-refresh").addEventListener("click", carregar);
    byId("ov-retry").addEventListener("click", carregar);
    carregar();
  });
})();
