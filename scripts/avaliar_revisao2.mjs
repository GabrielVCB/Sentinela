/**
 * Avalia o corpus adicional da revisão 5.1.
 *
 * Uso:
 *   node scripts/avaliar_revisao2.mjs [motor.js] [regras.json]
 *
 * Sem argumentos, usa o motor e a matriz atuais. Para a linha de base, aponte
 * para versões anteriores exportadas com `git show`.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

import { CASOS_REVISAO2 } from "../tests/corpus_revisao2.mjs";

const raiz = resolve(import.meta.dirname, "..");
const motorCaminho = resolve(raiz, process.argv[2] || "extensao/detectores.js");
const regrasCaminho = resolve(raiz, process.argv[3] || "servidor/dados/regras.json");

await import(pathToFileURL(motorCaminho).href);
const motor = globalThis.PainelDetectores;
if (!motor || typeof motor.analisarTexto !== "function") {
  throw new Error(`motor inválido: ${motorCaminho}`);
}

const matriz = JSON.parse(readFileSync(regrasCaminho, "utf8"));
const regras = matriz.areas.flatMap((area) =>
  area.regras.map((regra) => ({ ...regra, ativo: true })),
);
const porNome = new Map(regras.map((regra) => [regra.nome, regra]));

function avaliar(caso) {
  // CNPJ e outros detectores técnicos vivem no motor, não na matriz.
  const regra = porNome.get(caso.regra);
  const resultado = motor.analisarTexto(caso.texto, regra ? [regra] : []);
  const deteccao = resultado.deteccoes.find((item) => item.tipo === caso.regra);
  return deteccao || null;
}

const grupos = [
  ["conceituais", false],
  ["sensiveis", true],
  ["delimitacao", false],
  ["formatacao", true],
  ["negativos", false],
];

let tp = 0;
let fp = 0;
let tn = 0;
let fn = 0;
const erros = [];

for (const [grupo, esperado] of grupos) {
  for (const caso of CASOS_REVISAO2[grupo]) {
    const detectado = Boolean(avaliar(caso));
    if (esperado && detectado) tp += 1;
    else if (esperado && !detectado) {
      fn += 1;
      erros.push(`FN ${grupo} ${caso.regra}: ${caso.texto}`);
    } else if (!esperado && detectado) {
      fp += 1;
      erros.push(`FP ${grupo} ${caso.regra}: ${caso.texto}`);
    } else tn += 1;
  }
}

for (const caso of CASOS_REVISAO2.riscos) {
  const deteccao = avaliar(caso);
  if (!deteccao) {
    fn += 1;
    erros.push(`FN risco ${caso.regra}: ${caso.texto}`);
  } else if (deteccao.risco === caso.risco) {
    tp += 1;
  } else {
    fp += 1;
    erros.push(
      `RISCO ${caso.regra}: esperado ${caso.risco}, obtido ${deteccao.risco} (${caso.texto})`,
    );
  }
}

const precisao = tp / (tp + fp || 1);
const revocacao = tp / (tp + fn || 1);
const f1 = (2 * precisao * revocacao) / (precisao + revocacao || 1);

console.log(
  `Revisão 5.1 (${tp + fp + tn + fn} casos): ` +
    `TP=${tp} TN=${tn} FP=${fp} FN=${fn} | ` +
    `precisão=${precisao.toFixed(3)} revocação=${revocacao.toFixed(3)} F1=${f1.toFixed(3)}`,
);
for (const erro of erros) console.log(`  ${erro}`);
