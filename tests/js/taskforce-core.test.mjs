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
  assert.match(linhas[0], /,Valor do spot \(R\$\),Fonte do valor$/);
  assert.match(linhas[1], /,1100\.00,Faixa de KM$/);
  assert.match(linhas[2], /,850\.50,E-mail$/);
  assert.match(linhas[3], /,,$/);
});
