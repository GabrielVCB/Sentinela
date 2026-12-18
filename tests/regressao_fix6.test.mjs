/**
 * Regressões da rodada 5.0.6-fix6:
 *
 *   I   — ChatGPT: identidade e contagem dos anexos (File original manda);
 *   II  — Gemini: imagem analisada e resultado estável após o carregamento;
 *   III — Gemini: PDF único, ciclo de remoção e reanexação;
 *   IV  — textos extensos: início, meio e fim, sem truncamento;
 *   V   — interface: afastamento de 8 px entre aviso e compositor.
 *
 * Cada teste usa apenas o desenho simulado da ferramenta; a aprovação final
 * depende da validação manual nas páginas reais.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  ate,
  avaliarArquivo,
  diagnostico,
  diagnosticoCompleto,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

function eventosDe(win, nome) {
  return diagnostico(win).filter((item) => item.evento === nome);
}

const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const MINIATURA2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function linhas(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return [];
  return Array.from(host.shadowRoot.querySelectorAll(".anexos .anexo")).map((item) =>
    item.textContent.replace(/\s+/g, " ").trim(),
  );
}

function aviso(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return "";
  return Array.from(host.shadowRoot.querySelectorAll(".conteudo *"))
    .map((elemento) => elemento.textContent)
    .join(" | ");
}

function escolher(win, entrada, arquivos) {
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  entrada.dispatchEvent(new win.Event("change", { bubbles: true, cancelable: true }));
}

/** Canvas disponível para a captura da miniatura (jsdom não tem canvas real). */
function simularCanvas(win) {
  win.HTMLCanvasElement.prototype.getContext = () => ({ drawImage() {} });
  win.HTMLCanvasElement.prototype.toBlob = function (cb) {
    cb(new win.Blob(["bytes-da-miniatura"], { type: "image/png" }));
  };
  Object.defineProperty(win.HTMLImageElement.prototype, "complete", {
    get() {
      return true;
    },
    configurable: true,
  });
  Object.defineProperty(win.HTMLImageElement.prototype, "naturalWidth", {
    get() {
      return 72;
    },
    configurable: true,
  });
  Object.defineProperty(win.HTMLImageElement.prototype, "naturalHeight", {
    get() {
      return 72;
    },
    configurable: true,
  });
}

// ---------------------------------------------------------------------------
// ChatGPT — cartão com miniatura e nome em ramos irmãos
// ---------------------------------------------------------------------------

const HTML_CHATGPT = `
  <form class="composer" data-largura="820" data-altura="300" data-topo="280">
    <div class="composer-attachments" data-largura="420" data-altura="200" data-topo="280"></div>
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60" data-topo="500"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40"></button>
  </form>`;

/** `div.attachment > (div.thumb > img) + (div.info > span[nome]) + button`. */
function cartaoChatGPT(doc, id, nome, temBotao = true) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = "140";
  const thumb = doc.createElement("div");
  thumb.className = "thumb";
  thumb.dataset.largura = "64";
  thumb.dataset.altura = "64";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = MINIATURA;
  imagem.dataset.largura = "64";
  imagem.dataset.altura = "64";
  thumb.appendChild(imagem);
  cartao.appendChild(thumb);
  if (nome) {
    const info = doc.createElement("div");
    info.className = "info";
    info.dataset.largura = "200";
    info.dataset.altura = "40";
    const rotulo = doc.createElement("span");
    rotulo.textContent = nome;
    info.appendChild(rotulo);
    cartao.appendChild(info);
  }
  if (temBotao) {
    const remover = doc.createElement("button");
    remover.setAttribute("aria-label", "Remove file");
    cartao.appendChild(remover);
  }
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("ChatGPT · uma imagem mantém o nome original, sem 'imagem-anexada.png'", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  cartaoChatGPT(doc, "m1", "foto-cliente.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto-cliente.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(900);

  assert.deepEqual(linhas(doc), ["Imagemfoto-cliente.png1 tipo"]);
  assert.doesNotMatch(linhas(doc).join(" "), /imagem-anexada\.png/);
  assert.equal(eventos.extracoes.length, 1, "uma única extração");
  assert.equal(diagnosticoCompleto(win).anexosLogicos, 1, "um único registro lógico");
});

test("ChatGPT · um PDF com prévia visual é só o PDF", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  cartaoChatGPT(doc, "previa-pdf", "relatorio.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "relatorio.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o PDF é analisado");
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um registro, não dois: " + atuais.join(" / "));
  assert.match(atuais[0], /PDF/);
  assert.doesNotMatch(atuais[0], /Imagem/);
  assert.deepEqual(eventos.extracoes, ["relatorio.pdf:pdf"]);
});

test("ChatGPT · imagem + PDF são exatamente dois anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  cartaoChatGPT(doc, "m1", "foto.png");
  cartaoChatGPT(doc, "previa-pdf", "contrato.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "os dois arquivos são analisados");
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 2, "dois anexos: " + atuais.join(" / "));
  assert.ok(atuais.some((linha) => /foto\.png/.test(linha)), atuais.join(" / "));
  assert.ok(atuais.some((linha) => /contrato\.pdf/.test(linha)), atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /imagem-anexada\.png/);
});

test("ChatGPT · duas imagens diferentes são dois anexos com nomes originais", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  cartaoChatGPT(doc, "m1", "primeira.png");
  cartaoChatGPT(doc, "m2", "segunda.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "primeira.png", "image/png", "foto-1"),
    avaliarArquivo(win, "segunda.png", "image/png", "foto-2"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "duas extrações");
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.includes("primeira.png")));
  assert.ok(atuais.some((linha) => linha.includes("segunda.png")));
  assert.doesNotMatch(atuais.join(" "), /imagem-anexada\.png/);
});

test("ChatGPT · dois PDFs diferentes são dois anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  cartaoChatGPT(doc, "previa-a", "anexo-a.pdf");
  cartaoChatGPT(doc, "previa-b", "anexo-b.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "anexo-a.pdf", "application/pdf", "%PDF-1.4 A"),
    avaliarArquivo(win, "anexo-b.pdf", "application/pdf", "%PDF-1.4 B"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "dois PDFs analisados");
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.includes("anexo-a.pdf")));
  assert.ok(atuais.some((linha) => linha.includes("anexo-b.pdf")));
  assert.doesNotMatch(atuais.join(" "), /Imagem/);
});

test("ChatGPT · prévia capturada antes do File é assumida pelo arquivo original", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  simularCanvas(win);
  // A interface desenhou só a miniatura (sem nome e sem botão) antes de o
  // evento de seleção entregar o File original.
  cartaoChatGPT(doc, "previa", "", false);
  await ate(() => eventos.extracoes.length === 1, "a prévia é capturada");
  await ate(() => /Risco Alto/.test(aviso(doc)), "a prévia é analisada");
  assert.match(linhas(doc).join(" "), /anexo sem nome/);
  assert.doesNotMatch(linhas(doc).join(" "), /imagem-anexada\.png/);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "original.png", "image/png", "foto"),
  ]);
  await ate(() => linhas(doc).some((linha) => linha.includes("original.png")), "o nome original assume",
    4000);
  await ate(() => eventos.extracoes.some((nome) => nome.startsWith("original.png:")), "bytes originais lidos");
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um único anexo: " + atuais.join(" / "));
  assert.match(atuais[0], /original\.png/);
  assert.doesNotMatch(atuais.join(" "), /imagem-anexada\.png/);
  assert.match(aviso(doc), /Risco Alto/, "o resultado permanece após a troca de identidade");
});

test("ChatGPT · mudança visual da miniatura preserva nome original e resultado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const cartao = cartaoChatGPT(doc, "m1", "documento.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "documento.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");
  const extracoes = eventos.extracoes.length;

  // A ferramenta troca a miniatura definitiva por outro nó e outra origem.
  const imagem = cartao.querySelector("img");
  imagem.src = MINIATURA2;
  const nova = doc.createElement("img");
  nova.src = MINIATURA;
  nova.dataset.largura = "64";
  nova.dataset.altura = "64";
  imagem.replaceWith(nova);
  await esperar(1800);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /documento\.png/);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, extracoes, "sem nova leitura do arquivo");
});

test("ChatGPT · reanexar depois de remover inicia nova análise", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const primeiro = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");
  await esperar(400);

  primeiro.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o anexo sai do aviso", 6000);

  cartaoChatGPT(doc, "m2", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a nova anexação é analisada", 6000);
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventos.extracoes.length, 2, "uma leitura por anexação");
});

test("ChatGPT · remoção parcial tira só o arquivo removido", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: "Token sk-ABCDEFGHIJKLMNOPQRST12345" } : { ok: true, texto: "CPF 529.982.247-25" },
  });
  await esperar(150);
  const cartaoImagem = cartaoChatGPT(doc, "m1", "foto.png");
  cartaoChatGPT(doc, "previa-pdf", "contrato.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "dois resultados");
  await esperar(400);

  cartaoImagem.remove();
  await ate(() => !/CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "o PDF permanece", 6000);
  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /contrato\.pdf/);
});

// ---------------------------------------------------------------------------
// Gemini — imagem, carregamento e estabilidade
// ---------------------------------------------------------------------------

const HTML_GEMINI = `
  <div class="conversation-container markdown" data-largura="900" data-altura="600" data-topo="80">
    <div class="attachment-tray" data-largura="380" data-altura="80" data-topo="620"></div>
    <div class="text-input-field" data-largura="820" data-altura="150" data-topo="700">
      <rich-textarea data-largura="780" data-altura="80" data-topo="710">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="720"></div>
      </rich-textarea>
      <input id="anexo" type="file" />
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

function desenharPreviaGemini(doc, id, src, faixa = doc.querySelector(".attachment-tray")) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "72";
  chip.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = src;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  faixa.appendChild(chip);
  return chip;
}

function faixaDoGemini(doc) {
  return doc.querySelector(".attachment-tray");
}

test("Gemini · imagem com carregamento rápido: resultado permanece após o carregamento", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI);
  await esperar(200);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  desenharPreviaGemini(doc, "m1", MINIATURA);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(1500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /print\.png/);
  assert.match(aviso(doc), /Risco Alto/, "o resultado permanece com a imagem presente");
  assert.equal(eventos.extracoes.length, 1);
});

test("Gemini · imagem com carregamento demorado: pendência vira resultado e permanece", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, { atraso: 600 });
  await esperar(200);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "demorada.png", "image/png", "foto"),
  ]);
  desenharPreviaGemini(doc, "m1", MINIATURA);
  await esperar(150);
  assert.match(aviso(doc), /Analisando|analisando/, "a indicação de análise aparece");
  await ate(() => /Risco Alto/.test(aviso(doc)), "a análise conclui", 4000);
  await esperar(600);
  assert.equal(linhas(doc).length, 1);
  assert.match(aviso(doc), /Risco Alto/, "o resultado não some depois de carregar");
  assert.equal(eventos.extracoes.length, 1);
});

test("Gemini · miniatura recriada durante a análise preserva o resultado", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, { atraso: 800 });
  await esperar(200);
  simularCanvas(win);
  const faixa = faixaDoGemini(doc);
  desenharPreviaGemini(doc, "m1", MINIATURA, faixa);
  await ate(() => eventos.extracoes.length === 1, "a captura começou", 1500);
  assert.equal(eventos.extracoes.length, 1, "a captura começou");

  // A miniatura definitiva substitui o nó temporário com outra origem.
  const nova = desenharPreviaGemini(doc, "m2", MINIATURA2, doc.createElement("div"));
  faixa.replaceChild(nova, faixa.firstElementChild);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado é aplicado", 4000);
  await esperar(1200);

  assert.equal(linhas(doc).length, 1, "um único anexo: " + linhas(doc).join(" / "));
  assert.match(aviso(doc), /Risco Alto/, "o resultado permanece após a recriação");
  assert.equal(eventos.extracoes.length, 1, "sem segunda extração");
});

test("Gemini · falha de captura fica 'não verificado', nunca 'Nenhuma detecção'", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI);
  await esperar(200);
  win.fetch = () => Promise.reject(new Error("origem recusou"));
  desenharPreviaGemini(doc, "m1", "https://lh3.googleusercontent.com/sem-bytes");
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha declarada", 13000);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
  assert.equal(linhas(doc).length, 1);
});

// ---------------------------------------------------------------------------
// Gemini — PDF (preservação do ciclo de vida)
// ---------------------------------------------------------------------------

function cartaoPdfGemini(doc, id, nome) {
  const card = doc.createElement("div");
  card.className = "attachment";
  card.dataset.largura = "160";
  card.dataset.altura = "180";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = MINIATURA;
  imagem.dataset.largura = "150";
  imagem.dataset.altura = "150";
  card.appendChild(imagem);
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  card.appendChild(rotulo);
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remover arquivo");
  card.appendChild(remover);
  faixaDoGemini(doc).appendChild(card);
  return card;
}

const RESPOSTA_PDF = () => ({ ok: true, texto: "Token sk-ABCDEFGHIJKLMNOPQRST12345" });

test("Gemini · PDF único com prévia visual é um anexo e o resultado permanece", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: RESPOSTA_PDF,
  });
  await esperar(200);
  cartaoPdfGemini(doc, "previa-pdf", "contrato.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /Token/.test(aviso(doc)), "o PDF é analisado");
  await esperar(2000);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /PDFcontrato\.pdf/);
  assert.deepEqual(eventos.extracoes, ["contrato.pdf:pdf"]);
  assert.match(aviso(doc), /Token/, "o resultado não some com o cartão presente");
});

test("Gemini · imagem e PDF somam detecções e cada remoção tira só a sua parte", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: (anexo) =>
      anexo.tipo === "pdf"
        ? { ok: true, texto: "Token sk-ABCDEFGHIJKLMNOPQRST12345" }
        : { ok: true, texto: "CPF 529.982.247-25" },
  });
  await esperar(200);
  const chipImagem = desenharPreviaGemini(doc, "m1", MINIATURA);
  const cartaoPdf = cartaoPdfGemini(doc, "previa-pdf", "contrato.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "os dois resultados");
  await esperar(600);
  assert.equal(linhas(doc).length, 2, linhas(doc).join(" / "));

  // Remover a imagem mantém o PDF analisado.
  chipImagem.remove();
  await ate(() => !/CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "só o PDF permanece", 6000);
  assert.equal(linhas(doc).length, 1);

  // Remover o PDF tira o alerta.
  cartaoPdf.remove();
  await ate(() => linhas(doc).length === 0 && !/Token/.test(aviso(doc)), "o PDF sai", 6000);
});

test("Gemini · reanexar o PDF depois de remover inicia nova análise", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: RESPOSTA_PDF,
  });
  await esperar(200);
  const entrada = doc.getElementById("anexo");
  const cartao = cartaoPdfGemini(doc, "previa-pdf", "contrato.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício")]);
  await ate(() => /Token/.test(aviso(doc)), "primeira análise");
  await esperar(400);

  cartao.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o PDF sai", 6000);

  cartaoPdfGemini(doc, "previa-pdf-2", "contrato.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício")]);
  await ate(() => /Token/.test(aviso(doc)), "nova análise", 6000);
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventos.extracoes.length, 2, "uma extração por anexação");
});

// ---------------------------------------------------------------------------
// Textos extensos — cobertura integral e métricas sem conteúdo
// ---------------------------------------------------------------------------

const HTML_TEXTO = `
  <div class="text-input-field" data-largura="820" data-altura="120" data-topo="500">
    <rich-textarea data-largura="780" data-altura="80" data-topo="510">
      <div id="prompt" class="ql-editor" contenteditable="true"
           data-largura="770" data-altura="40" data-topo="515"></div>
    </rich-textarea>
    <button aria-label="Send message" data-largura="40" data-altura="40" data-topo="520"></button>
  </div>`;

function textoLongo(total) {
  const base = "Revisão de texto sem dados sensíveis. ";
  const recheio = base.repeat(Math.ceil(total / base.length)).slice(0, total);
  const meio = Math.floor(recheio.length / 2);
  // Gatilhos no início, no meio e no final do prompt.
  return (
    "CPF 529.982.247-25 " +
    recheio.slice(0, meio) +
    " senha: Rm9x@2026 " +
    recheio.slice(meio) +
    " chave pix: 123.456.789-01"
  );
}

for (const total of [1000, 5000, 20000, 50000, 100000]) {
  test(`texto extenso de ${total} caracteres: gatilhos no início, meio e fim`, async () => {
    const { win, doc } = montarJanela("gemini.google.com", HTML_TEXTO, { diagnostico: true });
    await esperar(200);
    const texto = textoLongo(total);
    const campo = doc.getElementById("prompt");
    campo.textContent = texto;
    const inicio = Date.now();
    campo.dispatchEvent(new win.Event("input", { bubbles: true }));

    await ate(
      () => /CPF/.test(aviso(doc)) && /Senha ou credencial/.test(aviso(doc)) && /Dados bancários/.test(aviso(doc)),
      "os gatilhos do início, meio e fim devem ser detectados",
      8000,
    );
    const duracao = Date.now() - inicio;

    const resposta = diagnosticoCompleto(win);
    const metricas = (resposta.eventos || []).filter((item) => item.evento === "TEXTO_ANALISE");
    assert.ok(metricas.length >= 1, "a métrica técnica da análise existe");
    const ultima = metricas[metricas.length - 1];
    assert.equal(ultima.caracteresRecebidos, texto.length);
    assert.equal(ultima.caracteresAnalisados, texto.length, "nada do texto fica sem análise");
    assert.equal(ultima.blocos, 1);
    assert.equal(ultima.estado, "concluida");
    assert.equal(typeof ultima.duracaoMs, "number");
    assert.ok(ultima.duracaoMs <= 2000, "análise em tempo utilizável: " + ultima.duracaoMs + " ms");

    // Nenhum conteúdo do prompt entra no diagnóstico.
    const pacote = JSON.stringify(resposta.eventos || []);
    assert.doesNotMatch(pacote, /Rm9x@2026/, "senha nunca vai para o diagnóstico");
    assert.doesNotMatch(pacote, /529\.982\.247-25/, "CPF nunca vai para o diagnóstico");
    assert.ok(duracao < 4000, "tempo total de interface: " + duracao + " ms");
  });
}

test("texto alterado por script (sem evento de teclado) é analisado pelo vigia", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_TEXTO);
  await esperar(200);
  const campo = doc.getElementById("prompt");
  campo.textContent = "Primeiro rascunho sem dados.";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await esperar(500);
  assert.doesNotMatch(aviso(doc), /Risco/);

  // A página troca o conteúdo sem disparar input/keyup.
  campo.textContent = "CPF 529.982.247-25";
  await ate(() => /CPF/.test(aviso(doc)), "o vigia encontra a mudança real do texto", 3000);
});

test("trocar por texto sem gatilhos remove as detecções antigas", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_TEXTO);
  await esperar(200);
  const campo = doc.getElementById("prompt");
  campo.textContent = "CPF 529.982.247-25";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(() => /CPF/.test(aviso(doc)), "risco exibido");

  campo.textContent = "Reunião amanhã às nove horas na sala principal, pauta de rotina.";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(
    () => !/CPF/.test(aviso(doc)) && /Nenhuma detecção/.test(aviso(doc)),
    "o aviso reflete só o texto atual",
    4000,
  );
});

// ---------------------------------------------------------------------------
// Interface — afastamento de 8 px
// ---------------------------------------------------------------------------

const HTML_POSICAO = `
  <form data-largura="820" data-altura="120" data-topo="300">
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60" data-topo="310"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40" data-topo="350"></button>
  </form>`;

test("aviso fica a 8 px do contêiner do compositor", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_POSICAO);
  await esperar(150);
  const campo = doc.getElementById("prompt");
  campo.textContent = "CPF 529.982.247-25";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(() => /Risco Alto/.test(aviso(doc)), "o risco aparece");
  await ate(() => doc.getElementById("sentinela-governanca-host").style.bottom !== "", "posicionado");

  const host = doc.getElementById("sentinela-governanca-host");
  const bordaInferior = win.innerHeight - parseFloat(host.style.bottom);
  const topoDoCompositor = 300;
  assert.equal(
    topoDoCompositor - bordaInferior,
    8,
    `afastamento deveria ser 8 px; terminou em ${topoDoCompositor - bordaInferior} px`,
  );
});

test("compositor mais alto que a janela mantém o aviso dentro dos limites", async () => {
  const html = `
    <form data-largura="820" data-altura="940" data-topo="-200">
      <div id="prompt" contenteditable="true" role="textbox"
           data-largura="780" data-altura="940" data-topo="-200"></div>
      <input id="anexo" type="file" />
      <button data-testid="send-button" data-largura="40" data-altura="40" data-topo="700"></button>
    </form>`;
  const { win, doc } = montarJanela("chatgpt.com", html);
  await esperar(150);
  const campo = doc.getElementById("prompt");
  campo.textContent = "CPF 529.982.247-25";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(() => /Risco Alto/.test(aviso(doc)), "o risco aparece");
  await esperar(400);

  const host = doc.getElementById("sentinela-governanca-host");
  assert.equal(host.style.top, "8px", "o aviso não é empurrado para fora da janela");
  assert.equal(host.style.display, "block");
});
