(function () {
  "use strict";

  const ui = window.TFUI;
  let origens = [];
  let salvoSnapshot = "[]";

  function byId(id) {
    return document.getElementById(id);
  }

  function normalizar(texto) {
    return String(texto || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .trim();
  }

  function snapshot() {
    return JSON.stringify(origens);
  }

  function estaSujo() {
    return snapshot() !== salvoSnapshot;
  }

  function mostrarErro(mensagem) {
    const erro = byId("origem-erro");
    if (!erro) return;
    erro.textContent = mensagem || "";
    erro.hidden = !mensagem;
  }

  function renderLista() {
    const lista = byId("origens-list");
    const vazia = byId("origens-empty");
    const filtro = byId("origens-filter-count");
    const termo = normalizar(byId("buscar-origem").value);

    const visiveis = origens
      .map(function (nome, index) {
        return { nome: nome, index: index };
      })
      .filter(function (item) {
        return !termo || normalizar(item.nome).includes(termo);
      });

    if (!origens.length) {
      lista.innerHTML = "";
      vazia.hidden = false;
      vazia.innerHTML =
        "<strong>Nenhuma origem configurada</strong><p>Adicione a primeira origem acima para liberar spots regulares.</p>";
      filtro.textContent = "";
      return;
    }

    if (!visiveis.length) {
      lista.innerHTML = "";
      vazia.hidden = false;
      vazia.innerHTML =
        "<strong>Nenhuma origem encontrada</strong><p>Ajuste a busca ou limpe o campo para ver todas as origens.</p>";
      filtro.textContent = `0 de ${ui.formatNumber(origens.length)}`;
      return;
    }

    vazia.hidden = true;
    filtro.textContent = termo ? `${ui.formatNumber(visiveis.length)} de ${ui.formatNumber(origens.length)}` : "";
    lista.innerHTML = visiveis
      .map(function (item) {
        return `<li class="origem-row">
          <span class="origem-name">${ui.escapeHtml(item.nome)}</span>
          <button type="button" class="btn btn-danger-ghost btn-sm origem-remove" data-index="${item.index}" aria-label="Remover origem ${ui.escapeHtml(item.nome)}">Remover</button>
        </li>`;
      })
      .join("");
  }

  function atualizarContadores() {
    const contador = byId("origens-count");
    if (contador) contador.textContent = `${ui.formatNumber(origens.length)} ${origens.length === 1 ? "origem" : "origens"}`;
    const salvar = byId("salvar-origens");
    const sujo = estaSujo();
    if (salvar) salvar.disabled = !sujo;
    const chip = byId("origens-dirty");
    if (chip) chip.hidden = !sujo;
  }

  function atualizarTudo() {
    atualizarContadores();
    renderLista();
  }

  function adicionar() {
    const input = byId("nova-origem");
    const valor = input.value.trim();
    if (!valor) {
      mostrarErro("Digite um nome de origem para adicionar.");
      input.focus();
      return;
    }
    if (origens.includes(valor)) {
      mostrarErro("Esta origem já está na lista.");
      input.select();
      return;
    }
    mostrarErro("");
    origens.push(valor);
    input.value = "";
    atualizarTudo();
    input.focus();
    ui.showToast("Origem adicionada. Salve para aplicar.", { type: "success" });
  }

  function remover(index) {
    if (index < 0 || index >= origens.length) return;
    const antes = origens.slice();
    const removida = origens[index];
    origens = origens.filter(function (_, i) {
      return i !== index;
    });
    atualizarTudo();
    ui.showToast(`Origem "${removida}" removida.`, {
      type: "info",
      actionLabel: "Desfazer",
      duration: 6000,
      onAction: function () {
        origens = antes;
        atualizarTudo();
        ui.showToast("Remoção desfeita.", { type: "success" });
      },
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    if (!byId("origens-app")) return;

    const script = byId("origens-iniciais");
    try {
      origens = JSON.parse(script && script.textContent ? script.textContent : "[]");
      if (!Array.isArray(origens)) origens = [];
    } catch (erro) {
      origens = [];
    }
    origens = origens.map(function (nome) {
      return String(nome);
    });
    salvoSnapshot = snapshot();

    byId("adicionar-origem").addEventListener("click", adicionar);
    byId("nova-origem").addEventListener("keydown", function (event) {
      if (event.key === "Enter") {
        event.preventDefault();
        adicionar();
      }
    });
    byId("nova-origem").addEventListener("input", function () {
      if (!byId("origem-erro").hidden) mostrarErro("");
    });
    byId("buscar-origem").addEventListener("input", renderLista);
    byId("origens-list").addEventListener("click", function (event) {
      const botao = event.target.closest(".origem-remove");
      if (!botao) return;
      remover(Number(botao.dataset.index));
    });
    byId("origens-form").addEventListener("submit", function (event) {
      if (!estaSujo()) {
        event.preventDefault();
        return;
      }
      byId("origens-hidden").value = origens.join("\n");
      const salvar = byId("salvar-origens");
      if (salvar) salvar.disabled = true;
    });

    atualizarTudo();
  });
})();
