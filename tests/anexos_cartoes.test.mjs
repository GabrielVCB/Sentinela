/**
 * Identidade por cartão: cada anexo lógico tem UM registro, mesmo quando a
 * ferramenta desenha duas imagens no mesmo cartão (miniatura + prévia) ou a
 * primeira página de um PDF como imagem.
 *
 * Os 17 cenários do pedido estão aqui, com a ordem dos eventos quando ela é
 * relevante. O OCR/PDF continua sendo a resposta do service worker.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  ate,
  avaliarArquivo,
  desenharChipImagem,
  desenharChipPdf,
  diagnostico,
  diagnosticoCompleto,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const TEXTO_CPF = "Ficha do colaborador fictício. CPF: 529.982.247-25";
const TEXTO_TOKEN = "token sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3";
const SEM_DADOS = "Relatório trimestral sem dados pessoais.";

const HTML = `
  <form data-largura="820" data-altura="240">
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div class="composer-attachments" data-largura="420" data-altura="96"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>
  </form>`;

function sombra(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  return host && host.shadowRoot ? host.shadowRoot : null;
}

function linhas(doc) {
  const raiz = sombra(doc);
  if (!raiz) return [];
  return Array.from(raiz.querySelectorAll(".anexos .anexo")).map((item) =>
    item.textContent.replace(/\s+/g, " ").trim(),
  );
}

function aviso(doc) {
  const raiz = sombra(doc);
  if (!raiz) return "";
  return Array.from(raiz.querySelectorAll(".conteudo *"))
    .map((elemento) => elemento.textContent)
    .join(" | ");
}

const eventosDe = (win, nome) =>
  Array.from(diagnostico(win)).filter((item) => item.evento === nome);

const extracoes = (eventos) => eventos.extracoes.slice();

/** Cartão com quantas imagens a plataforma desenhar (miniatura + prévia). */
function cartaoComImagens(doc, origens, nome) {
  const caixa = doc.createElement("div");
  caixa.className = "attachment";
  caixa.dataset.largura = "90";
  caixa.dataset.altura = nome ? "104" : "90";
  origens.forEach((origem) => {
    const img = doc.createElement("img");
    img.src = origem;
    img.dataset.largura = "72";
    img.dataset.altura = "72";
    caixa.appendChild(img);
  });
  if (nome) {
    const rotulo = doc.createElement("span");
    rotulo.textContent = nome;
    caixa.appendChild(rotulo);
  }
  doc.querySelector(".composer-attachments").appendChild(caixa);
  return caixa;
}

// ---------------------------------------------------------------------------
// 1, 10 — uma imagem, mesmo com miniatura e prévia ampliada, é um anexo
// ---------------------------------------------------------------------------

test("1 · uma imagem gera um único registro", async () => {
  const { win, doc, eventos } = montarJanela("claude.ai", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(400);

  assert.equal(linhas(doc).length, 1, "um único anexo no aviso");
  assert.equal(eventos.extracoes.length, 1, "uma única extração");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1, "um único registro");
});

test("10 · miniatura e prévia ampliada no mesmo cartão não duplicam o anexo", async () => {
  const { win, doc, eventos } = montarJanela("claude.ai", HTML);
  await esperar(150);
  cartaoComImagens(doc, ["blob:miniatura", "blob:previa-ampliada"], "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "1796434921387_WhatsApp Image 2026-12-05.jpeg", "image/jpeg", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado do arquivo real");
  await esperar(600);

  assert.equal(linhas(doc).length, 1, "um único anexo lógico");
  assert.equal(eventos.extracoes.length, 1, "sem OCR da miniatura");
  assert.ok(
    eventos.extracoes.every((nome) => !nome.includes("imagem-anexada.png")),
    "nenhuma captura visual virou arquivo: " + eventos.extracoes.join(", "),
  );
  assert.equal(eventosDe(win, "REPRESENTACAO").length, 1, "a sobra foi reconhecida");
});

// ---------------------------------------------------------------------------
// 2, 11 — PDF com prévia da primeira página é um anexo
// ---------------------------------------------------------------------------

test("2 · PDF com prévia visual gera um único registro", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  cartaoComImagens(doc, ["https://lh3.googleusercontent.com/previa"], "sentinela_doc.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "sentinela_doc.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF é analisado");
  await esperar(500);

  assert.equal(linhas(doc).length, 1, "um único anexo no aviso");
  assert.match(linhas(doc)[0], /^PDF/);
  assert.equal(eventos.extracoes.length, 1, "sem OCR da prévia");
  assert.deepEqual(eventos.extracoes, ["sentinela_doc.pdf:pdf"]);
});

test("11 · PDF com nome truncado (sem extensão) não cria imagem fantasma", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  // É o cartão real do Gemini: prévia da página + nome quebrado em duas linhas.
  cartaoComImagens(doc, ["https://lh3.googleusercontent.com/previa"], "sentinela_...cti\ncio (1)");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "sentinela_documento_ficticio (1).pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF é analisado");
  await esperar(600);

  assert.equal(linhas(doc).length, 1, "não pode surgir uma imagem além do PDF");
  assert.match(linhas(doc)[0], /^PDF/);
  assert.equal(eventos.extracoes.length, 1, "só o PDF vai ao processamento");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.equal(eventosDe(win, "VINCULO_PREVIA").length, 1, "a prévia é representação");
});

// ---------------------------------------------------------------------------
// 3, 4, 9 — contagens corretas
// ---------------------------------------------------------------------------

test("3 · duas imagens distintas em cartões distintos são dois anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1", "blob:primeira");
  desenharChipImagem(doc, "m2", "blob:segunda");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "a.png", "image/png", "a"),
    avaliarArquivo(win, "b.png", "image/png", "b"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "duas extrações");
  await ate(() => linhas(doc).length === 2, "dois anexos");
  await esperar(300);
  assert.equal(linhas(doc).length, 2, "a representação de um não absorve o outro");
});

test("4 · imagem e PDF são dois anexos, mesmo com prévia no PDF", async () => {
  const { win, doc, eventos } = montarJanela("claude.ai", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1", "blob:imagem-real");
  cartaoComImagens(doc, ["blob:previa-do-pdf"], "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "uma extração por arquivo");
  await ate(() => linhas(doc).length === 2, "dois anexos");
  await esperar(400);
  assert.equal(linhas(doc).length, 2);
  assert.equal(eventos.extracoes.length, 2, "a prévia do PDF não é extraída");
});

test("9 · arquivos com o mesmo nome continuam distintos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipPdf(doc, "doc.pdf");
  desenharChipPdf(doc, "doc.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-a"),
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-b"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "duas extrações");
  await ate(() => linhas(doc).length === 2, "dois anexos");
});

// ---------------------------------------------------------------------------
// 5, 6, 17 — remoção
// ---------------------------------------------------------------------------

test("5 · remover a imagem elimina os riscos dela e mantém o PDF", async () => {
  const { win, doc } = montarJanela("claude.ai", HTML, {
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TEXTO_TOKEN } : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);
  desenharChipImagem(doc, "m1", "blob:imagem");
  cartaoComImagens(doc, ["blob:previa"], "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => linhas(doc).length === 2, "dois anexos");
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "duas contribuições");

  doc.querySelector(".attachment").remove();
  await ate(() => linhas(doc).length === 1, "a imagem sai", 6000);
  assert.doesNotMatch(aviso(doc), /CPF/, "o risco da imagem sai");
  assert.match(aviso(doc), /Token ou chave de API/, "o PDF continua");
});

test("6 · remover o PDF elimina seus riscos e a prévia vinculada", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  cartaoComImagens(doc, ["https://lh3.googleusercontent.com/previa"], "sentinela_...cti\ncio (1)");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "sentinela (1).pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF é analisado");

  doc.querySelector(".attachment").remove();
  await ate(() => linhas(doc).length === 0, "o PDF e sua prévia saem juntos", 6000);
  assert.doesNotMatch(aviso(doc), /Risco/);
  assert.doesNotMatch(aviso(doc), /nada sensível/, "nenhuma imagem fantasma fica para trás");
});

test("17 · o alerta desaparece quando não há mais conteúdo que o justifique", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const chip = cartaoComImagens(doc, ["blob:miniatura", "blob:previa"], "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco exibido");

  chip.remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o anexo sai do aviso", 6000);
  await esperar(400);
  assert.equal(linhas(doc).length, 0);
  assert.doesNotMatch(aviso(doc), /Risco|nada sensível/);
});

// ---------------------------------------------------------------------------
// 7, 8, 12, 13, 14 — ciclo de vida e descarte
// ---------------------------------------------------------------------------

test("7 · substituir o arquivo não preserva resultados antigos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TEXTO_TOKEN } : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1", "blob:imagem");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)), "imagem analisada");

  chip.remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });
  desenharChipPdf(doc, "novo.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "novo.pdf", "application/pdf", "doc-2"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "o novo arquivo é analisado");
  await ate(() => linhas(doc).length === 1, "só o novo permanece", 6000);
  assert.doesNotMatch(aviso(doc), /CPF/, "o risco antigo não sobrevive");
  assert.match(aviso(doc), /Token/);
});

test("8 · reanexar o mesmo arquivo faz uma nova anexação", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "primeira análise");

  chip.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "anexo removido", 6000);

  desenharChipImagem(doc, "m2");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => eventos.extracoes.length === 2, "nova leitura");
  await ate(() => linhas(doc).length === 1, "o anexo volta");
});

test("12 · arquivo removido durante a análise não reaparece", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 350 });
  await esperar(150);
  const chip = cartaoComImagens(doc, ["blob:miniatura", "blob:previa"], "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração começou");
  chip.remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o anexo sai durante a análise", 6000);
  await esperar(600);
  assert.equal(linhas(doc).length, 0, "o callback atrasado não ressuscita nada");
  assert.doesNotMatch(aviso(doc), /Risco/);
});

test("13 · resultados assíncronos antigos são descartados", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    atraso: (anexo) => (anexo.tipo === "pdf" ? 20 : 500),
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TEXTO_TOKEN } : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1", "blob:imagem");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Token/.test(aviso(doc)), "o PDF respondeu");
  chip.remove();
  await ate(() => linhas(doc).length === 1, "a imagem saiu", 6000);
  await esperar(700);
  assert.doesNotMatch(aviso(doc), /CPF/, "resposta atrasada da imagem foi descartada");
});

// ---------------------------------------------------------------------------
// 15, 16 — captura real e falhas de leitura
// ---------------------------------------------------------------------------

test("15 · o arquivo capturado chega ao processamento local com os bytes originais", async () => {
  const { win, doc, eventos } = montarJanela("claude.ai", HTML);
  await esperar(150);
  cartaoComImagens(doc, ["blob:miniatura", "blob:previa"], "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "captura-real.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "uma extração");
  assert.equal(
    eventos.extracoes[0],
    "captura-real.png:imagem",
    "o processamento recebe o arquivo real, não a captura visual",
  );
  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado é aplicado");
  const ordem = Array.from(diagnostico(win))
    .map((item) => item.evento)
    .filter((evento) => evento.startsWith("BYTES") || evento.startsWith("ANALYSIS"));
  assert.deepEqual(ordem, [
    "BYTES_SOURCE_SELECTED",
    "BYTES_READING",
    "BYTES_READY",
    "ANALYSIS_STARTED",
    "ANALYSIS_COMPLETED",
  ]);
});

test("16 · falha de leitura termina em estado explícito, nunca em 'lendo…'", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, { falhaLeitura: true });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(
    () => /Não foi possível verificar/.test(aviso(doc)),
    "a falha de leitura precisa ser declarada",
    6000,
  );
  assert.equal(linhas(doc).length, 1);
  assert.doesNotMatch(aviso(doc), /lendo/);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
});

test("16b · FileReader indisponível não deixa o anexo pendurado", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    montar: (_documento, janela) => {
      janela.FileReader = class {
        readAsDataURL() {
          const erro = new janela.Error("leitura bloqueada");
          erro.name = "NotReadableError";
          throw erro;
        }
      };
    },
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha explícita", 6000);
  assert.doesNotMatch(aviso(doc), /lendo/);
  assert.equal(linhas(doc).length, 1, "o anexo continua listado como não verificado");
});

// ---------------------------------------------------------------------------
// 18 — o diagnóstico mostra onde o adaptador está olhando
// ---------------------------------------------------------------------------

test("18 · diagnóstico descreve a região lida e o que ficou fora dela", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML, { diagnostico: true });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  // Prévia grande desenhada fora do formulário: é o caso que precisa aparecer
  // no censo para explicar "imagem não identificada".
  const fora = doc.createElement("div");
  fora.className = "image-preview";
  fora.dataset.largura = "300";
  fora.dataset.altura = "332";
  const imagem = doc.createElement("img");
  imagem.src = "https://lh3.googleusercontent.com/previa";
  imagem.dataset.largura = "300";
  imagem.dataset.altura = "332";
  fora.appendChild(imagem);
  doc.body.appendChild(fora);
  await esperar(250);

  const resposta = diagnosticoCompleto(win);
  assert.ok(resposta && resposta.composicao, "a resposta traz a composição");
  const censo = resposta.composicao.censo;
  assert.equal(censo.regiao, true, "a região do compositor foi encontrada");
  assert.equal(censo.imagens.length, 1, "uma miniatura dentro da região");
  assert.equal(censo.imagens[0].esquema, "data");
  assert.equal(censo.imagens[0].miniatura, true);
  assert.ok(
    censo.fora.some((item) => item.classe === "image-preview"),
    "a prévia fora da região aparece no censo: " + JSON.stringify(censo.fora),
  );
  assert.ok(
    !JSON.stringify(resposta).includes("googleusercontent.com/previa"),
    "o censo não expõe a URL da imagem",
  );
});

// ---------------------------------------------------------------------------
// 19 — ChatGPT: miniatura e nome em ramos irmãos do mesmo cartão
// ---------------------------------------------------------------------------

test("19 · ChatGPT — miniatura e nome em ramos irmãos são um único anexo", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, { diagnostico: true });
  await esperar(150);
  // Estrutura real: div.attachment > (div.thumb > img) + (div.info > span)
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = "72";
  const thumb = doc.createElement("div");
  thumb.className = "thumb";
  thumb.dataset.largura = "64";
  thumb.dataset.altura = "64";
  const imagem = doc.createElement("img");
  imagem.src =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  imagem.dataset.largura = "64";
  imagem.dataset.altura = "64";
  thumb.appendChild(imagem);
  const info = doc.createElement("div");
  info.className = "info";
  info.dataset.largura = "200";
  info.dataset.altura = "40";
  const rotulo = doc.createElement("span");
  rotulo.textContent = "print.png";
  info.appendChild(rotulo);
  cartao.appendChild(thumb);
  cartao.appendChild(info);
  doc.querySelector(".composer-attachments").appendChild(cartao);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(900);

  assert.deepEqual(linhas(doc), ["Imagemprint.png1 tipo"], "uma linha, não duas");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.equal(eventosDe(win, "CAPTURE_VISUAL").length, 0, "a miniatura não vira outro arquivo");
});

// ---------------------------------------------------------------------------
// 20, 21 — posição do aviso e análise sem resposta
// ---------------------------------------------------------------------------

// A faixa de anexos está acima do editor e FORA do retângulo do contêiner de
// composição (como um portal): sem proteger os cartões, o aviso cobre os chips.
const HTML_FAIXA_ACIMA = `
  <form data-largura="820" data-altura="200" data-topo="340">
    <div class="composer-attachments" data-largura="420" data-altura="96" data-topo="250"></div>
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60" data-topo="360"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button">Enviar</button>
  </form>`;

test("20 · o aviso fica fora da faixa de anexos (não cobre os chips)", async () => {
  const { win, doc } = montarJanela("copilot.microsoft.com", HTML_FAIXA_ACIMA, {
    diagnostico: true,
  });
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1");
  chip.dataset.topo = "250";
  chip.firstElementChild.dataset.topo = "250";
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o risco aparece");
  await esperar(400);

  const host = doc.getElementById("sentinela-governanca-host");
  const alturaDaJanela = win.innerHeight;
  const bordaDoAviso = host.style.bottom
    ? alturaDaJanela - parseInt(host.style.bottom, 10)
    : parseInt(host.style.top, 10);
  assert.ok(
    bordaDoAviso <= 250,
    `o aviso terminou em y=${bordaDoAviso}, sobre os chips (topo 250)`,
  );
});

test("21 · worker sem resposta termina em falha, nunca em 'analisando…'", async () => {
  const { win, doc } = montarJanela("copilot.microsoft.com", HTML, {
    semResposta: true,
    diagnostico: true,
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /analisando/.test(aviso(doc)), "entra em análise");

  // Prazo da imagem (25 s) + folga do vigia; depois uma mutação força a
  // varredura, como o redesenho do compositor faria.
  await esperar(31000);
  doc.querySelector("form").setAttribute("data-estado", "redesenhou");
  await ate(() => /tempo esgotado/.test(aviso(doc)), "a falha é declarada", 8000);
  assert.doesNotMatch(aviso(doc), /analisando/);
});

// ---------------------------------------------------------------------------
// 14 — mutação visual irrelevante
// ---------------------------------------------------------------------------

test("14 · mutação visual irrelevante não elimina o resultado", async () => {
  const { win, doc, eventos } = montarJanela("claude.ai", HTML);
  await esperar(150);
  const cartao = cartaoComImagens(doc, ["blob:miniatura", "blob:previa"], "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");

  for (let i = 0; i < 5; i++) {
    cartao.setAttribute("data-estado", "pintando-" + i);
    doc.body.appendChild(doc.createElement("div"));
    await esperar(80);
    doc.body.lastElementChild.remove();
  }

  await esperar(500);
  assert.equal(linhas(doc).length, 1);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1, "sem reanálise");
});
