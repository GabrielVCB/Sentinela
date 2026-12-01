import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CASOS_REVISAO2 } from "./corpus_revisao2.mjs";

await import("../extensao/detectores.js");
const motor = globalThis.PainelDetectores;
assert.ok(motor, "o motor compartilhado deve expor globalThis.PainelDetectores");

const matriz = JSON.parse(
  readFileSync(new URL("../servidor/dados/regras.json", import.meta.url), "utf8"),
);
const publica = JSON.parse(
  readFileSync(new URL("../servidor/dados/regras-publicas.json", import.meta.url), "utf8"),
);
const regras = matriz.areas.flatMap((area) =>
  area.regras.map((regra) => ({ ...regra, ativo: true })),
);
const porNome = new Map(regras.map((regra) => [regra.nome, regra]));

function detecta(nome, texto) {
  const regra = porNome.get(nome);
  assert.ok(regra, `regra "${nome}" não existe na matriz`);
  return motor.analisarTexto(texto, [regra]).deteccoes.some((item) => item.tipo === nome);
}

test("perguntas conceituais não acionam as regras genéricas", () => {
  const falhas = CASOS_REVISAO2.conceituais.filter((caso) =>
    detecta(caso.regra, caso.texto),
  );
  assert.deepEqual(
    falhas.map((caso) => `${caso.regra}: ${caso.texto}`),
    [],
  );
});

test("dados sensíveis sem rótulo explícito continuam detectados", () => {
  const falhas = CASOS_REVISAO2.sensiveis.filter(
    (caso) => !detecta(caso.regra, caso.texto),
  );
  assert.deepEqual(
    falhas.map((caso) => `${caso.regra}: ${caso.texto}`),
    [],
  );
});

test("a janela contextual não cruza frases com assuntos diferentes", () => {
  const falhas = CASOS_REVISAO2.delimitacao.filter((caso) =>
    detecta(caso.regra, caso.texto),
  );
  assert.deepEqual(
    falhas.map((caso) => `${caso.regra}: ${caso.texto}`),
    [],
  );
});

test("texto de PDF/OCR com quebras, tabulações e hifenização é reconhecido", () => {
  const falhas = CASOS_REVISAO2.formatacao.filter(
    (caso) => !detecta(caso.regra, caso.texto),
  );
  assert.deepEqual(
    falhas.map((caso) => `${caso.regra}: ${caso.texto}`),
    [],
  );
});

test("placeholders e formatos inválidos continuam ignorados", () => {
  const falhas = CASOS_REVISAO2.negativos.filter((caso) =>
    detecta(caso.regra, caso.texto),
  );
  assert.deepEqual(
    falhas.map((caso) => `${caso.regra}: ${caso.texto}`),
    [],
  );
});

test("os riscos revisados são aplicados na detecção", () => {
  for (const caso of CASOS_REVISAO2.riscos) {
    const resultado = motor.analisarTexto(caso.texto, [porNome.get(caso.regra)]);
    const deteccao = resultado.deteccoes.find((item) => item.tipo === caso.regra);
    assert.ok(deteccao, `não detectou ${caso.regra}: ${caso.texto}`);
    assert.equal(deteccao.risco, caso.risco, `${caso.regra}: ${caso.texto}`);
  }
});

test("endereço interno isolado é médio e sobe para alto perto de credenciais", () => {
  const isolado = motor.analisarTexto("O serviço roda em 10.0.4.12.", regras);
  const ipIsolado = isolado.deteccoes.find(
    (item) => item.tipo === "Endereço de servidor interno",
  );
  assert.equal(ipIsolado.risco, "medio");
  assert.equal(isolado.nivel, "medio");

  const comCredencial = motor.analisarTexto(
    "O serviço roda em 10.0.4.12 com senha Rm9x@2026.",
    regras,
  );
  const ipComCredencial = comCredencial.deteccoes.find(
    (item) => item.tipo === "Endereço de servidor interno",
  );
  assert.equal(ipComCredencial.risco, "alto");
  assert.equal(comCredencial.nivel, "alto");
});

test("normalização de texto extraído não altera o conteúdo original", () => {
  assert.equal(motor.normalizarParaAnalise("conta\nbancária"), "conta bancária");
  assert.equal(motor.normalizarParaAnalise("banca-\nria"), "bancaria");
  assert.equal(motor.normalizarParaAnalise("conta\tbancária"), "conta bancária");
  assert.equal(motor.normalizarParaAnalise("conta\u00A0bancária"), "conta bancária");
  assert.equal(motor.normalizarParaAnalise("conta  bancária"), "conta bancária");
  assert.equal(
    motor.normalizarParaAnalise("AWS_KEY=abc\nAWS_SECRET=def"),
    "AWS_KEY=abc\nAWS_SECRET=def",
  );
  assert.equal(
    motor.normalizarParaAnalise("-----BEGIN RSA PRIVATE KEY-----\nMIIE"),
    "-----BEGIN RSA PRIVATE KEY-----\nMIIE",
  );
  assert.equal(motor.normalizarParaAnalise("1234\n5678"), "1234\n5678");
});

test("matriz pública e catálogo têm os mesmos 44 nomes e riscos", () => {
  const plana = (dados) =>
    dados.areas.flatMap((area) =>
      area.regras.map((regra) => `${regra.nome}=${regra.risco}`),
    );
  assert.equal(plana(matriz).length, 44);
  assert.deepEqual(plana(publica), plana(matriz));
});

test("a demonstração da landing usa os mesmos riscos do catálogo", () => {
  const fonte = readFileSync(
    new URL("../src/pages/Landing.tsx", import.meta.url),
    "utf8",
  );
  const bloco = fonte.slice(
    fonte.indexOf("const REGRAS_DEMO"),
    fonte.indexOf("const AREAS_ORDENADAS"),
  );
  const encontrados = [...bloco.matchAll(/nome:\s*"([^"]+)"[\s\S]*?risco:\s*"([^"]+)"/g)];
  assert.ok(encontrados.length >= 5, "a demonstração deve manter cinco exemplos");
  for (const [, nome, risco] of encontrados) {
    const regra = porNome.get(nome);
    assert.ok(regra, `regra de demonstração ausente no catálogo: ${nome}`);
    assert.equal(risco, regra.risco, `risco divergente na demonstração: ${nome}`);
  }
});

test("as 44 regras continuam distribuídas nas sete categorias", () => {
  const categorias = new Set(regras.map((regra) => regra.categoria));
  assert.equal(regras.length, 44);
  assert.equal(categorias.size, 7);
});
