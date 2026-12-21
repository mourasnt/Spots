import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const core = require("../../static/js/taskforce-core.js");

function rota(rotaNome, origem, destino, jira) {
  return {
    id: `${jira}-01`,
    rota: rotaNome,
    origem,
    destino,
    jira,
    tipo_operacao: "Task Force",
    campos: { Rota: rotaNome, Origem: origem, Destino: destino, JIRA: jira },
  };
}

function doc(prl, status, recebidoEm, overrides = {}) {
  const base = {
    prl,
    status,
    recebido_em: recebidoEm,
    prazo_resposta_em: recebidoEm,
    monitorado_ate: recebidoEm,
    remetente: "Operação 3ZX <operacao@3zx.com.br>",
    rotas: [],
    resposta: null,
    verificacao_final_em: null,
  };
  return { ...base, ...overrides };
}

test("resumir vazio retorna zeros e métricas nulas", () => {
  assert.deepEqual(core.resumir([]), {
    total: 0,
    aceitos: 0,
    naoAceitos: 0,
    aguardando: 0,
    taxaAceite: null,
    tempoMedioRespostaMs: null,
  });
});

test("resumir calcula taxa ignorando aguardando e tempo médio só de aceitos", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
      resposta: { recebido_em: "2026-12-10T10:30:00Z", remetente: "a@3zx.com.br" },
    }),
    doc("PRL-2", "aceito", "2026-12-10T10:00:00Z", {
      resposta: { recebido_em: "2026-12-10T11:30:00Z", remetente: "b@3zx.com.br" },
    }),
    doc("PRL-3", "nao_aceito", "2026-12-11T10:00:00Z"),
    doc("PRL-4", "aguardando_resposta", "2026-12-12T10:00:00Z"),
  ];

  const resultado = core.resumir(docs);

  assert.equal(resultado.total, 4);
  assert.equal(resultado.aceitos, 2);
  assert.equal(resultado.naoAceitos, 1);
  assert.equal(resultado.aguardando, 1);
  assert.equal(resultado.taxaAceite, 2 / 3);
  assert.equal(resultado.tempoMedioRespostaMs, 60 * 60 * 1000);
});

test("filtrarPedidos aplica status, período em SP, busca e PRL", () => {
  const a = doc("PRL-5057", "nao_aceito", "2026-12-18T02:30:00Z", {
    rotas: [rota("LSP-126", "SOC SP33", "LSP-126", "PRL-5057")],
  });
  const b = doc("PRL-5070", "aceito", "2026-12-18T13:00:00Z", {
    remetente: "Cliente <cliente@shopee.com>",
    rotas: [rota("Itajaí", "SoC_SC_Itajaí", "HUB-Itajaí", "PRL-5070")],
    resposta: { remetente: "pessoa@3zx.com.br", nome: "Pessoa", trecho: "OK, iremos atender." },
  });
  const docs = [a, b];

  assert.deepEqual(
    core.filtrarPedidos(docs, { status: "aceito" }).map((d) => d.prl),
    ["PRL-5070"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { de: "2026-12-17", ate: "2026-12-17" }).map((d) => d.prl),
    ["PRL-5057"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { de: "2026-12-18", ate: "2026-12-18" }).map((d) => d.prl),
    ["PRL-5070"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { q: "itajai" }).map((d) => d.prl),
    ["PRL-5070"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { q: "sp33" }).map((d) => d.prl),
    ["PRL-5057"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { q: "5057" }).map((d) => d.prl),
    ["PRL-5057"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { prl: "5070" }).map((d) => d.prl),
    ["PRL-5070"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { prl: "prl-5057" }).map((d) => d.prl),
    ["PRL-5057"]
  );
});

test("agruparSerie por dia usa calendário de São Paulo e só cria buckets com dados", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-18T02:30:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-18T13:00:00Z"),
    doc("PRL-3", "aguardando_resposta", "2026-12-18T13:10:00Z"),
    doc("PRL-4", "nao_aceito", "2026-12-16T12:00:00Z"),
  ];

  const serie = core.agruparSerie(docs, "dia");

  assert.deepEqual(serie, [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 0, naoAceito: 1, aguardando: 0, total: 1 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 1, naoAceito: 0, aguardando: 0, total: 1 },
    { chave: "2026-12-18", rotulo: "18/12", aceito: 0, naoAceito: 1, aguardando: 1, total: 2 },
  ]);
});

test("agruparSerie semanal começa na segunda-feira em São Paulo", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-14T15:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-21T02:00:00Z"),
    doc("PRL-3", "aceito", "2026-12-21T03:30:00Z"),
  ];

  const serie = core.agruparSerie(docs, "semana");

  assert.deepEqual(
    serie.map((p) => [p.chave, p.rotulo, p.total]),
    [
      ["2026-12-14", "14/12", 2],
      ["2026-12-21", "21/12", 1],
    ]
  );
});

test("rankingRotas agrega por nome da rota, calcula taxa fechada e ordena", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
      rotas: [rota("Rota B", "ORIGEM B", "DESTINO B", "PRL-1"), rota("Rota B", "ORIGEM B", "DESTINO B", "PRL-1")],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-11T10:00:00Z", {
      rotas: [rota("Rota A", "ORIGEM A", "DESTINO A", "PRL-2")],
    }),
    doc("PRL-3", "nao_aceito", "2026-12-12T10:00:00Z", {
      rotas: [rota("Rota A", "ORIGEM A", "DESTINO A", "PRL-3")],
    }),
    doc("PRL-4", "aguardando_resposta", "2026-12-13T10:00:00Z", {
      rotas: [rota("Rota C", "ORIGEM C", "DESTINO C", "PRL-4")],
    }),
  ];

  const ranking = core.rankingRotas(docs, 8);

  assert.equal(ranking[0].rota, "Rota A");
  assert.equal(ranking[0].total, 2);
  assert.equal(ranking[0].taxaAceite, 0);
  assert.equal(ranking[0].origem, "ORIGEM A");
  assert.equal(ranking[1].rota, "Rota B");
  assert.equal(ranking[1].total, 2);
  assert.equal(ranking[1].taxaAceite, 1);
  assert.equal(ranking[1].origem, "ORIGEM B");
  assert.equal(ranking[2].rota, "Rota C");
  assert.equal(ranking[2].taxaAceite, null);
  assert.equal(core.rankingRotas(docs, 2).length, 2);
});

test("matrizRitmo retorna 7x6 contagens por dia e faixa de 4h em São Paulo", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-14T12:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-21T02:00:00Z"),
  ];

  const matriz = core.matrizRitmo(docs);

  assert.equal(matriz.length, 7);
  assert.ok(matriz.every((linha) => linha.length === 6));
  assert.equal(matriz[0][2], 1);
  assert.equal(matriz[6][5], 1);
  assert.equal(core.matrizRitmo([]).flat().every((n) => n === 0), true);
});

test("paraCsv gera uma linha por rota com escaping RFC 4180", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T13:00:00Z", {
      rotas: [
        rota("Rota, A", "ORIGEM A", "DESTINO A", "PRL-1"),
        rota('Rota "B"', "ORIGEM B", "DESTINO B", "PRL-1"),
      ],
      resposta: {
        remetente: "pessoa@3zx.com.br",
        nome: "Pessoa",
        recebido_em: "2026-12-10T13:30:00Z",
        trecho: 'OK, "aceito"',
      },
    }),
  ];

  const csv = core.paraCsv(docs);
  const linhas = csv.split("\r\n");

  assert.equal(linhas.length, 3);
  assert.match(linhas[0], /^PRL,Status,Recebido em \(SP\)/);
  assert.match(linhas[1], /"Rota, A"/);
  assert.match(linhas[2], /"Rota ""B"""/);
  assert.match(linhas[1], /"OK, ""aceito"""/);
  assert.match(linhas[1], /Aceito/);
});

test("compararPeriodoAnterior calcula totais, variações e bases zero", () => {
  const agora = "2026-12-18T12:00:00Z";
  const docs = [
    doc("PRL-1", "aceito", "2026-12-17T12:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-16T12:00:00Z"),
    doc("PRL-3", "aceito", "2026-12-10T12:00:00Z"),
    doc("PRL-4", "nao_aceito", "2026-12-09T12:00:00Z"),
    doc("PRL-5", "aceito", "2026-12-08T12:00:00Z"),
  ];

  const comparacao = core.compararPeriodoAnterior(docs, 7, agora);

  assert.equal(comparacao.totalAtual, 2);
  assert.equal(comparacao.totalAnterior, 3);
  assert.equal(Math.round(comparacao.variacaoTotal * 100) / 100, -33.33);
  assert.equal(comparacao.taxaAtual, 0.5);
  assert.equal(comparacao.taxaAnterior, 2 / 3);
  assert.equal(Math.round(comparacao.variacaoTaxaPp * 100) / 100, -16.67);

  const semAnterior = core.compararPeriodoAnterior(docs.slice(0, 2), 7, agora);
  assert.equal(semAnterior.totalAnterior, 0);
  assert.equal(semAnterior.variacaoTotal, null);
  assert.equal(semAnterior.taxaAnterior, null);
  assert.equal(semAnterior.variacaoTaxaPp, null);
});

function rotaComValor(rotaNome, origem, destino, jira, valor, fonte = "tabela") {
  return {
    ...rota(rotaNome, origem, destino, jira),
    valor_spot: valor,
    valor_spot_fonte: valor == null ? null : fonte,
    valor_spot_status: valor == null ? "sem_correspondencia" : "ok",
  };
}

test("valorPedido soma apenas rotas com valor numérico válido", () => {
  const pedido = doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
    rotas: [
      rotaComValor("R1", "O1", "D1", "PRL-1", 1100),
      rotaComValor("R2", "O2", "D2", "PRL-1", 550.5, "email"),
      rotaComValor("R3", "O3", "D3", "PRL-1", null),
    ],
  });

  assert.deepEqual(core.valorPedido(pedido), {
    total: 1650.5,
    comValor: 2,
    totalRotas: 3,
  });
});

test("resumirValores agrega total, status, cobertura e média por spot", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaComValor("R1", "O1", "D1", "PRL-1", 1100),
        rotaComValor("R2", "O2", "D2", "PRL-1", null),
      ],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaComValor("R3", "O3", "D3", "PRL-2", 800, "email")],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-12T10:00:00Z", {
      rotas: [rotaComValor("R4", "O4", "D4", "PRL-3", 450.25)],
    }),
  ];

  const resumo = core.resumirValores(docs);

  assert.equal(resumo.totalRotas, 4);
  assert.equal(resumo.rotasComValor, 3);
  assert.equal(resumo.valorTotal, 2350.25);
  assert.equal(resumo.valorAceito, 1100);
  assert.equal(resumo.valorNaoAceito, 800);
  assert.equal(resumo.valorAguardando, 450.25);
  assert.equal(resumo.cobertura, 0.75);
  assert.equal(Math.round(resumo.mediaPorSpot * 100) / 100, 783.42);

  const vazio = core.resumirValores([]);
  assert.deepEqual(vazio, {
    totalRotas: 0,
    rotasComValor: 0,
    valorTotal: 0,
    valorAceito: 0,
    valorNaoAceito: 0,
    valorAguardando: 0,
    cobertura: null,
    mediaPorSpot: null,
    custoTotal: 0,
    custoAceito: 0,
    custoNaoAceito: 0,
    custoAguardando: 0,
    margemTotal: 0,
    margemAceita: 0,
    margemNaoAceita: 0,
    margemAguardando: 0,
    receitaComMargem: 0,
    margemPercentual: null,
    rotasComMargem: 0,
    mediaMargemPorSpot: null,
  });
});

test("agruparSerieValores agrega valores em R$ por status mantendo calendário de São Paulo", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-18T02:30:00Z", {
      rotas: [rotaComValor("R1", "O1", "D1", "PRL-1", 1100)],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-18T13:00:00Z", {
      rotas: [rotaComValor("R2", "O2", "D2", "PRL-2", 800), rotaComValor("R3", "O3", "D3", "PRL-2", null)],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-16T12:00:00Z", {
      rotas: [rotaComValor("R4", "O4", "D4", "PRL-3", 450)],
    }),
  ];

  const serie = core.agruparSerieValores(docs, "dia");

  assert.deepEqual(serie, [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 0, naoAceito: 0, aguardando: 450, total: 450 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 1100, naoAceito: 0, aguardando: 0, total: 1100 },
    { chave: "2026-12-18", rotulo: "18/12", aceito: 0, naoAceito: 800, aguardando: 0, total: 800 },
  ]);

  const semanal = core.agruparSerieValores(
    [
      doc("PRL-4", "aceito", "2026-12-14T15:00:00Z", { rotas: [rotaComValor("R5", "O5", "D5", "PRL-4", 300)] }),
      doc("PRL-5", "aceito", "2026-12-21T03:30:00Z", { rotas: [rotaComValor("R6", "O6", "D6", "PRL-5", 600)] }),
    ],
    "semana"
  );
  assert.deepEqual(
    semanal.map((p) => [p.chave, p.rotulo, p.total]),
    [
      ["2026-12-14", "14/12", 300],
      ["2026-12-21", "21/12", 600],
    ]
  );
});

test("rankingRotasValores agrega valor por rota, ordena por R$ e ignora rotas sem valor", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaComValor("Rota A", "ORIGEM A", "DESTINO A", "PRL-1", 500),
        rotaComValor("Rota B", "ORIGEM B", "DESTINO B", "PRL-1", 1500, "email"),
      ],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-11T10:00:00Z", {
      rotas: [
        rotaComValor("Rota A", "ORIGEM A", "DESTINO A", "PRL-2", 250),
        rotaComValor("Rota C", "ORIGEM C", "DESTINO C", "PRL-2", null),
      ],
    }),
  ];

  const ranking = core.rankingRotasValores(docs, 8);

  assert.equal(ranking.length, 2);
  assert.equal(ranking[0].rota, "Rota B");
  assert.equal(ranking[0].valorTotal, 1500);
  assert.equal(ranking[0].rotasComValor, 1);
  assert.equal(ranking[0].total, 1);
  assert.equal(ranking[1].rota, "Rota A");
  assert.equal(ranking[1].valorTotal, 750);
  assert.equal(ranking[1].valorNaoAceito, 250);
  assert.equal(ranking[1].valorAceito, 500);
  assert.equal(ranking[1].rotasComValor, 2);
  assert.equal(ranking[1].total, 2);
  assert.equal(ranking[1].taxaAceite, 0.5);
  assert.deepEqual(core.rankingRotasValores(docs, 1).map((item) => item.rota), ["Rota B"]);
});

test("paraCsv adiciona valor numérico do spot e fonte preservando as colunas atuais", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T13:00:00Z", {
      rotas: [
        { ...rotaComValor("Rota A", "ORIGEM A", "DESTINO A", "PRL-1", 1100, "tabela") },
        { ...rotaComValor("Rota B", "ORIGEM B", "DESTINO B", "PRL-1", 850.5, "email") },
        { ...rotaComValor("Rota C", "ORIGEM C", "DESTINO C", "PRL-1", null) },
      ],
    }),
  ];

  const linhas = core.paraCsv(docs).split("\r\n");

  assert.match(linhas[0], /^PRL,Status,Recebido em \(SP\)/);
  assert.match(
    linhas[0],
    /,Valor do spot \(R\$\),Fonte do valor,Custo motorista \(R\$\),Margem do spot \(R\$\),Margem \(%\),Posição ranking,Status distância,Faixa KM \(km\)$/
  );
  assert.match(linhas[1], /,1100\.00,Faixa de KM,,,,,,$/);
  assert.match(linhas[2], /,850\.50,E-mail,,,,,,$/);
  assert.match(linhas[3], /,,$/);
});

function rotaFinanceira(nome, jira, valor, custo, margem) {
  return {
    ...rotaComValor(nome, "ORIGEM", "DESTINO", jira, valor),
    custo_motorista: custo,
    margem_spot: margem,
    margem_spot_percentual:
      valor != null && valor > 0 && margem != null ? (margem / valor) * 100 : null,
  };
}

test("custoRota e margemRota aceitam números e strings e rejeitam inválidos", () => {
  assert.equal(core.custoRota({ custo_motorista: 800 }), 800);
  assert.equal(core.custoRota({ custo_motorista: "800.5" }), 800.5);
  assert.equal(core.custoRota({ custo_motorista: null }), null);
  assert.equal(core.custoRota({ custo_motorista: "" }), null);
  assert.equal(core.custoRota({ custo_motorista: "abc" }), null);
  assert.equal(core.custoRota({ custo_motorista: true }), null);
  assert.equal(core.custoRota(null), null);

  assert.equal(core.margemRota({ margem_spot: -200 }), -200);
  assert.equal(core.margemRota({ margem_spot: 0 }), 0);
  assert.equal(core.margemRota({ margem_spot: "-300.5" }), -300.5);
  assert.equal(core.margemRota({ margem_spot: "" }), null);
  assert.equal(core.margemRota({ margem_spot: "abc" }), null);
  assert.equal(core.margemRota({ margem_spot: false }), null);
  assert.equal(core.margemRota({}), null);
});

test("contarMargensNegativas conta apenas rotas com margem menor que zero", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-1", 300, 500, -200),
        rotaFinanceira("R2", "PRL-1", 100, 80, 20),
        rotaFinanceira("R3", "PRL-1", 100, 100, 0),
        rotaFinanceira("R4", "PRL-1", 100, null, null),
      ],
    }),
    doc("PRL-2", "aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaFinanceira("R5", "PRL-2", 100, 250, -150)],
    }),
  ];

  assert.equal(core.contarMargensNegativas(docs), 2);
  assert.equal(core.contarMargensNegativas([]), 0);
});

test("resumirValores agrega custo, margem, receita com margem e percentual", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-1", 1000, 800, 200),
        rotaFinanceira("R2", "PRL-1", 500, null, null),
        rotaFinanceira("R3", "PRL-1", null, null, null),
      ],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaFinanceira("R4", "PRL-2", 600, 500, 100)],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-12T10:00:00Z", {
      rotas: [rotaFinanceira("R5", "PRL-3", 400, 300, 100)],
    }),
  ];

  const resumo = core.resumirValores(docs);

  assert.equal(resumo.totalRotas, 5);
  assert.equal(resumo.rotasComValor, 4);
  assert.equal(resumo.rotasComMargem, 3);
  assert.equal(resumo.valorTotal, 2500);
  assert.equal(resumo.valorAceito, 1500);
  assert.equal(resumo.valorNaoAceito, 600);
  assert.equal(resumo.valorAguardando, 400);
  assert.equal(resumo.cobertura, 0.8);
  assert.equal(resumo.mediaPorSpot, 625);
  assert.equal(resumo.custoTotal, 1600);
  assert.equal(resumo.custoAceito, 800);
  assert.equal(resumo.custoNaoAceito, 500);
  assert.equal(resumo.custoAguardando, 300);
  assert.equal(resumo.margemTotal, 400);
  assert.equal(resumo.margemAceita, 200);
  assert.equal(resumo.margemNaoAceita, 100);
  assert.equal(resumo.margemAguardando, 100);
  assert.equal(resumo.receitaComMargem, 2000);
  assert.equal(resumo.margemPercentual, 20);
  assert.equal(resumo.mediaMargemPorSpot, 133.33);

  assert.deepEqual(core.resumirValores([]), {
    totalRotas: 0,
    rotasComValor: 0,
    valorTotal: 0,
    valorAceito: 0,
    valorNaoAceito: 0,
    valorAguardando: 0,
    cobertura: null,
    mediaPorSpot: null,
    custoTotal: 0,
    custoAceito: 0,
    custoNaoAceito: 0,
    custoAguardando: 0,
    margemTotal: 0,
    margemAceita: 0,
    margemNaoAceita: 0,
    margemAguardando: 0,
    receitaComMargem: 0,
    margemPercentual: null,
    rotasComMargem: 0,
    mediaMargemPorSpot: null,
  });
});

test("resumirValores mantém margem negativa nos totais e percentuais", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-1", 300, 500, -200),
        rotaFinanceira("R2", "PRL-1", 100, 80, 20),
      ],
    }),
  ];

  const resumo = core.resumirValores(docs);

  assert.equal(resumo.margemTotal, -180);
  assert.equal(resumo.margemNaoAceita, -180);
  assert.equal(resumo.receitaComMargem, 400);
  assert.equal(resumo.margemPercentual, -45);
  assert.equal(resumo.mediaMargemPorSpot, -90);
  assert.equal(core.contarMargensNegativas(docs), 1);
});

test("agruparSerieMetrica agrega pedidos, receita, custo e margem por data de SP", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-16T12:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-17T12:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-2", 1000, 800, 200),
        rotaFinanceira("R2", "PRL-2", 500, null, null),
      ],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-17T15:00:00Z", {
      rotas: [rotaFinanceira("R3", "PRL-3", 400, 300, 100)],
    }),
  ];

  assert.deepEqual(core.agruparSerieMetrica(docs, "dia", "pedidos"), [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 1, naoAceito: 0, aguardando: 0, total: 1 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 0, naoAceito: 1, aguardando: 1, total: 2 },
  ]);

  assert.deepEqual(core.agruparSerieMetrica(docs, "dia", "receita"), [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 0, naoAceito: 0, aguardando: 0, total: 0 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 0, naoAceito: 1500, aguardando: 400, total: 1900 },
  ]);

  assert.deepEqual(core.agruparSerieMetrica(docs, "dia", "custo"), [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 0, naoAceito: 0, aguardando: 0, total: 0 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 0, naoAceito: 800, aguardando: 300, total: 1100 },
  ]);

  assert.deepEqual(core.agruparSerieMetrica(docs, "dia", "margem"), [
    { chave: "2026-12-16", rotulo: "16/12", aceito: 0, naoAceito: 0, aguardando: 0, total: 0 },
    { chave: "2026-12-17", rotulo: "17/12", aceito: 0, naoAceito: 200, aguardando: 100, total: 300 },
  ]);
});

test("agruparSerieMetrica semanal e métrica desconhecida caem em pedidos e semana SP", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-14T15:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-21T03:30:00Z"),
  ];

  assert.deepEqual(
    core.agruparSerieMetrica(docs, "semana", "desconhecida").map((p) => [p.chave, p.total]),
    [
      ["2026-12-14", 1],
      ["2026-12-21", 1],
    ]
  );
});

test("distribuicaoStatus agrega pedidos e valores financeiros por status", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-16T12:00:00Z"),
    doc("PRL-2", "nao_aceito", "2026-12-17T12:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-2", 1000, 800, 200),
        rotaFinanceira("R2", "PRL-2", 500, null, null),
      ],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-17T15:00:00Z", {
      rotas: [rotaFinanceira("R3", "PRL-3", 400, 300, 100)],
    }),
  ];

  assert.deepEqual(core.distribuicaoStatus(docs), {
    total: 3,
    valores: { aceito: 1, nao_aceito: 1, aguardando_resposta: 1 },
  });
  assert.deepEqual(core.distribuicaoStatus(docs, "receita"), {
    total: 1900,
    valores: { aceito: 0, nao_aceito: 1500, aguardando_resposta: 400 },
  });
  assert.deepEqual(core.distribuicaoStatus(docs, "custo"), {
    total: 1100,
    valores: { aceito: 0, nao_aceito: 800, aguardando_resposta: 300 },
  });
  assert.deepEqual(core.distribuicaoStatus(docs, "margem"), {
    total: 300,
    valores: { aceito: 0, nao_aceito: 200, aguardando_resposta: 100 },
  });
  assert.deepEqual(core.distribuicaoStatus([], "margem"), {
    total: 0,
    valores: { aceito: 0, nao_aceito: 0, aguardando_resposta: 0 },
  });
});

test("margem negativa fica fora das séries e distribuições de margem", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-18T12:00:00Z", {
      rotas: [
        rotaFinanceira("R1", "PRL-1", 300, 500, -200),
        rotaFinanceira("R2", "PRL-1", 100, 80, 20),
      ],
    }),
  ];

  assert.deepEqual(core.agruparSerieMetrica(docs, "dia", "margem"), [
    { chave: "2026-12-18", rotulo: "18/12", aceito: 0, naoAceito: 20, aguardando: 0, total: 20 },
  ]);
  assert.equal(core.agruparSerieMetrica(docs, "dia", "margem").length, 1);
  assert.deepEqual(core.distribuicaoStatus(docs, "margem"), {
    total: 20,
    valores: { aceito: 0, nao_aceito: 20, aguardando_resposta: 0 },
  });
  assert.deepEqual(core.distribuicaoStatus(docs, "pedidos"), {
    total: 1,
    valores: { aceito: 0, nao_aceito: 1, aguardando_resposta: 0 },
  });
});

function rotaOportunidade(origem, perfil, veiculoTabela, valor, custo, margem) {
  return {
    ...rota("R", origem, "DESTINO", "PRL"),
    perfil_veiculo: perfil,
    veiculo_tabela: veiculoTabela,
    valor_spot: valor,
    custo_motorista: custo,
    margem_spot: margem,
  };
}

function docsOportunidadesBase() {
  return [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaOportunidade("SOC - SP25", "TRUCK", "Truck", 1000, 800, 200),
        rotaOportunidade("SOC - SP25", "TRUCK", "Truck", 500, 400, 100),
      ],
    }),
    doc("PRL-2", "aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaOportunidade("SOC-SP25", "Truck", "Truck", 300, 200, 100)],
    }),
    doc("PRL-3", "nao_aceito", "2026-12-12T10:00:00Z", {
      rotas: [
        rotaOportunidade("SOC SP33", "CARRETA - EXPRESSA", "Carreta (Rota Expressa)", 700, 600, 100),
      ],
    }),
    doc("PRL-4", "aguardando_resposta", "2026-12-13T10:00:00Z", {
      rotas: [rotaOportunidade("SOC SP33", "TRUCK", null, 400, null, null)],
    }),
  ];
}

test("chaveOrigem e chaveVeiculo normalizam grafias e aliases expressos", () => {
  assert.equal(core.chaveOrigem("SOC - SP25"), "socsp25");
  assert.equal(core.chaveOrigem("SOC-SP25"), "socsp25");
  assert.equal(core.chaveOrigem("Soc São Paulo"), "socsaopaulo");
  assert.equal(core.chaveOrigem(""), "");
  assert.equal(core.chaveOrigem(null), "");

  assert.equal(core.chaveVeiculo("CARRETA - EXPRESSA"), "carretarotaexpressa");
  assert.equal(core.chaveVeiculo("Carreta (Rota Expressa)"), "carretarotaexpressa");
  assert.equal(core.chaveVeiculo("TRUCK - EXPRESSA"), "truckrotaexpressa");
  assert.equal(core.chaveVeiculo("Carreta"), "carreta");
  assert.notEqual(core.chaveVeiculo("CARRETA"), core.chaveVeiculo("CARRETA - EXPRESSA"));
});

test("rankingOportunidades por origem e veículo ignora grupos sem margem e ordena por margem recusada", () => {
  const docs = docsOportunidadesBase();

  const ranking = core.rankingOportunidades(docs, "origem_veiculo");

  assert.equal(ranking.length, 2);
  assert.deepEqual(ranking[0], {
    chave: "socsp25|truck",
    rotulo: "SOC - SP25",
    subrotulo: "Truck",
    origemChave: "socsp25",
    origemRotulo: "SOC - SP25",
    veiculoChave: "truck",
    veiculoRotulo: "Truck",
    pedidos: 3,
    aceitos: 1,
    naoAceitos: 2,
    aguardando: 0,
    taxaAceite: 1 / 3,
    rotasComValor: 3,
    rotasComMargem: 3,
    receitaTotal: 1800,
    receitaRecusada: 1500,
    custoTotal: 1400,
    custoRecusado: 1200,
    margemTotal: 400,
    margemRecusada: 300,
    ticketMedio: 600,
    margemMedia: 133.33,
  });
  assert.deepEqual(ranking[1], {
    chave: "socsp33|carretarotaexpressa",
    rotulo: "SOC SP33",
    subrotulo: "Carreta (Rota Expressa)",
    origemChave: "socsp33",
    origemRotulo: "SOC SP33",
    veiculoChave: "carretarotaexpressa",
    veiculoRotulo: "Carreta (Rota Expressa)",
    pedidos: 1,
    aceitos: 0,
    naoAceitos: 1,
    aguardando: 0,
    taxaAceite: 0,
    rotasComValor: 1,
    rotasComMargem: 1,
    receitaTotal: 700,
    receitaRecusada: 700,
    custoTotal: 600,
    custoRecusado: 600,
    margemTotal: 100,
    margemRecusada: 100,
    ticketMedio: 700,
    margemMedia: 100,
  });
});

test("rankingOportunidades por veículo agrupa aliases expressos e mantém variantes separadas", () => {
  const ranking = core.rankingOportunidades(docsOportunidadesBase(), "veiculo");

  assert.deepEqual(ranking.map((item) => item.rotulo), ["Truck", "Carreta (Rota Expressa)"]);
  assert.equal(ranking[0].chave, "truck");
  assert.equal(ranking[0].subrotulo, "");
  assert.equal(ranking[0].origemChave, "");
  assert.equal(ranking[0].origemRotulo, "");
  assert.equal(ranking[0].veiculoChave, "truck");
  assert.equal(ranking[0].veiculoRotulo, "Truck");
  assert.equal(ranking[0].pedidos, 4);
  assert.equal(ranking[0].aceitos, 1);
  assert.equal(ranking[0].naoAceitos, 2);
  assert.equal(ranking[0].aguardando, 1);
  assert.equal(ranking[0].rotasComValor, 4);
  assert.equal(ranking[0].rotasComMargem, 3);
  assert.equal(ranking[0].receitaTotal, 2200);
  assert.equal(ranking[0].receitaRecusada, 1500);
  assert.equal(ranking[0].custoTotal, 1400);
  assert.equal(ranking[0].margemTotal, 400);
  assert.equal(ranking[0].margemRecusada, 300);
  assert.equal(ranking[0].ticketMedio, 550);
  assert.equal(ranking[0].margemMedia, 133.33);

  assert.equal(ranking[1].chave, "carretarotaexpressa");
  assert.equal(ranking[1].pedidos, 1);
  assert.equal(ranking[1].margemRecusada, 100);
});

test("rankingOportunidades por origem usa denominadores de rotas com valor e margem", () => {
  const ranking = core.rankingOportunidades(docsOportunidadesBase(), "origem");

  assert.deepEqual(ranking.map((item) => item.rotulo), ["SOC - SP25", "SOC SP33"]);
  assert.equal(ranking[0].chave, "socsp25");
  assert.equal(ranking[0].subrotulo, "");
  assert.equal(ranking[0].origemChave, "socsp25");
  assert.equal(ranking[0].veiculoChave, "");
  assert.equal(ranking[0].receitaTotal, 1800);
  assert.equal(ranking[0].margemMedia, 133.33);

  assert.equal(ranking[1].chave, "socsp33");
  assert.equal(ranking[1].pedidos, 2);
  assert.equal(ranking[1].aceitos, 0);
  assert.equal(ranking[1].naoAceitos, 1);
  assert.equal(ranking[1].aguardando, 1);
  assert.equal(ranking[1].taxaAceite, 0);
  assert.equal(ranking[1].rotasComValor, 2);
  assert.equal(ranking[1].rotasComMargem, 1);
  assert.equal(ranking[1].receitaTotal, 1100);
  assert.equal(ranking[1].receitaRecusada, 700);
  assert.equal(ranking[1].custoTotal, 600);
  assert.equal(ranking[1].custoRecusado, 600);
  assert.equal(ranking[1].margemTotal, 100);
  assert.equal(ranking[1].margemRecusada, 100);
  assert.equal(ranking[1].ticketMedio, 550);
  assert.equal(ranking[1].margemMedia, 100);
});

test("rankingOportunidades inclui grupo com margem negativa e ordena depois dos positivos", () => {
  const docs = [
    ...docsOportunidadesBase(),
    doc("PRL-5", "nao_aceito", "2026-12-14T10:00:00Z", {
      rotas: [rotaOportunidade("NEG", "TRUCK", "Truck", 300, 350, -50)],
    }),
  ];

  const ranking = core.rankingOportunidades(docs, "origem_veiculo");

  assert.deepEqual(
    ranking.map((item) => item.chave),
    ["socsp25|truck", "socsp33|carretarotaexpressa", "neg|truck"]
  );
  assert.equal(ranking[2].margemTotal, -50);
  assert.equal(ranking[2].margemRecusada, -50);
  assert.equal(ranking[2].margemMedia, -50);
});

test("rankingOportunidades desempata por margem total e depois por rótulo pt-BR", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaOportunidade("Zulu", "TRUCK", "Truck", 100, 80, 20),
        rotaOportunidade("Alfa", "TRUCK", "Truck", 100, 80, 20),
        rotaOportunidade("Beta", "TRUCK", "Truck", 100, 80, 20),
      ],
    }),
    doc("PRL-2", "aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaOportunidade("Zulu", "TRUCK", "Truck", 100, 70, 30)],
    }),
  ];

  const ranking = core.rankingOportunidades(docs, "origem", 5);

  assert.deepEqual(ranking.map((item) => item.rotulo), ["Zulu", "Alfa", "Beta"]);
  assert.equal(ranking[0].margemTotal, 50);
  assert.equal(ranking[1].margemTotal, 20);
});

test("rankingOportunidades respeita limite padrão 8, dimensão desconhecida e rótulo de veículo sem tabela", () => {
  const rotas = [];
  for (let i = 0; i < 9; i += 1) {
    rotas.push(rotaOportunidade(`ORIGEM ${i}`, "", "", 100 - i, 50, 50 - i));
  }
  const docs = [doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", { rotas })];

  assert.equal(core.rankingOportunidades(docs, "origem", 1).length, 1);
  assert.equal(core.rankingOportunidades(docs, "origem", 0).length, 8);
  assert.equal(core.rankingOportunidades(docs, "origem").length, 8);

  const base = docsOportunidadesBase();
  assert.deepEqual(
    core.rankingOportunidades(base, "invalida", 5),
    core.rankingOportunidades(base, "origem_veiculo", 5)
  );

  const semTabela = core.rankingOportunidades(
    [
      doc("PRL-9", "nao_aceito", "2026-12-10T10:00:00Z", {
        rotas: [rotaOportunidade("ORIGEM", "Carreta", "", 900, 700, 200)],
      }),
    ],
    "veiculo"
  );
  assert.equal(semTabela[0].rotulo, "Carreta");
  assert.equal(semTabela[0].veiculoChave, "carreta");
});

function rotaOrigemVeiculo(origem, perfil, overrides = {}) {
  return {
    ...rota("R", origem, "DESTINO", "PRL"),
    perfil_veiculo: perfil,
    ...overrides,
  };
}

test("filtrarPedidos aplica origem e veículo normalizados por rota", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [rotaOrigemVeiculo("SOC - SP25", "TRUCK")],
    }),
    doc("PRL-2", "aceito", "2026-12-11T10:00:00Z", {
      rotas: [rotaOrigemVeiculo("SOC-SP25", "Truck")],
    }),
    doc("PRL-3", "nao_aceito", "2026-12-12T10:00:00Z", {
      rotas: [rotaOrigemVeiculo("SOC SP33", "Carreta (Rota Expressa)")],
    }),
    doc("PRL-4", "aguardando_resposta", "2026-12-13T10:00:00Z", {
      rotas: [rotaOrigemVeiculo("SOC SP33", "CARRETA")],
    }),
  ];

  assert.deepEqual(
    core.filtrarPedidos(docs, { origem: "socsp25", veiculo: "truck" }).map((d) => d.prl),
    ["PRL-1", "PRL-2"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { origem: "socsp25" }).map((d) => d.prl),
    ["PRL-1", "PRL-2"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { veiculo: "truck" }).map((d) => d.prl),
    ["PRL-1", "PRL-2"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { veiculo: "CARRETA - EXPRESSA" }).map((d) => d.prl),
    ["PRL-3"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { origem: "socsp33", veiculo: "carreta" }).map((d) => d.prl),
    ["PRL-4"]
  );
  assert.deepEqual(
    core.filtrarPedidos(docs, { origem: "socsp25", status: "aceito" }).map((d) => d.prl),
    ["PRL-2"]
  );
  assert.equal(core.filtrarPedidos(docs, {}).length, 4);
  assert.equal(core.filtrarPedidos(docs, { origem: "   ", veiculo: "" }).length, 4);
});

test("filtrarPedidos exige que a mesma rota case origem e veículo e preserva todas as rotas", () => {
  const multi = doc("PRL-10", "nao_aceito", "2026-12-10T10:00:00Z", {
    rotas: [
      rotaOrigemVeiculo("X", "TRUCK", { valor_spot: 100 }),
      rotaOrigemVeiculo("Y", "CARRETA", { valor_spot: 200 }),
    ],
  });

  assert.deepEqual(core.filtrarPedidos([multi], { origem: "X", veiculo: "carreta" }), []);

  const casou = core.filtrarPedidos([multi], { origem: "X", veiculo: "truck" });

  assert.equal(casou.length, 1);
  assert.equal(casou[0].rotas.length, 2);
  assert.equal(core.valorPedido(casou[0]).total, 300);
});

test("opcoesFiltro agrupa variações por chave, usa rótulos preferenciais e ordena por rótulo", () => {
  const docs = [
    doc("PRL-1", "nao_aceito", "2026-12-10T10:00:00Z", {
      rotas: [
        rotaOrigemVeiculo("Origem - Alfa", "TRUCK", { veiculo_tabela: "Truck" }),
        rotaOrigemVeiculo("Origem - Alfa", "TRUCK", { veiculo_tabela: "Truck" }),
      ],
    }),
    doc("PRL-2", "aceito", "2026-12-11T10:00:00Z", {
      rotas: [
        rotaOrigemVeiculo("Origem-Alfa", "Truck", { veiculo_tabela: "Truck" }),
        rotaOrigemVeiculo("Origem Zulu", "CARRETA - EXPRESSA", {
          veiculo_tabela: "Carreta (Rota Expressa)",
        }),
      ],
    }),
    doc("PRL-3", "nao_aceito", "2026-12-12T10:00:00Z", {
      rotas: [
        rotaOrigemVeiculo("Origem Zulu", "BITREM", { veiculo_tabela: null }),
        rotaOrigemVeiculo("", ""),
      ],
    }),
  ];

  assert.deepEqual(core.opcoesFiltro(docs), {
    veiculos: [
      { chave: "bitrem", rotulo: "BITREM" },
      { chave: "carretarotaexpressa", rotulo: "Carreta (Rota Expressa)" },
      { chave: "truck", rotulo: "Truck" },
    ],
    origens: [
      { chave: "origemalfa", rotulo: "Origem - Alfa" },
      { chave: "origemzulu", rotulo: "Origem Zulu" },
    ],
  });
  assert.deepEqual(core.opcoesFiltro([]), { veiculos: [], origens: [] });
});

test("paraCsv acrescenta custo, margem, percentual, ranking, status e faixa formatados", () => {
  const docs = [
    doc("PRL-1", "aceito", "2026-12-10T13:00:00Z", {
      rotas: [
        {
          ...rotaComValor("R1", "O1", "D1", "PRL-1", 1100, "tabela"),
          custo_motorista: 800,
          margem_spot: 300,
          margem_spot_percentual: 27.27,
          posicao_ranking: "Target SPOT",
          status_distancia: "Curta distância",
          faixa_km_inicio: 0,
          faixa_km_fim: 50,
        },
      ],
    }),
    doc("PRL-2", "nao_aceito", "2026-12-11T13:00:00Z", {
      rotas: [
        {
          ...rotaComValor("R2", "O2", "D2", "PRL-2", 200, "email"),
          custo_motorista: 300,
          margem_spot: -100,
          margem_spot_percentual: -50,
          posicao_ranking: "3º Ranking",
          status_distancia: "Média distância",
          faixa_km_inicio: 151,
          faixa_km_fim: 200,
        },
      ],
    }),
    doc("PRL-3", "aguardando_resposta", "2026-12-12T13:00:00Z", {
      rotas: [{ ...rotaComValor("R3", "O3", "D3", "PRL-3", 850.5, "email") }],
    }),
    doc("PRL-4", "nao_aceito", "2026-12-13T13:00:00Z", {
      rotas: [
        {
          ...rotaComValor("R4", "O4", "D4", "PRL-4", null),
          valor_spot_fonte: null,
          valor_spot_status: "sem_correspondencia",
        },
      ],
    }),
  ];

  const linhas = core.paraCsv(docs).split("\r\n");

  assert.equal(linhas.length, 5);
  assert.equal(linhas[0].split(",").length, 23);
  assert.match(
    linhas[0],
    /,Valor do spot \(R\$\),Fonte do valor,Custo motorista \(R\$\),Margem do spot \(R\$\),Margem \(%\),Posição ranking,Status distância,Faixa KM \(km\)$/
  );

  const completa = linhas[1].split(",");
  assert.equal(completa.length, 23);
  assert.deepEqual(completa.slice(15), [
    "1100.00",
    "Faixa de KM",
    "800.00",
    "300.00",
    "27.27",
    "Target SPOT",
    "Curta distância",
    "0-50",
  ]);

  const negativa = linhas[2].split(",");
  assert.deepEqual(negativa.slice(15), [
    "200.00",
    "E-mail",
    "300.00",
    "-100.00",
    "-50.00",
    "3º Ranking",
    "Média distância",
    "151-200",
  ]);

  const soEmail = linhas[3].split(",");
  assert.deepEqual(soEmail.slice(15), [
    "850.50",
    "E-mail",
    "",
    "",
    "",
    "",
    "",
    "",
  ]);

  const semDados = linhas[4].split(",");
  assert.equal(semDados.length, 23);
  assert.deepEqual(semDados.slice(15), Array(8).fill(""));
});
