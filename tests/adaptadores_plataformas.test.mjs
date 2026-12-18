/**
 * Adaptadores por plataforma.
 *
 * Cada ferramenta tem a sua integração (região da faixa, correção de tipo pelo
 * desenho do cartão, caminho de bytes, área protegida do aviso) ligada ao MESMO
 * gerenciador central. Estes testes exercitam a integração de cada uma sem
 * duplicar o núcleo: contagem, risco, remoção e análise continuam sendo
 * verificados pelas outras baterias.
 *
 * jsdom não decodifica imagem nem implementa canvas: quando o teste precisa de
 * bytes, ele injeta `fetch`/`FileReader` como o navegador faria.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  CONTENT,
  ate,
  avaliarArquivo,
  desenharChipImagem,
  diagnostico,
  diagnosticoCompleto,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const TEXTO_CPF = "Ficha do colaborador fictício. CPF: 529.982.247-25";
const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

function botaoRemover(doc, pai) {
  const botao = doc.createElement("button");
  botao.setAttribute("aria-label", "Remove file");
  pai.appendChild(botao);
  return botao;
}

function imagemDeCartao(doc, pai, id, largura = 64) {
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = MINIATURA;
  imagem.dataset.largura = String(largura);
  imagem.dataset.altura = String(largura);
  pai.appendChild(imagem);
  return imagem;
}

function rotuloDeArquivo(doc, pai, nome) {
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  pai.appendChild(rotulo);
  return rotulo;
}

// ---------------------------------------------------------------------------
// ChatGPT — o cartão real tem a miniatura num ramo e o nome em outro
// ---------------------------------------------------------------------------

/**
 * `div.attachment > (div.thumb > img) + (div.info > span[nome]) + button`.
 * Sem a correção do adaptador, a prévia da primeira página do PDF era lida
 * como "imagem", não casava com o registro do PDF e virava um segundo anexo.
 */
function cartaoChatGPT(doc, id, nome, faixa = doc.querySelector(".composer-attachments")) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = "72";
  const thumb = doc.createElement("div");
  thumb.className = "thumb";
  thumb.dataset.largura = "64";
  thumb.dataset.altura = "64";
  cartao.appendChild(thumb);
  imagemDeCartao(doc, thumb, id);
  const info = doc.createElement("div");
  info.className = "info";
  info.dataset.largura = "200";
  info.dataset.altura = "40";
  cartao.appendChild(info);
  rotuloDeArquivo(doc, info, nome);
  botaoRemover(doc, cartao);
  faixa.appendChild(cartao);
  return cartao;
}

test("ChatGPT · prévia de PDF com o nome em ramo irmão é UM anexo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { diagnostico: true });
  await esperar(150);
  cartaoChatGPT(doc, "previa-pdf", "contrato.pdf");

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fake"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o PDF é analisado");
  await esperar(900);

  assert.equal(linhas(doc).length, 1, "um registro, não dois: " + linhas(doc).join(" / "));
  assert.deepEqual(
    eventos.extracoes,
    ["contrato.pdf:pdf"],
    "uma única extração, do PDF — a prévia não vira OCR de imagem",
  );
  assert.equal(eventosDe(win, "CAPTURE_VISUAL").length, 0, "a prévia não é capturada como arquivo");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1, "um único registro lógico");
  assert.equal(diagnosticoCompleto(win).adaptador, "chatgpt");
});

test("ChatGPT · imagem real ao lado do PDF não é absorvida pelo cartão do PDF", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { diagnostico: true });
  await esperar(150);
  const faixa = doc.querySelector(".composer-attachments");

  // Chip de imagem sem nome, com o próprio botão de remover.
  const chipImagem = doc.createElement("div");
  chipImagem.className = "attachment";
  chipImagem.dataset.largura = "72";
  chipImagem.dataset.altura = "72";
  imagemDeCartao(doc, chipImagem, "img-real", 72);
  botaoRemover(doc, chipImagem);
  faixa.appendChild(chipImagem);
  // Cartão do PDF com nome e remover.
  cartaoChatGPT(doc, "previa-pdf", "contrato.pdf", faixa);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fake"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "os dois arquivos são analisados");
  await esperar(700);

  assert.equal(linhas(doc).length, 2, "dois anexos: " + linhas(doc).join(" / "));
  assert.ok(
    eventos.extracoes.some((nome) => nome === "foto.png:imagem"),
    "a imagem teve a própria extração: " + eventos.extracoes.join(", "),
  );
  assert.equal(eventosDe(win, "CAPTURE_VISUAL").length, 0, "nenhum OCR de prévia");
});

// ---------------------------------------------------------------------------
// Gemini — prévia servida por https (canvas contaminado)
// ---------------------------------------------------------------------------

function faixaComPreviaHttps(doc, id, origem, faixa = doc.querySelector(".composer-attachments")) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "72";
  chip.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = origem;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  faixa.appendChild(chip);
  return chip;
}

test("Gemini · prévia https é analisada pelos bytes da integração", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML, { diagnostico: true });
  await esperar(150);
  faixaComPreviaHttps(doc, "previa-gemini", "https://lh3.googleusercontent.com/previa-1");
  win.fetch = () =>
    Promise.resolve({
      ok: true,
      headers: { get: () => "image/png" },
      blob: () =>
        Promise.resolve(new win.Blob(["bytes-da-previa"], { type: "image/png" })),
    });

  await ate(() => eventos.extracoes.length === 1, "a imagem é encaminhada ao processamento local");
  await esperar(400);

  assert.deepEqual(eventos.extracoes, [":imagem"]);
  assert.doesNotMatch(linhas(doc).join(" "), /imagem-anexada\.png/);
  const http = eventosDe(win, "PREVIA_HTTP");
  assert.equal(http.length, 1, "o caminho de bytes da integração foi usado");
  assert.equal(http[0].ok, true, "os bytes vieram da própria prévia");
  assert.equal(eventosDe(win, "CAPTURE_VISUAL_FAILED").length, 0);
  assert.equal(linhas(doc).length, 1, "um anexo: " + linhas(doc).join(" / "));
});

test("Gemini · prévia https sem bytes termina em 'não verificado', nunca em silêncio", async () => {
  const conteudo = CONTENT.replace(
    "var PRAZO_CAPTURA_VISUAL = 10000;",
    "var PRAZO_CAPTURA_VISUAL = 300;",
  );
  const { win, doc } = montarJanela("gemini.google.com", HTML, {
    diagnostico: true,
    content: conteudo,
  });
  await esperar(150);
  faixaComPreviaHttps(doc, "previa-gemini", "https://lh3.googleusercontent.com/previa-2");
  win.fetch = () => Promise.reject(new Error("origem recusou"));

  await ate(
    () => diagnosticoCompleto(win).composicao.naoVerificado === true,
    "a pendência vira não verificado",
  );
  await esperar(200);

  assert.ok(
    eventosDe(win, "PREVIA_HTTP").some((item) => item.ok === false),
    "a integração registrou a recusa da origem",
  );
  assert.match(linhas(doc).join(" "), /não verificado/i);
  assert.match(aviso(doc), /Não foi possível verificar/i);
});

// ---------------------------------------------------------------------------
// Copilot — operação sem fim e faixa fora do contêiner
// ---------------------------------------------------------------------------

test("Copilot · leitura de bytes que nunca termina vira falha declarada", async () => {
  const conteudo = CONTENT.replace(
    "var PRAZO_LEITURA_BYTES = 20000;",
    "var PRAZO_LEITURA_BYTES = 300;",
  ).replace("var INTERVALO_VIGIA_OPERACOES = 2000;", "var INTERVALO_VIGIA_OPERACOES = 100;");
  const { win, doc } = montarJanela("copilot.microsoft.com", HTML, {
    diagnostico: true,
    content: conteudo,
    montar(_doc, janela) {
      // FileReader travado: nunca chama onload, onerror nem onabort.
      janela.FileReader = class {
        readAsDataURL() {}
      };
    },
  });
  await esperar(150);
  desenharChipImagem(doc, "m-copilot");

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(
    () => eventosDe(win, "ANALYSIS_FAILED").some((item) => /leitura/.test(item.motivo || "")),
    "a leitura presa termina em falha",
    6000,
  );
  await esperar(200);

  assert.match(linhas(doc).join(" "), /tempo esgotado/i, "o anexo declara a falha");
  assert.doesNotMatch(linhas(doc).join(" "), /lendo…/, "nunca fica em 'lendo…'");
});

test("Copilot · aviso não cobre a faixa de anexos desenhada fora do compositor", async () => {
  const html = `
    <div class="prompt-attachment-strip" data-largura="300" data-altura="72"
         data-topo="250" data-esquerda="40"></div>
    <form data-largura="820" data-altura="200" data-topo="340">
      <div id="prompt" contenteditable="true" role="textbox"
           data-largura="780" data-altura="60" data-topo="360"></div>
      <input id="anexo" type="file" />
      <button data-testid="send-button">Enviar</button>
    </form>`;
  const { win, doc } = montarJanela("copilot.microsoft.com", html, { diagnostico: true });
  await esperar(150);
  const faixa = doc.querySelector(".prompt-attachment-strip");
  const chip = desenharChipImagem(doc, "m-fora", MINIATURA, faixa);
  chip.dataset.topo = "250";
  chip.dataset.esquerda = "40";

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o risco aparece");
  await esperar(500);

  const host = doc.getElementById("sentinela-governanca-host");
  const bordaDoAviso = host.style.bottom
    ? win.innerHeight - parseInt(host.style.bottom, 10)
    : parseInt(host.style.top, 10);
  assert.ok(
    bordaDoAviso <= 250,
    `o aviso terminou em y=${bordaDoAviso}, sobre a faixa (topo 250)`,
  );
});
