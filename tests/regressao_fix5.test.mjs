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
function cartaoComFalha(doc, nome, comFalha = true) {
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
  falha.textContent = comFalha ? "Falha no upload" : "";
  if (comFalha) info.appendChild(falha);
  cartao.appendChild(info);
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remove file");
  cartao.appendChild(remover);
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("ChatGPT · cartão com falha de upload é UM anexo, marcado como falha e sem risco ativo", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "WhatsApp Image 2026-12-05 at 09.32.11.png";
  cartaoComFalha(doc, nome);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, nome, "image/png", "foto"),
  ]);
  await ate(() => /falha no upload/i.test(aviso(doc)), "a falha do cartão é declarada");
  await esperar(1500);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um registro, não dois: " + atuais.join(" / "));
  assert.match(atuais.join(" "), /falha no upload/i, atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /lendo…/, "o cartão não pode voltar como pendência");
  assert.doesNotMatch(aviso(doc), /Risco Alto/, "upload falho não é apresentado como arquivo analisado");
});

test("ChatGPT · o input relido com outro File do mesmo arquivo não cria um segundo anexo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(150);
  const nome = "WhatsApp Image 2026-12-05 at 09.32.11.png";
  cartaoComFalha(doc, nome, false);
  const entrada = doc.getElementById("anexo");

  escolher(win, entrada, [avaliarArquivo(win, nome, "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem precisa ser analisada");

  // A ferramenta repinta o cartão e reconstrói o `File` que continua no input,
  // sem uma nova escolha do usuário. A releitura do input não é anexação nova.
  Object.defineProperty(entrada, "files", {
    value: [avaliarArquivo(win, nome, "image/png", "foto")],
    configurable: true,
  });
  await esperar(1800);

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

test("Copilot · clique no controle nativo tira o alerta mesmo com o cartão ainda montado", async () => {
  const { win, doc } = montarJanela("copilot.microsoft.com", `<div id="raiz-copilot"></div>`, {
    montar(_doc) {
      const host = _doc.createElement("div");
      montarCopilotPlano(host);
      _doc.getElementById("raiz-copilot").appendChild(host);
    },
  });
  await esperar(200);
  const raiz = doc.querySelector(".portal-shell").shadowRoot;
  const chip = raiz.querySelector(".attachment");
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remover anexo");
  chip.appendChild(remover);

  escolher(win, raiz.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o anexo precisa ser analisado");

  // O Copilot mantém a faixa montada depois de remover: a única prova é o
  // clique no controle nativo.
  remover.click();
  await ate(
    () => linhas(doc).length === 0 && !/Risco/.test(aviso(doc)),
    "o alerta do anexo removido não pode continuar: " + linhas(doc).join(" / "),
    4000,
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

/**
 * Prévia pintada como FUNDO CSS: não existe `<img>`. O Gemini faz isso em
 * algumas telas, e a imagem ficava invisível para a captura.
 */
const PREVIA_DE_FUNDO = `
  <div class="conversation-container markdown" data-largura="900" data-altura="800" data-topo="80">
    <div class="anexo-tray" data-largura="380" data-altura="120" data-topo="520" data-esquerda="48">
      <div id="previa-fundo" class="anexo-preview"
           style='background-image: url("https://lh3.googleusercontent.com/previa-fundo");'
           data-largura="150" data-altura="150" data-topo="530" data-esquerda="52"></div>
    </div>
    <div class="text-input-field" data-largura="820" data-altura="200" data-topo="700">
      <rich-textarea data-largura="780" data-altura="80" data-topo="780">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="790"></div>
      </rich-textarea>
      <input id="anexo" type="file" />
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

test("Gemini · prévia pintada como fundo CSS é analisada pelos bytes da própria URL", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", PREVIA_DE_FUNDO, {
    montar(_doc, janela) {
      janela.fetch = () =>
        Promise.resolve({
          ok: true,
          headers: { get: () => "image/png" },
          blob: () => Promise.resolve(new janela.Blob(["bytes-da-previa"], { type: "image/png" })),
        });
    },
  });
  await esperar(200);

  await ate(
    () => linhas(doc).some((linha) => /1 tipo/.test(linha)),
    "a imagem de fundo precisa ser analisada: " + linhas(doc).join(" / "),
    6000,
  );
  assert.equal(eventos.extracoes.length, 1, "uma extração dos bytes da prévia");
});

/**
 * Gemini troca a prévia da primeira página por um ícone genérico e trunca o
 * nome. Sem reconhecer esse cartão como representação, a contagem caía para
 * zero e o alerta de um PDF PRESENTE sumia sozinho.
 */
const HTML_PDF_GEMINI = `
  <div class="conversation-container markdown" data-largura="900" data-altura="800" data-topo="80">
    <div class="text-input-field" data-largura="820" data-altura="260" data-topo="700">
      <div class="file-chip-card" data-largura="140" data-altura="120"
           data-topo="680" data-esquerda="48">
        <div class="pdf-icon" data-largura="40" data-altura="40"></div>
        <span data-largura="120" data-altura="20">sentinela_...cti</span>
        <button aria-label="Remover arquivo"></button>
      </div>
      <rich-textarea data-largura="780" data-altura="80" data-topo="800">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="810"></div>
      </rich-textarea>
      <input id="anexo" type="file" />
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

test("Gemini · alerta do PDF não some enquanto o cartão sem nome legível está presente", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_PDF_GEMINI);
  await esperar(200);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "sentinela_teste_documento_ficticio (1).pdf", "application/pdf", "%PDF-1.4"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o PDF precisa ser analisado");

  await esperar(2500);
  assert.equal(linhas(doc).length, 1, "o PDF continua no aviso: " + linhas(doc).join(" / "));
  assert.match(aviso(doc), /PDF/, "o anexo presente não pode desaparecer do alerta");
});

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
