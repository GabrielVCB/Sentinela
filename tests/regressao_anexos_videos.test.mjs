/**
 * Regressão dos comportamentos observados nas gravações reais.
 *
 * Diferente da bateria padronizada, estes testes olham as TRANSIÇÕES do aviso
 * durante a anexação — não apenas o estado final. Os três primeiros casos
 * reproduziam falhas reais antes da correção:
 *
 * 1. ChatGPT: um "Nenhuma detecção" verde aparecia entre a colagem e o chip.
 * 2. ChatGPT/Claude: o aviso sumia enquanto a ferramenta recriava o compositor,
 *    com o arquivo ainda anexado, e voltava logo depois.
 * 3. Gemini: a miniatura de imagem é servida por URL https; o seletor antigo só
 *    aceitava blob:/data: e a imagem colada nunca era analisada.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  arquivo,
  ate,
  aviso,
  colar,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";
import { CHATGPT, GEMINI } from "./adaptadores.mjs";

after(fecharJanelas);

const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const MINIATURA_HTTPS = "https://lh3.googleusercontent.com/ficticio=w72-h72";

function linhas(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return [];
  return Array.from(host.shadowRoot.querySelectorAll(".anexos .anexo")).map((item) =>
    item.textContent.replace(/\s+/g, " ").trim(),
  );
}

function desenharMiniatura(ad, doc, origem, id) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "72";
  chip.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.id = id || "miniatura";
  imagem.src = origem;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  ad.faixa(doc).appendChild(chip);
  return chip;
}

/** Amostra o texto do aviso a cada 20 ms durante `ms`. */
function amostrar(doc, ms) {
  const estados = [];
  const inicio = Date.now();
  return new Promise((resolver) => {
    const id = setInterval(() => {
      const host = doc.getElementById("sentinela-governanca-host");
      const visivel = Boolean(host) && host.style.display !== "none";
      estados.push({
        t: Date.now() - inicio,
        visivel,
        texto: aviso(doc).replace(/\s+/g, " ").trim(),
      });
      if (Date.now() - inicio >= ms) {
        clearInterval(id);
        resolver(estados);
      }
    }, 20);
  });
}

test("ChatGPT: colar imagem nunca mostra 'Nenhuma detecção' antes do resultado", async () => {
  const { doc, win, eventos } = montarJanela(CHATGPT.host, CHATGPT.html);
  await esperar(180);

  const captura = amostrar(doc, 2600);
  colar(win, CHATGPT.editor(doc), [arquivo(win, "cpf.png", "image/png", "cpf")]);
  await esperar(250);
  desenharMiniatura(CHATGPT, doc, MINIATURA, "colado");
  const estados = await captura;

  const textos = estados.filter((estado) => estado.visivel).map((estado) => estado.texto);
  assert.ok(textos.length > 0, "o aviso precisa aparecer durante a anexação");
  assert.ok(
    !textos.some((texto) => texto.includes("Nenhuma detecção")),
    "colagem pendente não pode ser pintada como composição sem risco: " +
      textos.filter((texto) => texto.includes("Nenhuma detecção"))[0],
  );
  assert.ok(
    textos.some((texto) => texto.includes("Analisando 1 anexo")),
    "o estado pendente precisa ser declarado",
  );

  await ate(() => linhas(doc).some((linha) => /1 tipo/.test(linha)), "a análise precisa concluir", 8000);
  assert.equal(eventos.extracoes.length, 1, "um arquivo anexado, uma única análise");
  assert.ok(aviso(doc).includes("Risco Alto"), "o resultado final precisa permanecer");
});

test("ChatGPT: recriar o compositor não esconde o aviso de um anexo presente", async () => {
  const { doc, win } = montarJanela(CHATGPT.host, CHATGPT.html);
  await esperar(180);

  desenharMiniatura(CHATGPT, doc, MINIATURA, "fixa");
  escolher(win, CHATGPT.arquivo(doc), [arquivo(win, "cpf.png", "image/png", "cpf")]);
  await ate(() => linhas(doc).some((linha) => /1 tipo/.test(linha)), "a imagem precisa ser analisada", 8000);

  const captura = amostrar(doc, 2200);
  const campo = doc.getElementById("prompt-textarea");
  const pai = campo.parentElement;
  campo.remove();
  await esperar(1200);
  pai.appendChild(campo);
  const estados = await captura;

  const escondido = estados.filter((estado) => estado.visivel === false && estado.texto === "");
  assert.equal(
    escondido.length,
    0,
    `o aviso não pode sumir enquanto o chip continua desenhado (sumiu por ${escondido.length} amostras)`,
  );
  assert.ok(aviso(doc).includes("Risco Alto"), "o risco do anexo presente não pode ser perdido");
});

test("Gemini: imagem colada com miniatura https é analisada e sai ao remover", async () => {
  const { doc, win, eventos } = montarJanela(GEMINI.host, GEMINI.html);
  await esperar(180);

  colar(win, GEMINI.editor(doc), [arquivo(win, "cpf.png", "image/png", "cpf")]);
  await esperar(250);
  const chip = desenharMiniatura(GEMINI, doc, MINIATURA_HTTPS, "gemini-https");

  await ate(
    () => linhas(doc).some((linha) => /1 tipo/.test(linha)),
    "a imagem do Gemini precisa entrar na análise",
    8000,
  );
  assert.equal(eventos.extracoes.length, 1, "os bytes colados precisam ser processados uma vez");
  assert.ok(aviso(doc).includes("Risco Alto"), "o risco da imagem precisa aparecer");

  chip.remove();
  Object.defineProperty(GEMINI.arquivo(doc), "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "remover a imagem precisa retirar o risco", 8000);
  await esperar(300);
  assert.ok(!aviso(doc).includes("Risco"), "nenhum risco antigo pode reaparecer");
});

test("Gemini: miniatura https sem bytes é pendência, nunca composição limpa", async () => {
  const html = GEMINI.html;
  const { doc } = montarJanela(GEMINI.host, html, {
    montar: (documento) =>
      desenharMiniatura(GEMINI, documento, MINIATURA_HTTPS, "rascunho-https"),
  });

  await esperar(1500);
  const texto = aviso(doc);
  assert.ok(linhas(doc).length === 1, "a miniatura desenhada é um anexo da composição");
  assert.ok(/lendo/.test(texto), "sem bytes, o estado precisa ser lendo/não verificado: " + texto);
  assert.ok(!texto.includes("Nenhuma detecção"), "não se afirma ausência de risco sem analisar");
});

test("anexo sem representação visual não deixa risco preso após a remoção", async () => {
  const { doc, win, eventos } = montarJanela(CHATGPT.host, CHATGPT.html);
  await esperar(180);

  // O chip nunca é desenhado (a ferramenta não expôs representação alguma).
  escolher(win, CHATGPT.arquivo(doc), [arquivo(win, "cpf.pdf", "application/pdf", "cpf")]);
  await ate(() => eventos.extracoes.length === 1, "o PDF precisa ser analisado", 4000);
  await ate(() => linhas(doc).length === 1, "o anexo precisa aparecer enquanto não há prova de saída", 3000);

  await ate(
    () => linhas(doc).length === 0 && !aviso(doc).includes("Risco"),
    "sem âncora viva, o resultado não pode ficar preso no aviso",
    8000,
  );
});

test("reconciliação repetida sem mudança não reinicia a análise", async () => {
  const { doc, win, eventos } = montarJanela(CHATGPT.host, CHATGPT.html);
  await esperar(180);

  desenharMiniatura(CHATGPT, doc, MINIATURA, "estavel");
  escolher(win, CHATGPT.arquivo(doc), [arquivo(win, "cpf.png", "image/png", "cpf")]);
  await ate(() => linhas(doc).some((linha) => /1 tipo/.test(linha)), "a análise precisa concluir", 8000);

  for (let i = 0; i < 8; i++) {
    doc.body.appendChild(doc.createElement("div"));
    await esperar(300);
  }

  assert.equal(eventos.extracoes.length, 1, "nenhuma nova extração sem mudança na composição");
  assert.ok(aviso(doc).includes("Risco Alto"), "o resultado concluído precisa permanecer estável");
  assert.ok(!aviso(doc).includes("Analisando"), "o aviso não pode voltar ao estado de análise");
});
