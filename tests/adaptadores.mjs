/**
 * Adaptadores de interface para a bateria padronizada de composição.
 *
 * Cada adaptador descreve APENAS a integração: como o compositor da ferramenta
 * é desenhado no DOM, onde ficam a faixa de anexos, o editor, o input de
 * arquivo e o botão de envio. Nenhum adaptador tem regra de contagem, de risco
 * ou de estado — isso é responsabilidade do gerenciador central do content
 * script, que é o mesmo para todas as plataformas.
 *
 * Os DOMs seguem a estrutura observável de cada ferramenta (ChatGPT com
 * form/#prompt-textarea, Gemini com rich-textarea/Quill dentro do bloco da
 * conversa, Claude com fieldset/ProseMirror e Copilot com o compositor dentro
 * de Shadow DOM).
 */

// Miniatura 1×1: o jsdom não decodifica imagens, então esta origem serve só
// para o seletor `img[src^="data:image"]` reconhecer o chip, como no navegador.
const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function chipImagemEm(doc, faixa, id) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "72";
  chip.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.id = id;
  // Fragmento único por chip: no navegador cada miniatura tem a própria
  // origem; aqui o fragmento evita que origens distintas colidam.
  imagem.src = MINIATURA + "#" + encodeURIComponent(id);
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  faixa.appendChild(chip);
  return chip;
}

function chipPdfEm(doc, faixa, nome) {
  const chip = doc.createElement("div");
  chip.className = "attachment file-chip";
  chip.dataset.largura = "140";
  chip.dataset.altura = "32";
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  chip.appendChild(rotulo);
  faixa.appendChild(chip);
  return chip;
}

const CORPO_CHATGPT = `
  <div class="composer-attachments" data-largura="420" data-altura="72" data-topo="300"></div>
  <div id="prompt-textarea" contenteditable="true" role="textbox"
       data-largura="780" data-altura="60" data-topo="380"></div>
  <input id="upload-chatgpt" type="file" data-testid="upload-input" />
  <button data-testid="send-button" data-largura="40" data-altura="40"></button>`;

export const CHATGPT = {
  id: "chatgpt",
  nome: "ChatGPT",
  host: "chatgpt.com",
  html: `<form class="composer" data-largura="820" data-altura="260" data-topo="300">${CORPO_CHATGPT}</form>`,
  raiz: (doc) => doc.querySelector("form.composer"),
  faixa: (doc) => doc.querySelector(".composer-attachments"),
  editor: (doc) => doc.getElementById("prompt-textarea"),
  arquivo: (doc) => doc.querySelector('input[type="file"]'),
  enviar: (doc) => doc.querySelector('[data-testid="send-button"]'),
  escrever(win, doc, texto) {
    const campo = this.editor(doc);
    campo.textContent = texto;
    campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  },
  chipImagem(doc, id) {
    return chipImagemEm(doc, this.faixa(doc), id);
  },
  chipPdf(doc, nome) {
    return chipPdfEm(doc, this.faixa(doc), nome);
  },
  limpar(doc) {
    this.raiz(doc).innerHTML = CORPO_CHATGPT;
  },
  recriar(doc) {
    this.limpar(doc);
    return this.chipImagem(doc, "recreado");
  },
};

const CORPO_GEMINI = `
  <div class="attachment-strip" data-largura="380" data-altura="72" data-topo="700"></div>
  <rich-textarea data-largura="780" data-altura="80" data-topo="780">
    <div class="ql-editor" contenteditable="true"
         data-largura="770" data-altura="24" data-topo="790"></div>
    <div class="ql-clipboard" contenteditable="true"
         data-largura="0" data-altura="1" data-topo="800"></div>
  </rich-textarea>
  <input type="file" />
  <button aria-label="Send message" data-largura="40" data-altura="40"></button>`;

export const GEMINI = {
  id: "gemini",
  nome: "Gemini",
  host: "gemini.google.com",
  html: `<div class="conversation-container markdown" data-largura="900" data-altura="800" data-topo="80">
      <p>Resposta anterior da IA.</p>
      <div class="text-input-field" data-largura="820" data-altura="200" data-topo="700">${CORPO_GEMINI}</div>
    </div>`,
  raiz: (doc) => doc.querySelector(".text-input-field"),
  faixa: (doc) => doc.querySelector(".attachment-strip"),
  editor: (doc) => doc.querySelector(".ql-editor"),
  arquivo: (doc) => doc.querySelector('input[type="file"]'),
  enviar: (doc) => doc.querySelector('button[aria-label="Send message"]'),
  escrever(win, doc, texto) {
    const campo = this.editor(doc);
    campo.textContent = texto;
    campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  },
  chipImagem(doc, id) {
    return chipImagemEm(doc, this.faixa(doc), id);
  },
  chipPdf(doc, nome) {
    return chipPdfEm(doc, this.faixa(doc), nome);
  },
  limpar(doc) {
    this.raiz(doc).innerHTML = CORPO_GEMINI;
  },
  recriar(doc) {
    this.limpar(doc);
    return this.chipImagem(doc, "recreado");
  },
};

const CORPO_CLAUDE = `
  <div class="attachments" data-largura="420" data-altura="52" data-topo="300"></div>
  <div class="ProseMirror" contenteditable="true"
       data-largura="780" data-altura="60" data-topo="360"></div>
  <input type="file" />
  <button aria-label="Send Message" data-largura="40" data-altura="40"></button>`;

export const CLAUDE = {
  id: "claude",
  nome: "Claude",
  host: "claude.ai",
  html: `<fieldset class="composer-shell" data-largura="820" data-altura="240" data-topo="300">${CORPO_CLAUDE}</fieldset>`,
  raiz: (doc) => doc.querySelector("fieldset.composer-shell"),
  faixa: (doc) => doc.querySelector(".attachments"),
  editor: (doc) => doc.querySelector(".ProseMirror"),
  arquivo: (doc) => doc.querySelector('input[type="file"]'),
  enviar: (doc) => doc.querySelector('button[aria-label="Send Message"]'),
  escrever(win, doc, texto) {
    const campo = this.editor(doc);
    campo.textContent = texto;
    campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  },
  chipImagem(doc, id) {
    return chipImagemEm(doc, this.faixa(doc), id);
  },
  chipPdf(doc, nome) {
    return chipPdfEm(doc, this.faixa(doc), nome);
  },
  limpar(doc) {
    this.raiz(doc).innerHTML = CORPO_CLAUDE;
  },
  recriar(doc) {
    this.limpar(doc);
    return this.chipImagem(doc, "recreado");
  },
};

const CORPO_COPILOT = `
  <div class="chip-strip" data-largura="380" data-altura="72" data-topo="300"></div>
  <textarea id="userInput" data-largura="780" data-altura="60" data-topo="380"></textarea>
  <input type="file" />
  <button data-testid="submit-button" aria-label="Submit"
          data-largura="40" data-altura="40"></button>`;

function sombraCopilot(doc) {
  const host = doc.querySelector(".composer-shell");
  return host && host.shadowRoot ? host.shadowRoot : null;
}

export const COPILOT = {
  id: "copilot",
  nome: "Copilot",
  host: "copilot.microsoft.com",
  html: `<div id="raiz-copilot"></div>`,
  sombra: true,
  // O compositor do Copilot nasce dentro de um Web Component: o `change` do
  // input não atravessa a fronteira do Shadow DOM.
  montar(doc) {
    const host = doc.createElement("div");
    host.className = "composer-shell";
    host.dataset.largura = "820";
    host.dataset.altura = "260";
    host.dataset.topo = "300";
    host.attachShadow({ mode: "open" }).innerHTML = CORPO_COPILOT;
    doc.getElementById("raiz-copilot").appendChild(host);
  },
  raiz: (doc) => doc.querySelector(".composer-shell"),
  faixa: (doc) => {
    const raiz = sombraCopilot(doc);
    return raiz && raiz.querySelector(".chip-strip");
  },
  editor: (doc) => {
    const raiz = sombraCopilot(doc);
    return raiz && raiz.getElementById("userInput");
  },
  arquivo: (doc) => {
    const raiz = sombraCopilot(doc);
    return raiz && raiz.querySelector('input[type="file"]');
  },
  enviar: (doc) => {
    const raiz = sombraCopilot(doc);
    return raiz && raiz.querySelector('[data-testid="submit-button"]');
  },
  escrever(win, doc, texto) {
    const campo = this.editor(doc);
    campo.value = texto;
    campo.dispatchEvent(new win.Event("input", { bubbles: true }));
  },
  chipImagem(doc, id) {
    return chipImagemEm(doc, this.faixa(doc), id);
  },
  chipPdf(doc, nome) {
    return chipPdfEm(doc, this.faixa(doc), nome);
  },
  limpar(doc) {
    sombraCopilot(doc).innerHTML = CORPO_COPILOT;
  },
  recriar(doc) {
    this.limpar(doc);
    return this.chipImagem(doc, "recreado");
  },
};

export const ADAPTADORES = [CHATGPT, GEMINI, CLAUDE, COPILOT];
