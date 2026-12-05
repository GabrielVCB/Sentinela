/**
 * Regressões relatadas na validação real do build 5.0.6-fix4:
 *
 *   1. ChatGPT — anexo identificado duas vezes no aviso (registro + prévia);
 *   2. Copilot — o aviso guarda anexos já removidos do compositor;
 *   3. Gemini — imagem desenhada fora do contêiner reconhecido não é analisada.
 *
 * Cada teste reproduz apenas o desenho observado na ferramenta; a correção é
 * sempre no gerenciador central.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  ate,
  avaliarArquivo,
  diagnostico,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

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

function mesmoArquivo(win, entrada, nome, tipo) {
  // Instância nova com os MESMOS metadados: é o que a página faz ao reconstruir
  // o `File` na repintura do cartão.
  return avaliarArquivo(win, nome, tipo, "foto");
}

// ---------------------------------------------------------------------------
// 1. ChatGPT — cartão em estado de falha de upload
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
function cartaoComFalha(doc, nome) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = "190";
  const thumb = doc.createElement("div");
  thumb.className = "thumb";
  thumb.dataset.largura = "64";
  thumb.dataset.altura = "64";
  const imagem = doc.createElement("img");
  imagem.id = "miniatura-falha";
  imagem.src = MINIATURA;
  imagem.dataset.largura = "64";
  imagem.dataset.altura = "64";
  thumb.appendChild(imagem);
  cartao.appendChild(thumb);
  const info = doc.createElement("div");
  info.className = "info";
  info.dataset.largura = "200";
  info.dataset.altura = "96";
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  info.appendChild(rotulo);
  const falha = doc.createElement("div");
  falha.dataset.largura = "200";
  falha.dataset.altura = "24";
  falha.textContent = "Falha no upload";
  info.appendChild(falha);
  cartao.appendChild(info);
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remove file");
  cartao.appendChild(remover);
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("ChatGPT · cartão com falha de upload é UM anexo no aviso, sem chip 'lendo…' duplicado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "WhatsApp Image 2026-12-05 at 09.32.11.png";
  cartaoComFalha(doc, nome);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem precisa ser analisada");
  await esperar(1500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um registro, não dois: " + atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /lendo…/, "o cartão não pode voltar como pendência");
  assert.equal(eventos.extracoes.length, 1, "uma única extração do arquivo");
});

test("ChatGPT · a mesma seleção reentregue como outro File não cria um segundo anexo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "WhatsApp Image 2026-12-05 at 09.32.11.png";
  cartaoComFalha(doc, nome);
  const entrada = doc.getElementById("anexo");

  escolher(win, entrada, [avaliarArquivo(win, nome, "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem precisa ser analisada");

  // A ferramenta reconstrói o File ao repintar o cartão e o `change` chega de
  // novo com o MESMO arquivo em outra instância.
  escolher(win, entrada, [avaliarArquivo(win, nome, "image/png", "foto")]);
  await esperar(1500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um registro para um arquivo: " + atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /lendo…/);
  assert.equal(eventos.extracoes.length, 1, "uma única extração do mesmo arquivo");
});

// ---------------------------------------------------------------------------
// 2. Copilot — compositor sem contêiner reconhecido, faixa em portal
// ---------------------------------------------------------------------------

const SOMBRA_COPILOT = `
  <div class="attachment-strip" data-largura="380" data-altura="72"
       data-topo="480" data-esquerda="40">
    <div class="attachment" data-largura="72" data-altura="72"
         data-topo="480" data-esquerda="40">
      <img id="miniatura-copilot" src="${MINIATURA}"
           data-largura="72" data-altura="72" data-topo="480" data-esquerda="40" />
    </div>
  </div>
  <div class="editor-plano" data-largura="780" data-altura="80" data-topo="600">
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="760" data-altura="60" data-topo="610"></div>
  </div>
  <input id="anexo" type="file" />
  <button data-testid="submit-button" data-largura="40" data-altura="40"></button>`;

function montarCopilotPlano(host) {
  host.className = "portal-shell";
  host.dataset.largura = "820";
  host.dataset.altura = "300";
  host.dataset.topo = "460";
  host.attachShadow({ mode: "open" }).innerHTML = SOMBRA_COPILOT;
}

test("Copilot · remover o anexo tira o alerta mesmo com o compositor fora de um contêiner nomeado", async () => {
  const { win, doc } = montarJanela("copilot.microsoft.com", `<div id="raiz-copilot"></div>`, {
    montar(_doc) {
      const host = _doc.createElement("div");
      montarCopilotPlano(host);
      _doc.getElementById("raiz-copilot").appendChild(host);
    },
  });
  await esperar(200);

  const raiz = doc.querySelector(".portal-shell").shadowRoot;
  escolher(win, raiz.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o anexo precisa ser analisado");

  raiz.querySelector(".attachment").remove();
  Object.defineProperty(raiz.getElementById("anexo"), "files", { value: [], configurable: true });

  await ate(
    () => linhas(doc).length === 0 && !/Risco/.test(aviso(doc)),
    "o anexo removido não pode continuar no aviso: " + linhas(doc).join(" / "),
    6000,
  );
});

// ---------------------------------------------------------------------------
// 3. Gemini — prévia desenhada fora do contêiner reconhecido, sem classe conhecida
// ---------------------------------------------------------------------------

const HTML_GEMINI = `
  <div class="conversation-container markdown" data-largura="900" data-altura="800" data-topo="80">
    <p>Resposta anterior da IA.</p>
    <div class="text-input-field" data-largura="820" data-altura="200" data-topo="700">
      <div class="generated-doc-card" data-largura="160" data-altura="180"
           data-topo="500" data-esquerda="48">
        <img id="previa-gemini" src="https://lh3.googleusercontent.com/previa-doc"
             data-largura="150" data-altura="150" data-topo="510" data-esquerda="52" />
        <button aria-label="Remover arquivo"></button>
      </div>
      <rich-textarea data-largura="780" data-altura="80" data-topo="780">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="790"></div>
      </rich-textarea>
      <input id="anexo" type="file" />
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

test("Gemini · prévia fora do editor e sem classe conhecida é analisada pelos bytes da própria imagem", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI);
  await esperar(200);
  win.fetch = () =>
    Promise.resolve({
      ok: true,
      headers: { get: () => "image/png" },
      blob: () => Promise.resolve(new win.Blob(["bytes-da-previa"], { type: "image/png" })),
    });

  await ate(
    () => linhas(doc).some((linha) => /1 tipo/.test(linha)),
    "a imagem precisa ser analisada: " + linhas(doc).join(" / "),
    6000,
  );

  assert.equal(linhas(doc).length, 1, "um anexo: " + linhas(doc).join(" / "));
  assert.equal(eventos.extracoes.length, 1, "os bytes vieram da própria prévia");
  assert.ok(
    diagnostico(win).some((item) => item.evento === "PREVIA_HTTP" && item.ok === true),
    "o caminho de bytes da integração foi usado",
  );
});
