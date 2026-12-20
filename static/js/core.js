(function () {
  "use strict";

  const dateTimeFormatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const dateFormatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

  const numberFormatter = new Intl.NumberFormat("pt-BR");

  const STATUS_LABELS = {
    aceito: "Aceito",
    nao_aceito: "Não aceito",
    aguardando_resposta: "Aguardando resposta",
  };

  let lastFocusedBeforeDrawer = null;

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function parseDate(value) {
    if (value instanceof Date) return value;
    if (!value) return null;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }

  function formatDateTimeSP(value) {
    const parsed = parseDate(value);
    if (!parsed) return "—";
    return dateTimeFormatter.format(parsed).replace(",", " ·");
  }

  function formatDateSP(value) {
    const parsed = parseDate(value);
    if (!parsed) return "—";
    return dateFormatter.format(parsed);
  }

  function formatNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return numberFormatter.format(number);
  }

  function statusLabel(status) {
    return STATUS_LABELS[status] || "Sem status";
  }

  function statusClass(status) {
    return STATUS_LABELS[status] ? `status-pill--${status}` : "status-pill--neutral";
  }

  function showToast(message, options) {
    const opts = options || {};
    const stack = document.getElementById("toast-stack");
    if (!stack) return null;

    const toast = document.createElement("div");
    toast.className = `toast toast--${opts.type || "info"}`;
    toast.setAttribute("role", opts.type === "error" ? "alert" : "status");

    const text = document.createElement("span");
    text.className = "toast__message";
    text.textContent = message;
    toast.appendChild(text);

    if (opts.actionLabel && typeof opts.onAction === "function") {
      const action = document.createElement("button");
      action.type = "button";
      action.className = "toast__action";
      action.textContent = opts.actionLabel;
      action.addEventListener("click", function () {
        opts.onAction();
        dismiss();
      });
      toast.appendChild(action);
    }

    let timer = null;
    function dismiss() {
      if (timer) clearTimeout(timer);
      toast.classList.add("is-leaving");
      setTimeout(function () {
        toast.remove();
      }, 180);
    }

    stack.appendChild(toast);
    const duration = Number.isFinite(opts.duration) ? opts.duration : 4200;
    if (duration > 0) {
      timer = setTimeout(dismiss, duration);
    }
    return { dismiss: dismiss, element: toast };
  }

  function focusableElements(container) {
    return Array.from(
      container.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )
    ).filter(function (el) {
      return el.offsetParent !== null || el === document.activeElement;
    });
  }

  function openDrawer(drawerId) {
    const drawer = document.getElementById(drawerId || "order-drawer");
    if (!drawer) return;
    lastFocusedBeforeDrawer = document.activeElement;
    drawer.hidden = false;
    document.body.classList.add("drawer-open");
    void drawer.offsetWidth;
    drawer.classList.add("is-open");
    const panel = drawer.querySelector(".drawer__panel") || drawer;
    const focusTarget =
      drawer.querySelector("[data-drawer-initial-focus]") ||
      panel.querySelector("button, [href], input, select, textarea, [tabindex]") ||
      panel;
    if (focusTarget && typeof focusTarget.focus === "function") {
      focusTarget.focus();
    }
  }

  function closeDrawer(drawerId) {
    const drawer = document.getElementById(drawerId || "order-drawer");
    if (!drawer || drawer.hidden) return;
    drawer.classList.remove("is-open");
    document.body.classList.remove("drawer-open");
    const finish = function () {
      drawer.hidden = true;
      if (lastFocusedBeforeDrawer && typeof lastFocusedBeforeDrawer.focus === "function") {
        lastFocusedBeforeDrawer.focus();
      }
      lastFocusedBeforeDrawer = null;
    };
    if (document.hidden || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      finish();
      return;
    }
    let finalizado = false;
    const concluir = function () {
      if (finalizado) return;
      finalizado = true;
      drawer.removeEventListener("transitionend", concluir);
      finish();
    };
    drawer.addEventListener("transitionend", concluir);
    setTimeout(concluir, 240);
  }

  function trapFocus(event, drawer) {
    const panel = drawer.querySelector(".drawer__panel") || drawer;
    const focusables = focusableElements(panel);
    if (!focusables.length) {
      event.preventDefault();
      panel.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        const area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  }

  function setRailOpen(open) {
    const shell = document.querySelector("[data-app-shell]");
    const button = document.getElementById("rail-toggle");
    const backdrop = document.querySelector("[data-rail-backdrop]");
    if (!shell || !button) return;
    shell.classList.toggle("is-rail-open", open);
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", open ? "Fechar menu" : "Abrir menu");
    if (backdrop) backdrop.hidden = !open;
    if (open) {
      const firstLink = shell.querySelector(".rail .nav-link");
      if (firstLink) setTimeout(function () { firstLink.focus(); }, 30);
    }
  }

  function initRail() {
    const button = document.getElementById("rail-toggle");
    const backdrop = document.querySelector("[data-rail-backdrop]");
    if (button) {
      button.addEventListener("click", function () {
        const shell = document.querySelector("[data-app-shell]");
        setRailOpen(!(shell && shell.classList.contains("is-rail-open")));
      });
    }
    if (backdrop) {
      backdrop.addEventListener("click", function () {
        setRailOpen(false);
      });
    }
    window.addEventListener("resize", function () {
      if (window.innerWidth > 1100) setRailOpen(false);
    });
  }

  function initDrawers() {
    document.querySelectorAll(".drawer").forEach(function (drawer) {
      drawer.querySelectorAll("[data-drawer-close]").forEach(function (el) {
        el.addEventListener("click", function () {
          closeDrawer(drawer.id);
        });
      });
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape") {
        const open = document.querySelector(".drawer.is-open");
        if (open) {
          closeDrawer(open.id);
          return;
        }
        const shell = document.querySelector("[data-app-shell]");
        if (shell && shell.classList.contains("is-rail-open")) {
          setRailOpen(false);
          const button = document.getElementById("rail-toggle");
          if (button) button.focus();
        }
      }
      if (event.key === "Tab") {
        const open = document.querySelector(".drawer.is-open");
        if (open) trapFocus(event, open);
      }
    });
  }

  function initPasswordToggle() {
    const toggle = document.getElementById("toggle-password");
    const input = document.getElementById("password");
    if (!toggle || !input) return;
    toggle.addEventListener("click", function () {
      const showing = input.type === "text";
      input.type = showing ? "password" : "text";
      toggle.textContent = showing ? "Mostrar" : "Ocultar";
      toggle.setAttribute("aria-label", showing ? "Mostrar senha" : "Ocultar senha");
      toggle.setAttribute("aria-pressed", String(!showing));
      input.focus();
    });
  }

  function updateRailStatus(data) {
    const dot = document.getElementById("rail-status-dot");
    const label = document.getElementById("rail-status-label");
    const detail = document.getElementById("rail-status-detail");
    const scan = document.getElementById("rail-last-scan");
    if (!label || !dot) return;
    if (!data || !data.success) {
      dot.className = "status-dot is-offline";
      label.textContent = "Monitor indisponível";
      if (detail) detail.textContent = "Sem conexão com o painel";
      if (scan) scan.textContent = "";
      return;
    }
    const online = Boolean(data.redis_connected);
    dot.className = online ? "status-dot is-online" : "status-dot is-offline";
    label.textContent = online ? "Monitor online" : "Redis desconectado";
    if (detail) {
      const origens = Number(data.origens_count || 0);
      const spots = Number(data.emails_processed || 0);
      detail.textContent = `${formatNumber(origens)} ${origens === 1 ? "origem" : "origens"} · ${formatNumber(spots)} ${spots === 1 ? "spot" : "spots"}`;
    }
    if (scan) {
      scan.textContent = data.taskforce_ultimo_scan
        ? `Último scan ${formatDateTimeSP(data.taskforce_ultimo_scan)}`
        : "Sem scan do Task Force";
    }
  }

  function loadRailStatus() {
    if (!document.getElementById("rail-status-label")) return;
    fetch("/api/status", {
      credentials: "same-origin",
      headers: { Accept: "application/json" },
    })
      .then(function (response) {
        if (!response.ok) throw new Error("status HTTP " + response.status);
        const contentType = response.headers.get("content-type") || "";
        if (!contentType.includes("application/json")) throw new Error("resposta não JSON");
        return response.json();
      })
      .then(updateRailStatus)
      .catch(function () {
        updateRailStatus(null);
      });
  }

  window.TFUI = {
    escapeHtml: escapeHtml,
    formatDateTimeSP: formatDateTimeSP,
    formatDateSP: formatDateSP,
    formatNumber: formatNumber,
    statusLabel: statusLabel,
    statusClass: statusClass,
    showToast: showToast,
    openDrawer: openDrawer,
    closeDrawer: closeDrawer,
    copyText: copyText,
  };

  document.addEventListener("DOMContentLoaded", function () {
    initRail();
    initDrawers();
    initPasswordToggle();
    loadRailStatus();
  });
})();
