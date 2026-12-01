/**
 * Avalia precisão/revocação/F1 do motor contra o corpus rotulado.
 *
 * Uso:
 *   node scripts/avaliar_precisao.mjs [motor.js] [regras.json]
 *
 * Sem argumentos, usa o motor e a matriz atuais. Para a linha de base, aponte
 * para versões anteriores exportadas com `git show`.
 */
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

import { CASOS } from "../tests/corpus_precisao.mjs";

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

function detecta(nome, texto) {
  const regra = porNome.get(nome);
  if (!regra) throw new Error(`regra ausente na matriz: ${nome}`);
  return motor.analisarTexto(texto, [regra]).deteccoes.some((item) => item.tipo === nome);
}

let tp = 0;
let fp = 0;
let tn = 0;
let fn = 0;
const detalhes = [];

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
  if (rfp || rfn) {
    const p = rtp / (rtp + rfp);
    const r = rtp / (rtp + rfn);
    detalhes.push({
      regra: nome,
      tp: rtp,
      fp: rfp,
      tn: rtn,
      fn: rfn,
      precisao: Number.isFinite(p) ? p : 0,
      revocacao: Number.isFinite(r) ? r : 0,
    });
  }
}

const precisao = tp / (tp + fp);
const revocacao = tp / (tp + fn);
const f1 = (2 * precisao * revocacao) / (precisao + revocacao);

console.log(`motor: ${motorCaminho}`);
console.log(`regras: ${regrasCaminho}`);
console.log(`casos: ${tp + fp + tn + fn} (${tp + fn} positivos, ${tn + fp} negativos)`);
console.log(
  `TP=${tp} TN=${tn} FP=${fp} FN=${fn} | precisão=${precisao.toFixed(3)} ` +
    `revocação=${revocacao.toFixed(3)} F1=${f1.toFixed(3)}`,
);
if (detalhes.length) {
  console.table(detalhes);
} else {
  console.log("nenhuma regra com erro no corpus.");
}
