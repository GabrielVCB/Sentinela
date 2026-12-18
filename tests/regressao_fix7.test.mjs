/**
 * Regressões da rodada 5.0.6-fix7:
 *
 *   I   — ChatGPT: estados "Enviando..." e "Falha no upload" são o MESMO anexo
 *         lógico, nunca um segundo registro;
 *   II  — Gemini: imagem capturada é analisada e o resultado sobrevive à troca
 *         da miniatura pelo cartão definitivo;
 *   III — remoção automática e fluida do aviso, com confirmação curta contra
 *         repinturas transitórias.
 *
 * Usa o DOM simulado da extensão. A validação nas páginas reais é manual.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  CONTENT,
  ate,
  avaliarArquivo,
  diagnostico,
  diagnosticoCompleto,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const MINIATURA2 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const TEXTO_CPF = "CPF 529.982.247-25";
const TEXTO_TOKEN = "Token sk-ABCDEFGHIJKLMNOPQRST12345";

function eventosDe(win, nome) {
  return diagnostico(win).filter((item) => item.evento === nome);
}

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

function escolher(win, entrada, arquivos) {
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  entrada.dispatchEvent(new win.Event("change", { bubbles: true, cancelable: true }));
}

function limparInput(entrada) {
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
}

// ---------------------------------------------------------------------------
// ChatGPT
// ---------------------------------------------------------------------------

const HTML_CHATGPT = `
  <form class="composer" data-largura="820" data-altura="300" data-topo="280">
    <div class="composer-attachments" data-largura="420" data-altura="200" data-topo="280"></div>
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60" data-topo="500"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40"></button>
  </form>`;

/** Cartão do ChatGPT: miniatura + nome em ramo irmão + remover + falha. */
function cartaoChatGPT(doc, id, nome, opcoes = {}) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = opcoes.falha ? "190" : "140";
  if (!opcoes.semImagem) {
    const thumb = doc.createElement("div");
    thumb.className = "thumb";
    thumb.dataset.largura = "64";
    thumb.dataset.altura = "64";
    const imagem = doc.createElement("img");
    imagem.id = id;
    imagem.src = opcoes.miniatura || MINIATURA;
    imagem.dataset.largura = "64";
    imagem.dataset.altura = "64";
    thumb.appendChild(imagem);
    cartao.appendChild(thumb);
  }
  const info = doc.createElement("div");
  info.className = "info";
  info.dataset.largura = "200";
  info.dataset.altura = opcoes.falha ? "96" : "40";
  const rotulo = doc.createElement("span");
  rotulo.className = "nome";
  rotulo.textContent = nome;
  info.appendChild(rotulo);
  if (opcoes.falha) {
    const falha = doc.createElement("div");
    falha.className = "falha";
    falha.dataset.largura = "200";
    falha.dataset.altura = "24";
    falha.textContent = "Falha no upload";
    info.appendChild(falha);
  }
  cartao.appendChild(info);
  if (!opcoes.semBotao) {
    const remover = doc.createElement("button");
    remover.setAttribute("aria-label", "Remove file");
    cartao.appendChild(remover);
  }
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("ChatGPT · 1 imagem: 'Enviando ...' é o mesmo anexo, com o nome original", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  const original = "WhatsApp Image 2026-12-18 at 10.20.30.png";
  const entrada = doc.getElementById("anexo");
  escolher(win, entrada, [avaliarArquivo(win, original, "image/png", "foto")]);
  const cartao = cartaoChatGPT(doc, "m1", "Enviando " + original, { semBotao: true });

  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um anexo lógico: " + atuais.join(" / "));
  assert.ok(atuais[0].startsWith("ImagemWhatsApp Image 2026"), "o nome começa pelo original: " + atuais[0]);
  assert.doesNotMatch(atuais.join(" "), /ImagemEnviando|PDFEnviando/, "o prefixo não entra no nome");
  assert.match(atuais[0], /enviando…/, "o mesmo registro mostra o estado de envio");
  assert.equal(eventos.extracoes.length, 1, "uma única leitura do arquivo");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1, "um único registro lógico");

  // Upload concluído: o cartão troca o rótulo e o MESMO registro continua.
  cartao.querySelector(".nome").textContent = original;
  await ate(() => /1 tipo/.test(linhas(doc).join(" ")), "o estado volta a analisado");
  assert.equal(linhas(doc).length, 1);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1, "sem segunda análise");
});

test("ChatGPT · 1 PDF: 'Enviando ...' é o mesmo anexo, sem nome artificial", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  const original = "sentinela_teste_docu.pdf";
  cartaoChatGPT(doc, "icone-pdf", "Enviando " + original, { semImagem: true, semBotao: true });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, original, "application/pdf", "%PDF-1.4 fictício"),
  ]);

  await ate(() => /Risco Alto/.test(aviso(doc)), "o PDF é analisado");
  await esperar(500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^PDFsentinela_teste_docu/);
  assert.match(atuais[0], /enviando…/);
  assert.doesNotMatch(atuais.join(" "), /PDFEnviando|documento\.pdf|imagem-anexada/i);
  assert.deepEqual(eventos.extracoes, [original + ":pdf"]);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
});

test("ChatGPT · imagem + PDF em upload são exatamente dois anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const foto = "WhatsApp Image 2026-12-18 at 10.20.30.png";
  const pdf = "sentinela_teste_docu.pdf";
  cartaoChatGPT(doc, "m1", "Enviando " + foto);
  cartaoChatGPT(doc, "icone", "Enviando " + pdf, { semImagem: true });

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, foto, "image/png", "foto"),
    avaliarArquivo(win, pdf, "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "os dois arquivos são lidos");
  await esperar(600);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.startsWith("ImagemWhatsApp Image")), atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.startsWith("PDFsentinela_teste_docu")), atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /Enviando/);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 2);
});

test("ChatGPT · mudar o cartão de 'Nome' para 'Enviando Nome' não duplica nem perde o resultado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "documento.png";
  const cartao = cartaoChatGPT(doc, "m1", nome);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");

  cartao.querySelector(".nome").textContent = "Enviando " + nome;
  await esperar(700);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.doesNotMatch(linhas(doc).join(" "), /Enviando\s|ImagemEnviando|PDFEnviando/);
  assert.match(linhas(doc).join(" "), /enviando…/, "o mesmo registro mostra o estado");
  assert.match(aviso(doc), /Risco Alto/, "o resultado não some na mudança de estado");
  assert.equal(eventos.extracoes.length, 1);

  cartao.querySelector(".nome").textContent = nome;
  await esperar(500);
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
});

test("ChatGPT · cartão recriado durante o upload mantém um único anexo e o resultado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "foto-cliente.png";
  const antigo = cartaoChatGPT(doc, "m1", nome);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");

  const novo = cartaoChatGPT(doc, "m2", "Enviando " + nome);
  antigo.replaceWith(novo);
  await esperar(900);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /Enviando\s|ImagemEnviando|PDFEnviando/);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1, "sem nova leitura");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
});

test("ChatGPT · 'Falha no upload' retira o risco ativo e a nova tentativa reanalisa", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "foto-cliente.png";
  const cartao = cartaoChatGPT(doc, "m1", nome);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco aplicado");

  // A plataforma informa a falha no mesmo cartão.
  const info = cartao.querySelector(".info");
  const falha = doc.createElement("div");
  falha.className = "falha";
  falha.dataset.largura = "200";
  falha.dataset.altura = "24";
  falha.textContent = "Falha no upload";
  info.appendChild(falha);

  await ate(
    () => /falha no upload/i.test(aviso(doc)) && !/Risco Alto/.test(aviso(doc)),
    "a falha retira o resultado ativo",
  );
  await esperar(400);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.match(linhas(doc).join(" "), /falha no upload/i);
  assert.doesNotMatch(aviso(doc), /CPF/, "a detecção do arquivo que falhou não fica");
  assert.ok(eventosDe(win, "UPLOAD_FAILED").length >= 1);

  // Nova tentativa: o cartão volta ao normal e o arquivo é relido.
  falha.remove();
  await ate(() => /Risco Alto/.test(aviso(doc)), "a nova tentativa é analisada", 5000);
  assert.equal(linhas(doc).length, 1);
  assert.match(linhas(doc).join(" "), /foto-cliente\.png/);
  assert.equal(eventos.extracoes.length, 2, "uma leitura por tentativa válida");
});

test("ChatGPT · falha de upload em cartão recém-desenhado não gera risco nem leitura", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "relatorio.pdf";
  cartaoChatGPT(doc, "previa", nome, { falha: true });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /falha no upload/i.test(aviso(doc)), "a falha é declarada");
  await esperar(600);

  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 0, "arquivo rejeitado não vai ao OCR/PDF");
});

test("ChatGPT · remover o cartão com falha tira o anexo e oculta o aviso", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const cartao = cartaoChatGPT(doc, "m1", "foto.png", { falha: true });
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /falha no upload/i.test(aviso(doc)), "falha declarada");

  cartao.remove();
  limparInput(entrada);
  await ate(() => linhas(doc).length === 0, "o anexo sai", 4000);
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => host.style.display === "none", "o aviso é ocultado", 2000);
  assert.doesNotMatch(aviso(doc), /falha no upload|Risco/);
  assert.ok(eventosDe(win, "BANNER_OCULTADO").length >= 1);
});

test("ChatGPT · remover tudo oculta o aviso sem clicar em × e reanexar analisa de novo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const cartao = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco aplicado");

  cartao.remove();
  limparInput(entrada);
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => linhas(doc).length === 0, "anexo removido", 4000);
  await ate(() => host.style.display === "none", "aviso ocultado automaticamente", 2000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
  const ocultado = eventosDe(win, "BANNER_OCULTADO").pop();
  assert.ok(ocultado, "o motivo da ocultação fica no diagnóstico");
  assert.match(ocultado.motivo, /sem risco|sem conteúdo/i);

  cartaoChatGPT(doc, "m2", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "reanexar analisa de novo", 4000);
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventos.extracoes.length, 2);
});

test("ChatGPT · remoção pela faixa (DOM) aguarda confirmação curta e não pisca", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const cartao = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco aplicado");

  // Repintura transitória: o cartão some por 60 ms e volta.
  const pai = cartao.parentElement;
  const irmao = cartao.nextSibling;
  cartao.remove();
  await esperar(60);
  pai.insertBefore(cartao, irmao);
  await esperar(900);
  assert.equal(linhas(doc).length, 1, "a repintura não apagou o anexo");
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);

  // Remoção real: some em menos de meio segundo, sem clique.
  cartao.remove();
  const inicio = Date.now();
  await ate(() => linhas(doc).length === 0, "remoção confirmada", 4000);
  assert.ok(Date.now() - inicio < 900, "a remoção não demora segundos");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 1);
});

// ---------------------------------------------------------------------------
// Gemini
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

function chipGemini(doc, id, src = MINIATURA, nome = "", faixa = doc.querySelector(".attachment-tray")) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "160";
  chip.dataset.altura = "90";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = src;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  if (nome) {
    const rotulo = doc.createElement("span");
    rotulo.textContent = nome;
    chip.appendChild(rotulo);
  }
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remover arquivo");
  chip.appendChild(remover);
  faixa.appendChild(chip);
  return chip;
}

function rotearPreviaNoFundo(win, dados) {
  const original = win.chrome.runtime.sendMessage;
  win.chrome.runtime.sendMessage = function (mensagem, resposta) {
    if (mensagem && mensagem.tipo === "BAIXAR_PREVIA") {
      resposta({ ok: true, mime: "image/png", dados });
      return;
    }
    return original.call(this, mensagem, resposta);
  };
}

test("Gemini · imagem com arquivo original: análise permanece quando o cartão definitivo substitui a prévia", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, { diagnostico: true });
  await esperar(200);
  const faixa = doc.querySelector(".attachment-tray");
  const temporario = chipGemini(doc, "m1", MINIATURA, "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-cliente.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");

  // Fim do carregamento: a ferramenta troca o nó pelo cartão com nome.
  const definitivo = chipGemini(doc, "m2", MINIATURA2, "print-cliente.png", doc.createElement("div"));
  faixa.replaceChild(definitivo, temporario);
  definitivo.querySelector("img").dispatchEvent(new win.Event("load"));
  await esperar(1200);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /print-cliente\.png/);
  assert.match(aviso(doc), /Risco Alto/, "o resultado não desaparece ao carregar");
  assert.equal(eventos.extracoes.length, 1, "sem segunda extração");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

test("Gemini · prévia https capturada pelo worker é analisada e sobrevive à troca pelo cartão final", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 300,
  });
  await esperar(200);
  rotearPreviaNoFundo(win, "data:image/png;base64," + win.btoa("bytes-da-previa"));
  const faixa = doc.querySelector(".attachment-tray");
  const provisorio = chipGemini(doc, "previa-1", "https://lh3.googleusercontent.com/previa-x", "");
  await ate(() => eventos.extracoes.length === 1, "a prévia chega ao OCR");
  assert.match(aviso(doc), /Analisando|analisando/, "indicador durante a análise");

  // A imagem termina de carregar e vira o cartão com o nome verdadeiro.
  const final = chipGemini(doc, "previa-2", "https://lh3.googleusercontent.com/previa-y", "print-cliente.png", doc.createElement("div"));
  faixa.replaceChild(final, provisorio);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado", 4000);
  await esperar(1200);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /print-cliente\.png/, "o nome real substitui o genérico");
  assert.doesNotMatch(atuais.join(" "), /imagem-anexada\.png/);
  assert.match(aviso(doc), /Risco Alto/, "o resultado permanece com o arquivo presente");
  assert.equal(eventos.extracoes.length, 1);
});

test("Gemini · repintura vazia transitória da faixa não descarta o resultado", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, { atraso: 300 });
  await esperar(200);
  const faixa = doc.querySelector(".attachment-tray");
  const chip = chipGemini(doc, "m1", MINIATURA, "foto.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");

  // Por 70 ms a faixa fica sem o cartão, como numa troca de nó da página.
  const pai = faixa;
  chip.remove();
  await esperar(70);
  chipGemini(doc, "m2", MINIATURA2, "foto.png", pai);
  await esperar(1000);

  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.match(aviso(doc), /Risco Alto/, "o resultado não some na repintura");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.equal(eventos.extracoes.length, 1);
});

test("Gemini · falha de captura permanece como 'não verificado' enquanto a imagem estiver presente", async () => {
  const conteudo = CONTENT.replace(
    "var PRAZO_CAPTURA_VISUAL = 10000;",
    "var PRAZO_CAPTURA_VISUAL = 300;",
  );
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    content: conteudo,
  });
  await esperar(200);
  win.fetch = () => Promise.reject(new Error("origem recusou"));
  chipGemini(doc, "m1", "https://lh3.googleusercontent.com/sem-bytes", "");
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha declarada", 7000);

  await esperar(1500);
  assert.match(aviso(doc), /Não foi possível verificar/, "a indicação não desaparece sozinha");
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
  assert.match(linhas(doc).join(" "), /não verificado/i);
  assert.equal(linhas(doc).length, 1);
  const etapas = eventosDe(win, "CAPTURE_VISUAL_FAILED").concat(
    eventosDe(win, "CAPTURE_VISUAL_DEFERRED"),
    eventosDe(win, "anexo-nao-verificado"),
  );
  assert.ok(etapas.length >= 1);
  assert.ok(etapas[etapas.length - 1].etapa, "a etapa exata da falha fica registrada");
});

test("Gemini · OCR que falha vira 'não verificado' e não elimina a indicação", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: () => ({ ok: false, erro: "falha no OCR" }),
  });
  await esperar(200);
  chipGemini(doc, "m1", MINIATURA, "print.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha do OCR declarada");
  await esperar(1000);
  assert.equal(linhas(doc).length, 1);
  assert.match(linhas(doc).join(" "), /falha no OCR|falha/i);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
});

test("Gemini · PDF único continua funcionando e sai ao remover", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
    diagnostico: true,
  });
  await esperar(200);
  const faixa = doc.querySelector(".attachment-tray");
  const chip = chipGemini(doc, "pdf-1", MINIATURA, "contrato.pdf", faixa);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "PDF analisado");
  await esperar(500);
  assert.equal(linhas(doc).length, 1);
  assert.deepEqual(eventos.extracoes, ["contrato.pdf:pdf"]);

  limparInput(doc.getElementById("anexo"));
  chip.remove();
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => host.style.display === "none" && linhas(doc).length === 0, "PDF removido", 4000);
  assert.doesNotMatch(aviso(doc), /Token/);
});

test("Gemini · imagem + PDF: remover um mantém o outro; remover ambos oculta; reanexar volta", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TEXTO_TOKEN } : { ok: true, texto: TEXTO_CPF },
    diagnostico: true,
  });
  await esperar(200);
  const entrada = doc.getElementById("anexo");
  const chipImagem = chipGemini(doc, "m1", MINIATURA, "foto.png");
  const chipPdf = chipGemini(doc, "pdf-1", MINIATURA, "contrato.pdf");
  escolher(win, entrada, [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "dois resultados");
  await esperar(500);
  assert.equal(linhas(doc).length, 2, linhas(doc).join(" / "));

  chipImagem.remove();
  await ate(() => !/CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "só o PDF permanece", 4000);
  assert.equal(linhas(doc).length, 1);
  assert.match(linhas(doc)[0], /contrato\.pdf/);

  chipPdf.remove();
  limparInput(entrada);
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => host.style.display === "none", "aviso ocultado ao remover tudo", 4000);
  assert.equal(linhas(doc).length, 0);

  chipGemini(doc, "m2", MINIATURA2, "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /CPF/.test(aviso(doc)) && linhas(doc).length === 1, "reanexar analisa de novo", 4000);
  assert.equal(eventos.extracoes.length, 3, "uma leitura por anexação: 2 + 1 reanexo");
});

test("Gemini · remover o anexo mantém o risco do texto sensível que continua no compositor", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(200);
  const campo = doc.querySelector(".ql-editor");
  campo.textContent = "Segue o CPF 529.982.247-25 para conferência.";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(() => /CPF/.test(aviso(doc)), "risco do texto aparece");

  const chip = chipGemini(doc, "m1", MINIATURA, "foto.png");
  const entrada = doc.getElementById("anexo");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Token/.test(aviso(doc)) && /CPF/.test(aviso(doc)), "texto + anexo");
  await esperar(400);

  chip.remove();
  limparInput(entrada);
  await ate(() => linhas(doc).length === 0 && !/Token/.test(aviso(doc)), "anexo sai", 4000);
  assert.match(aviso(doc), /CPF/, "o risco textual não pode ser eliminado junto com o anexo");
  const host = doc.getElementById("sentinela-governanca-host");
  assert.notEqual(host.style.display, "none", "o aviso continua visível pelo texto");

  campo.textContent = "";
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  await ate(() => host.style.display === "none", "sem texto e sem anexo, o aviso some", 4000);
});

// ---------------------------------------------------------------------------
// Transição visual e preservação
// ---------------------------------------------------------------------------

test("transição de saída é discreta, não bloqueia cliques e respeita movimento reduzido", () => {
  assert.match(CONTENT, /\.painel\.saindo\{[^}]*pointer-events:none[^}]*\}/);
  assert.match(CONTENT, /animation:sentinela-sai \.16s/);
  assert.match(CONTENT, /@keyframes sentinela-sai\{from\{opacity:1;transform:none;\}\"?,\s*\"?to\{opacity:0;transform:translateY\(6px\) scale\(\.99\);\}\}/);
  assert.match(CONTENT, /@media \(prefers-reduced-motion: reduce\)\{\.painel,\.painel\.saindo/);
});

test("novo risco durante a transição interrompe a ocultação", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const primeiro = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "primeiro risco");

  primeiro.remove();
  limparInput(entrada);
  // Espera a animação de saída começar e já anexa outro arquivo com risco.
  await ate(() => {
    const painel = sombra(doc) && sombra(doc).querySelector(".painel.saindo");
    return Boolean(painel);
  }, "a transição de saída começou", 3000);

  cartaoChatGPT(doc, "m2", "outro.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "outro.pdf", "application/pdf", "%PDF-1.4 fictício")]);
  await ate(() => /Risco Alto/.test(aviso(doc)) && linhas(doc).length === 1, "novo risco apresentado", 4000);
  await esperar(400);

  const host = doc.getElementById("sentinela-governanca-host");
  assert.notEqual(host.style.display, "none", "a ocultação foi interrompida");
  assert.ok(sombra(doc).querySelector(".painel"));
  assert.doesNotMatch(linhas(doc).join(" "), /foto\.png/);
  assert.match(linhas(doc).join(" "), /outro\.pdf/);
});

test("movimento reduzido oculta o aviso na hora, sem animação", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  win.matchMedia = () => ({ matches: true, addListener() {}, removeListener() {} });
  const entrada = doc.getElementById("anexo");
  const cartao = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco aplicado");

  cartao.remove();
  limparInput(entrada);
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => host.style.display === "none", "ocultação imediata", 4000);
  assert.equal(linhas(doc).length, 0);
  assert.equal(sombra(doc).querySelector(".painel.saindo"), null);
});

test("mutações transitórias do DOM não fazem o aviso piscar", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT, { diagnostico: true });
  await esperar(150);
  const cartao = cartaoChatGPT(doc, "m1", "foto.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco aplicado");
  const painelInicial = sombra(doc).querySelector(".painel");

  for (let i = 0; i < 5; i++) {
    const extra = doc.createElement("div");
    extra.className = "rodape";
    extra.textContent = "linha auxiliar " + i;
    doc.querySelector("form").appendChild(extra);
    await esperar(40);
    extra.remove();
    await esperar(40);
  }
  await esperar(500);

  assert.equal(sombra(doc).querySelector(".painel"), painelInicial, "o painel não foi recriado");
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventosDe(win, "BANNER_OCULTADO").length, 0);
});
