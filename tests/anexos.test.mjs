/**
 * Testes de integração da captura de anexos (imagem/PDF) do content script.
 *
 * Cada cenário monta um DOM no formato de uma ferramenta (ChatGPT, Gemini,
 * Claude, Copilot), injeta `content.js` e `detectores.js` na janela e entrega
 * arquivos simulados pelos caminhos reais: change no input de arquivo, paste,
 * chip desenhado no compositor sem bytes e falha de extração.
 *
 * O OCR/PDF é substituído pela resposta do service worker (`EXTRAIR_ANEXO`),
 * porque Tesseract/pdf.js exigem navegador. O que estes testes provam é o
 * percurso captura → estado → análise → classificação → bloqueio do envio.
 * A validação nas páginas reais continua obrigatória.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, test } from "node:test";
import { JSDOM } from "jsdom";

const RAIZ = path.resolve(import.meta.dirname, "..");
const DETECTORES = readFileSync(path.join(RAIZ, "extensao/detectores.js"), "utf8");
const CONTENT = readFileSync(path.join(RAIZ, "extensao/content.js"), "utf8");

const TEXTO_CPF = "Ficha do colaborador fictício. CPF: 529.982.247-25";

/** Catálogo como o painel entrega em /api/config (cache local do service worker). */
const CONFIG = {
  monitoramentoAtivo: true,
  sitesAtivos: ["chatgpt", "gemini", "claude", "copilot"],
  regras: [],
  mensagens: {},
  sites: [
    { id: "chatgpt", nome: "ChatGPT", hosts: ["chatgpt.com", "chat.openai.com"], padrao: true },
    { id: "gemini", nome: "Gemini", hosts: ["gemini.google.com"], padrao: true },
    { id: "claude", nome: "Claude", hosts: ["claude.ai"], padrao: true },
    {
      id: "copilot",
      nome: "Copilot",
      hosts: ["copilot.microsoft.com", "copilot.cloud.microsoft", "copilot.com"],
      padrao: true,
    },
  ],
};

const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

// O content script mantém vigias (setInterval) enquanto a janela existir.
// Sem fechar a janela ao fim de cada cenário, o processo de teste não termina.
const janelas = [];
afterEach(async () => {
  while (janelas.length) {
    const win = janelas.pop();
    try {
      win.close();
    } catch (erro) {
      /* janela já descartada */
    }
  }
});

/** Espera até a condição ser verdadeira (ou falha com a mensagem dada). */
async function ate(condicao, mensagem, limite = 4000) {
  const inicio = Date.now();
  while (Date.now() - inicio < limite) {
    if (condicao()) return;
    await esperar(25);
  }
  assert.fail(mensagem);
}

function montarJanela(host, html, opcoes = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://" + host + "/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;
  janelas.push(win);
  const eventos = { enviados: [], alertas: [], extracoes: 0 };
  const respostas = opcoes.respostas || (() => ({ ok: true, texto: TEXTO_CPF }));

  // jsdom não faz layout: o retângulo vem dos atributos usados na fixture.
  win.Element.prototype.getBoundingClientRect = function () {
    const dados = this.dataset || {};
    const largura = Number(dados.largura) || 0;
    const altura = Number(dados.altura) || 0;
    const topo = Number(dados.topo) || 300;
    return {
      width: largura,
      height: altura,
      top: topo,
      left: 40,
      right: 40 + largura,
      bottom: topo + altura,
      x: 40,
      y: topo,
      toJSON() {},
    };
  };

  win.chrome = {
    runtime: {
      id: "teste",
      getURL: (caminho) => "chrome-extension://teste/" + caminho,
      lastError: null,
      onMessage: { addListener() {} },
      sendMessage(mensagem, resposta) {
        const responder = typeof resposta === "function" ? resposta : () => {};
        if (mensagem && mensagem.tipo === "EXTRAIR_ANEXO") {
          eventos.extracoes++;
          const retorno = respostas(mensagem.anexo);
          setTimeout(() => responder(retorno), 10);
          return;
        }
        if (mensagem && mensagem.tipo === "REGISTRAR_ALERTA") {
          eventos.alertas.push(mensagem.alerta);
          responder({ ok: true });
          return;
        }
        if (mensagem && mensagem.tipo === "OBTER_CONFIG") {
          responder({ cache: CONFIG });
          return;
        }
        responder({});
      },
    },
    storage: {
      local: {
        get(_chaves, resposta) {
          resposta({ cacheConfig: CONFIG });
        },
        set() {},
      },
      onChanged: { addListener() {} },
    },
  };

  doc.body.innerHTML = html;
  if (typeof opcoes.montar === "function") opcoes.montar(doc, win);
  win.eval(DETECTORES);
  win.eval(CONTENT);
  return { dom, win, doc, eventos };
}

function arquivo(win, nome, tipo, conteudo = "fictício") {
  return new win.File([conteudo], nome, { type: tipo, lastModified: 1700000000000 });
}

/** Seleciona o arquivo no input como o navegador faria (change não composto). */
function escolher(win, entrada, arquivos) {
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  entrada.dispatchEvent(new win.Event("change", { bubbles: true, cancelable: true }));
}

function banner(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  return host && host.shadowRoot ? host.shadowRoot.textContent : "";
}

function modal(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return null;
  return host.shadowRoot.querySelector(".modal");
}

function clicarEnvio(win, doc, seletor) {
  const botao = doc.querySelector(seletor);
  const evento = new win.MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  botao.dispatchEvent(evento);
  return evento;
}

const HTML_CHATGPT = `
  <form data-largura="820" data-altura="140">
    <div id="prompt-textarea" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <input id="anexo-chatgpt" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>
  </form>`;

const HTML_GEMINI = `
  <div class="text-input-field" data-largura="820" data-altura="150">
    <rich-textarea data-largura="760" data-altura="70">
      <div class="ql-editor" contenteditable="true" data-largura="750" data-altura="60"></div>
    </rich-textarea>
    <button aria-label="Send message" data-largura="40" data-altura="40"></button>
  </div>
  <input id="anexo-gemini" type="file" />`;

const HTML_CLAUDE = `
  <fieldset data-largura="820" data-altura="150">
    <div class="ProseMirror" contenteditable="true" role="textbox"
         aria-label="Write your prompt to Claude"
         data-largura="780" data-altura="60"></div>
    <div data-largura="120" data-altura="40">
      <input id="anexo-claude" type="file" />
    </div>
    <button aria-label="Send Message" data-largura="40" data-altura="40"></button>
  </fieldset>`;

test("ChatGPT: PDF escolhido no input é analisado e o envio passa pelo modal", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  doc.querySelector("form").addEventListener("submit", (evento) => {
    evento.preventDefault();
    eventos.enviados.push("submit");
  });
  await esperar(150);

  escolher(win, doc.getElementById("anexo-chatgpt"), [
    arquivo(win, "ficha.pdf", "application/pdf"),
  ]);

  await ate(() => banner(doc).includes("Risco Alto"), "o PDF deveria gerar risco alto");
  assert.match(banner(doc), /PDF/, "o anexo precisa aparecer no aviso");
  assert.match(banner(doc), /1 tipo/, "o anexo analisado deve mostrar a contagem");

  const envio = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(envio.defaultPrevented, true, "risco alto precisa barrar o envio");
  assert.ok(modal(doc), "o modal de confirmação deveria abrir");
  assert.equal(eventos.enviados.length, 0);

  const enviarMesmoAssim = Array.from(modal(doc).querySelectorAll("button.acao")).find(
    (botao) => botao.textContent === "Enviar mesmo assim",
  );
  enviarMesmoAssim.dispatchEvent(
    new win.MouseEvent("click", { bubbles: true, cancelable: true }),
  );

  await ate(() => eventos.enviados.length === 1, "o envio deveria concluir após a decisão");
});

test("Gemini: arquivo fora do formulário é capturado pelo input do documento", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI);
  await esperar(150);

  escolher(win, doc.getElementById("anexo-gemini"), [
    arquivo(win, "print.png", "image/png"),
  ]);

  await ate(
    () => banner(doc).includes("Risco Alto"),
    "a imagem anexada deveria ser lida mesmo com o input fora do compositor",
  );
  assert.match(banner(doc), /Imagem/);
});

test("Copilot: seleção dentro de Shadow DOM chega ao Sentinela", async () => {
  const { win, doc } = montarJanela("copilot.microsoft.com", "", {
    montar(pagina) {
      const host = pagina.createElement("div");
      pagina.body.appendChild(host);
      const sombra = host.attachShadow({ mode: "open" });
      sombra.innerHTML = `
        <textarea id="userInput" aria-label="Message" data-largura="640" data-altura="60"></textarea>
        <input id="anexo-copilot" type="file" />
        <button data-testid="submit-button" data-largura="40" data-altura="40"></button>`;
    },
  });
  await esperar(200);

  const entrada = doc.querySelector("div").shadowRoot.getElementById("anexo-copilot");
  escolher(win, entrada, [arquivo(win, "relatorio.pdf", "application/pdf")]);

  await ate(
    () => banner(doc).includes("Risco Alto"),
    "change dentro do Shadow DOM deveria ser capturado",
  );
});

test("Claude: imagem colada no compositor é capturada pelo evento paste", async () => {
  const { win, doc } = montarJanela("claude.ai", HTML_CLAUDE);
  await esperar(150);

  const compositor = doc.querySelector(".ProseMirror");
  const evento = new win.Event("paste", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(evento, "clipboardData", {
    value: {
      files: [arquivo(win, "print.png", "image/png")],
      items: [],
      getData: () => "",
    },
  });
  compositor.dispatchEvent(evento);

  await ate(
    () => banner(doc).includes("Risco Alto"),
    "a imagem colada deveria passar pelo OCR local e ser classificada",
  );
});

test("Anexo visível sem bytes mantém o envio bloqueado com estado real de pendência", async () => {
  const html = `
    <div class="text-input-field" data-largura="820" data-altura="150">
      <rich-textarea data-largura="760" data-altura="70">
        <div class="ql-editor" contenteditable="true" data-largura="750" data-altura="60"></div>
      </rich-textarea>
      <div class="file-chip" data-largura="140" data-altura="32"><span>orcamento.pdf</span></div>
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>`;
  const { win, doc, eventos } = montarJanela("gemini.google.com", html);
  await esperar(200);

  const envio = clicarEnvio(win, doc, 'button[aria-label="Send message"]');
  assert.equal(envio.defaultPrevented, true, "o envio não pode concluir sem analisar o anexo");
  assert.match(
    banner(doc),
    /Aguardando a análise do anexo/,
    "o aviso precisa declarar a pendência, não ausência de risco",
  );
  assert.equal(eventos.extracoes, 0, "sem bytes não há extração — e nada é dado como analisado");
});

test("Falha de extração é declarada como não verificada, nunca como sem risco", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    respostas: () => ({ ok: false, erro: "Não foi possível ler a imagem." }),
  });
  await esperar(150);

  escolher(win, doc.getElementById("anexo-chatgpt"), [
    arquivo(win, "print.png", "image/png"),
  ]);

  await ate(
    () => banner(doc).includes("Não foi possível verificar"),
    "a falha precisa ser comunicada de forma explícita",
  );
  assert.match(banner(doc), /falha|Não foi possível ler/, "o anexo deve aparecer em erro");
  assert.doesNotMatch(banner(doc), /Nenhuma detecção/, "falha não é ausência de risco");
});

test("Remover o anexo do compositor descarta o risco que ele havia gerado", async () => {
  const html = `
    <div class="text-input-field" data-largura="820" data-altura="150">
      <rich-textarea data-largura="760" data-altura="70">
        <div class="ql-editor" contenteditable="true" data-largura="750" data-altura="60"></div>
      </rich-textarea>
      <input id="anexo-gemini" type="file" />
      <div class="file-chip" data-largura="140" data-altura="32"><span>ficha.pdf</span></div>
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>`;
  const { win, doc } = montarJanela("gemini.google.com", html);
  const chip = doc.querySelector(".file-chip");
  await esperar(150);

  escolher(win, doc.getElementById("anexo-gemini"), [
    arquivo(win, "ficha.pdf", "application/pdf"),
  ]);

  await ate(() => banner(doc).includes("Risco Alto"), "o PDF anexado deveria gerar risco");
  // O chip precisa ficar visível por ao menos uma leitura do vigia: é a
  // confirmação de que o anexo já foi desenhado ali antes de sumir.
  await esperar(1200);
  assert.match(banner(doc), /PDF/, "o anexo capturado aparece no aviso");

  // O navegador real esvazia o input quando o chip é removido.
  chip.remove();
  Object.defineProperty(doc.getElementById("anexo-gemini"), "files", {
    value: [],
    configurable: true,
  });
  await ate(
    () => !banner(doc).includes("Risco Alto"),
    "depois de removido, o anexo não pode continuar associado à mensagem",
    6000,
  );
});

test("Dois anexos diferentes somam detecções sem perder o primeiro", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    respostas: (anexo) =>
      anexo.tipo === "pdf"
        ? { ok: true, texto: "Token sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3" }
        : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);

  const entrada = doc.getElementById("anexo-chatgpt");
  escolher(win, entrada, [
    arquivo(win, "print.png", "image/png"),
    arquivo(win, "tokens.pdf", "application/pdf"),
  ]);

  await ate(() => eventos.extracoes === 2, "os dois anexos deveriam ser extraídos");
  await ate(
    () => /2 tipos/.test(banner(doc)) || banner(doc).includes("Risco Alto"),
    "os dois anexos deveriam entrar na mesma classificação",
  );
  assert.match(banner(doc), /Imagem/);
  assert.match(banner(doc), /PDF/);
});

const HTML_CHATGPT_ANEXOS = `
  <form data-largura="820" data-altura="140">
    <div id="prompt-textarea" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div id="chips" data-largura="780" data-altura="40"></div>
    <input id="anexo-chatgpt" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>
  </form>`;

/** Chip do anexo como as ferramentas desenham: nome do arquivo visível. */
function desenharChip(doc, nome) {
  const chip = doc.createElement("div");
  chip.className = "file-chip";
  chip.dataset.largura = "140";
  chip.dataset.altura = "32";
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  chip.appendChild(rotulo);
  doc.getElementById("chips").appendChild(chip);
  return chip;
}

test("Trocar um anexo por outro sem esvaziar o compositor descarta o risco antigo", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT_ANEXOS, {
    respostas: (anexo) =>
      anexo.tipo === "pdf"
        ? { ok: true, texto: "Token sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3" }
        : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);

  const entrada = doc.getElementById("anexo-chatgpt");
  escolher(win, entrada, [arquivo(win, "print.png", "image/png")]);
  const chipAntigo = desenharChip(doc, "print.png");

  await ate(() => banner(doc).includes("Risco Alto"), "a imagem deveria gerar risco");
  assert.match(banner(doc), /CPF/);
  assert.match(banner(doc), /Imagem/);

  // Uma leitura do vigia depois do chip desenhado: é ela que confirma que o
  // anexo apareceu na interface e pode ser descartado quando sumir.
  await esperar(1200);

  // O colaborador apaga a imagem e anexa o PDF no lugar. O compositor nunca
  // fica vazio: só a troca do item visível sinaliza a remoção.
  // A ferramenta trunca o nome do PDF no chip ("sentinela_teste_docu…"): o
  // File do input continua sendo a mesma identidade.
  chipAntigo.remove();
  desenharChip(doc, "sentinela_teste_docu….pdf");
  escolher(win, entrada, [
    arquivo(win, "sentinela_teste_documento.pdf", "application/pdf"),
  ]);

  await ate(
    () => banner(doc).includes("PDF") && !banner(doc).includes("Imagem"),
    "o anexo apagado não pode continuar no aviso depois da troca",
    6000,
  );
  assert.doesNotMatch(banner(doc), /CPF/, "as detecções do anexo apagado não podem voltar");
  assert.match(banner(doc), /Token ou chave de API/);
});

test("Anexo apagado não é recapturado pelo input que ainda guarda o arquivo", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT_ANEXOS);
  await esperar(150);

  const entrada = doc.getElementById("anexo-chatgpt");
  escolher(win, entrada, [arquivo(win, "ficha.pdf", "application/pdf")]);
  const chip = desenharChip(doc, "ficha.pdf");

  await ate(() => banner(doc).includes("Risco Alto"), "o PDF deveria gerar risco");
  await esperar(1200);

  // Muitas ferramentas não limpam o input ao remover o chip: o File continua
  // ali e a varredura automática não pode trazê-lo de volta.
  chip.remove();
  await ate(
    () => !banner(doc).includes("PDF"),
    "o anexo removido não pode ficar no aviso",
    6000,
  );
  await esperar(2500);
  assert.doesNotMatch(banner(doc), /PDF/, "o File retido no input não pode ressuscitar o anexo");
  assert.doesNotMatch(banner(doc), /Risco Alto/);
});

/** Chip como o ChatGPT desenha imagem: miniatura dentro do chip + nome. */
function desenharChipComImagem(doc, nome, fonte) {
  const chip = doc.createElement("div");
  chip.className = "file-chip";
  chip.dataset.largura = "140";
  chip.dataset.altura = "32";
  const miniatura = doc.createElement("img");
  miniatura.setAttribute("src", fonte);
  miniatura.setAttribute("alt", nome);
  miniatura.dataset.largura = "48";
  miniatura.dataset.altura = "48";
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  chip.appendChild(miniatura);
  chip.appendChild(rotulo);
  doc.getElementById("chips").appendChild(chip);
  return chip;
}

test("Uma imagem anexada conta uma vez, mesmo com chip, miniatura e File no input", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT_ANEXOS);
  await esperar(150);

  escolher(win, doc.getElementById("anexo-chatgpt"), [
    arquivo(win, "image.png", "image/png"),
  ]);
  desenharChipComImagem(doc, "image.png", "blob:https://chatgpt.com/miniatura-1");

  await ate(() => banner(doc).includes("Risco Alto"), "a imagem deveria gerar risco");
  // Duas leituras do vigia depois do chip desenhado: a contagem não pode subir.
  await esperar(1500);

  const mencoes = banner(doc).split("Imagem").length - 1;
  assert.equal(mencoes, 1, "o mesmo anexo não pode aparecer duas vezes no aviso");
  assert.equal(
    eventos.extracoes,
    1,
    "o mesmo anexo não pode ser extraído duas vezes (chip + miniatura + File)",
  );
});

test("Apagar a imagem e anexar a mesma de novo faz a análise voltar", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT_ANEXOS);
  await esperar(150);

  const entrada = doc.getElementById("anexo-chatgpt");
  escolher(win, entrada, [arquivo(win, "ficha.png", "image/png")]);
  const chip = desenharChip(doc, "ficha.png");

  await ate(() => banner(doc).includes("Risco Alto"), "a imagem deveria gerar risco");
  assert.equal(eventos.extracoes, 1);
  await esperar(1200);

  // A ferramenta mantém o File no input depois de apagar o anexo.
  chip.remove();
  await ate(
    () => !banner(doc).includes("Imagem"),
    "a análise precisa sair junto com o anexo apagado",
    6000,
  );

  // O mesmo arquivo anexado outra vez é analisado de novo, sem recuperar o
  // estado antigo.
  escolher(win, entrada, [arquivo(win, "ficha.png", "image/png")]);
  desenharChip(doc, "ficha.png");
  await ate(
    () => banner(doc).includes("Imagem") && banner(doc).includes("Risco Alto"),
    "o anexo reinserido precisa ser analisado novamente",
    6000,
  );
  assert.equal(eventos.extracoes, 2, "reanexar o mesmo arquivo pede nova análise");
});

// Estrutura do compositor do Claude: o editor (ProseMirror) fica dentro de um
// wrapper e os chips de anexo ficam no fieldset, fora desse wrapper.
const HTML_CLAUDE_ANEXOS = `
  <fieldset data-largura="820" data-altura="200">
    <div id="anexos-claude" data-largura="780" data-altura="60"></div>
    <div data-largura="780" data-altura="80">
      <div class="ProseMirror" contenteditable="true" role="textbox"
           aria-label="Write your prompt to Claude"
           data-largura="780" data-altura="60"></div>
    </div>
    <input id="anexo-claude" type="file" />
    <button aria-label="Send Message" data-largura="40" data-altura="40"></button>
  </fieldset>`;

test("Claude: anexo no fieldset continua analisado depois de a ferramenta esvaziar o input", async () => {
  const { win, doc } = montarJanela("claude.ai", HTML_CLAUDE_ANEXOS);
  await esperar(200);

  const entrada = doc.getElementById("anexo-claude");
  escolher(win, entrada, [arquivo(win, "ficha.pdf", "application/pdf")]);
  // O Claude lê o arquivo e esvazia o input antes de desenhar o chip.
  Object.defineProperty(entrada, "files", { value: [], configurable: true });

  await ate(() => banner(doc).includes("Risco Alto"), "o PDF deveria ser analisado");

  const chip = doc.createElement("div");
  chip.className = "file-chip";
  chip.dataset.largura = "140";
  chip.dataset.altura = "32";
  chip.textContent = "ficha.pdf";
  doc.getElementById("anexos-claude").appendChild(chip);

  // Duas leituras do vigia: o chip fora do pai direto do editor precisa ser
  // reconhecido como o anexo que já estava analisado, não como ausência.
  await esperar(1600);
  assert.match(banner(doc), /PDF/, "o anexo do compositor não pode sumir do aviso");
  assert.match(banner(doc), /Risco Alto/, "a análise do anexo precisa continuar valendo");
});
