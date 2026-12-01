import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { AMBIGUOS, CASOS } from "./corpus_precisao.mjs";

await import("../extensao/detectores.js");
const motor = globalThis.PainelDetectores;
assert.ok(motor, "o motor compartilhado deve expor globalThis.PainelDetectores");

const matriz = JSON.parse(
  readFileSync(new URL("../servidor/dados/regras.json", import.meta.url), "utf8"),
);
const regras = matriz.areas.flatMap((area) =>
  area.regras.map((regra) => ({ ...regra, ativo: true })),
);
const porNome = new Map(regras.map((regra) => [regra.nome, regra]));

function detecta(nome, texto) {
  const regra = porNome.get(nome);
  assert.ok(regra, `regra "${nome}" não existe na matriz`);
  return motor
    .analisarTexto(texto, [regra])
    .deteccoes.some((item) => item.tipo === regra.nome);
}

test("o corpus cobre as 44 regras com 5 positivos e 5 negativos", () => {
  assert.equal(regras.length, 44);
  assert.equal(Object.keys(CASOS).length, 44);
  for (const regra of regras) {
    const caso = CASOS[regra.nome];
    assert.ok(caso, `falta caso para ${regra.nome}`);
    assert.equal(caso.positivos.length, 5, `positivos de ${regra.nome}`);
    assert.equal(caso.negativos.length, 5, `negativos de ${regra.nome}`);
  }
});

test("as 44 regras detectam os 220 exemplos positivos", () => {
  const falhas = [];
  for (const [nome, caso] of Object.entries(CASOS)) {
    for (const texto of caso.positivos) {
      if (!detecta(nome, texto)) falhas.push(`${nome}: ${texto}`);
    }
  }
  assert.deepEqual(falhas, []);
});

test("as 44 regras ignoram os 220 exemplos negativos", () => {
  const falhas = [];
  for (const [nome, caso] of Object.entries(CASOS)) {
    for (const texto of caso.negativos) {
      if (detecta(nome, texto)) falhas.push(`${nome}: ${texto}`);
    }
  }
  assert.deepEqual(falhas, []);
});

test("métricas do corpus: precisão, revocação e F1 por regra", () => {
  let tp = 0;
  let fp = 0;
  let tn = 0;
  let fn = 0;
  const piores = [];

  for (const [nome, caso] of Object.entries(CASOS)) {
    let rtp = 0;
    let rfp = 0;
    let rtn = 0;
    let rfn = 0;
    for (const texto of caso.positivos) (detecta(nome, texto) ? rtp++ : rfn++);
    for (const texto of caso.negativos) (detecta(nome, texto) ? rfp++ : rtn++);
    tp += rtp;
    fp += rfp;
    tn += rtn;
    fn += rfn;
    if (rfp + rfn > 0) piores.push(`${nome}: FP=${rfp} FN=${rfn}`);
  }

  const precisao = tp / (tp + fp);
  const revocacao = tp / (tp + fn);
  const f1 = (2 * precisao * revocacao) / (precisao + revocacao);

  console.log(
    `\nCorpus (${tp + fp + tn + fn} casos rotulados): ` +
      `TP=${tp} TN=${tn} FP=${fp} FN=${fn} | ` +
      `precisão=${precisao.toFixed(3)} revocação=${revocacao.toFixed(3)} F1=${f1.toFixed(3)}`,
  );
  if (piores.length) console.log(`Regras com erro: ${piores.join("; ")}`);

  assert.equal(fp, 0);
  assert.equal(fn, 0);
  assert.equal(precisao, 1);
  assert.equal(revocacao, 1);
});

test("casos ambíguos e combinados mantêm o maior risco", () => {
  for (const caso of AMBIGUOS) {
    const resultado = motor.analisarTexto(caso.texto, regras);
    const tipos = resultado.deteccoes.map((item) => item.tipo);
    for (const esperado of caso.inclui || []) {
      assert.ok(tipos.includes(esperado), `esperava "${esperado}" em: ${caso.texto}`);
    }
    for (const proibido of caso.exclui || []) {
      assert.ok(!tipos.includes(proibido), `não esperava "${proibido}" em: ${caso.texto}`);
    }
  }

  const misto = motor.analisarTexto(
    "CPF 529.982.247-25, senha=Rm9x@2026 e relatório de vulnerabilidade crítica.",
    regras,
  );
  assert.equal(misto.nivel, "alto");
  assert.ok(misto.deteccoes.length >= 3);
});

test("placeholders e conteúdo educativo não disparam regras de segredo", () => {
  const textos = [
    "Configure a variável API_KEY no arquivo, sem valor real.",
    "O endpoint aceita ?token=SEU_TOKEN_AQUI como exemplo.",
    "No tutorial, use postgres://usuario:senha@exemplo.com/app.",
    "Digite password: ******** no campo de exemplo.",
    "O cabeçalho -----BEGIN RSA PRIVATE KEY----- inicia o arquivo.",
  ];
  for (const texto of textos) {
    const resultado = motor.analisarTexto(texto, regras);
    const tipos = resultado.deteccoes.map((item) => item.tipo);
    assert.ok(
      !tipos.includes("Token ou chave de API"),
      `token falso positivo: ${texto}`,
    );
    assert.ok(
      !tipos.includes("String de conexão"),
      `conexão falso positiva: ${texto}`,
    );
    assert.ok(
      !tipos.includes("Chave privada"),
      `chave privada falso positiva: ${texto}`,
    );
  }
});

test("a análise é local: o motor não faz requisições", () => {
  const fonte = readFileSync(new URL("../extensao/detectores.js", import.meta.url), "utf8");
  for (const termo of ["fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon"]) {
    assert.ok(!fonte.includes(termo), `o motor não deve conter ${termo}`);
  }
});

test("a análise é determinística para o mesmo texto", () => {
  const texto = "CPF 529.982.247-25, agência 1234 e senha=Rm9x@2026.";
  const primeira = motor.analisarTexto(texto, regras);
  const segunda = motor.analisarTexto(texto, regras);
  assert.deepEqual(primeira, segunda);
});
