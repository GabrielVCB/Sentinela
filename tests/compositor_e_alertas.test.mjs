/**
 * Compositor e posicionamento do aviso.
 *
 * Cobre as duas regressões que não apareciam nos testes de estado:
 *
 * 1. Gemini — o `.ql-editor` real fica dentro do bloco da conversa (uma
 *    "região de mensagem") e era descartado por ancestralidade, enquanto o
 *    `.ql-clipboard` do Quill (0×1, contenteditable) parecia candidato. O
 *    compositor precisa ser reconhecido e o nó auxiliar ignorado.
 * 2. Aviso — o painel ficava sobre a faixa de anexos. Ele precisa ficar
 *    inteiramente fora da área interativa (editor + chips + botões).
 *
 * Colagem sem chip também é coberta: o evento paste não é prova de anexação,
 * então nada é extraído nem entra no risco até a ferramenta desenhar o anexo.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  CONFIG,
  arquivo,
  ate,
  clicarEnvio,
  colar,
  desenharChipImagem,
  desenharChipPdf,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const TEXTO_CPF = "Ficha do colaborador fictício. CPF: 529.982.247-25";

const HTML_CHATGPT = `
  <form data-largura="820" data-altura="240">
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div class="composer-attachments" data-largura="420" data-altura="72"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>
  </form>`;

/** DOM do Gemini: editor Quill dentro do bloco da conversa + clipboard 0×1. */
const htmlGemini = (topo = 700) => `
  <div class="conversation-container markdown" data-largura="900" data-altura="600" data-topo="80">
    <p>Resposta anterior da IA.</p>
    <div class="text-input-field" data-largura="820" data-altura="120" data-topo="${topo}">
      <rich-textarea data-largura="780" data-altura="80" data-topo="${topo + 10}">
        <div class="ql-editor ql-blank textarea" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="${topo + 15}"></div>
        <div class="ql-clipboard" contenteditable="true"
             data-largura="0" data-altura="1" data-topo="${topo + 40}"></div>
      </rich-textarea>
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

function aviso(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return "";
  return Array.from(host.shadowRoot.querySelectorAll(".conteudo *"))
    .map((elemento) => elemento.textContent)
    .join(" | ");
}

function linhas(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return [];
  return Array.from(host.shadowRoot.querySelectorAll(".anexos .anexo")).map((item) =>
    item.textContent.replace(/\s+/g, " ").trim(),
  );
}

function hostDoAviso(doc) {
  return doc.getElementById("sentinela-governanca-host");
}

function escrever(win, elemento, texto) {
  elemento.textContent = texto;
  elemento.dispatchEvent(new win.Event("input", { bubbles: true }));
}

function estadoDoCampo(win) {
  let resposta = null;
  win.__listener({ tipo: "VERIFICAR_CAMPO" }, {}, (dados) => {
    resposta = dados;
  });
  return resposta;
}

test("Gemini: o .ql-editor real é reconhecido mesmo dentro da região de mensagem", async () => {
  const { win, doc } = montarJanela("gemini.google.com", htmlGemini());
  await esperar(200);

  const estado = estadoDoCampo(win);
  assert.equal(estado.site, "Gemini", "a página deveria ser identificada como Gemini");
  assert.equal(
    estado.encontrado,
    true,
    "o compositor precisa ser reconhecido; antes o .ql-editor era descartado por ancestralidade",
  );

  const editor = doc.querySelector(".ql-editor");
  escrever(win, editor, TEXTO_CPF);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o texto digitado no .ql-editor deveria ser analisado");
});

test("Gemini: o .ql-clipboard do Quill não é confundido com o compositor", async () => {
  const { win, doc } = montarJanela("gemini.google.com", htmlGemini());
  await esperar(200);

  // Quill guarda a cópia interna aqui: nada disso foi digitado pelo colaborador.
  escrever(win, doc.querySelector(".ql-clipboard"), TEXTO_CPF);
  await esperar(500);
  assert.equal(
    /Risco Alto/.test(aviso(doc)),
    false,
    "texto dentro do .ql-clipboard não pode virar risco",
  );

  escrever(win, doc.querySelector(".ql-editor"), TEXTO_CPF);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o campo monitorado é o .ql-editor");
});

test("Gemini: nova conversa (DOM recriado) volta a ser reconhecida", async () => {
  const { win, doc } = montarJanela("gemini.google.com", htmlGemini());
  await esperar(200);

  const container = doc.querySelector(".conversation-container");
  container.innerHTML = `
    <p>Nova conversa.</p>
    <div class="text-input-field" data-largura="820" data-altura="120" data-topo="700">
      <rich-textarea data-largura="780" data-altura="80" data-topo="710">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="715"></div>
        <div class="ql-clipboard" contenteditable="true"
             data-largura="0" data-altura="1" data-topo="740"></div>
      </rich-textarea>
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>`;
  await esperar(400);

  assert.equal(estadoDoCampo(win).encontrado, true, "o compositor recriado precisa ser encontrado");
  escrever(win, doc.querySelector(".ql-editor"), TEXTO_CPF);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o texto da nova conversa deveria ser analisado");
});

test("colar imagem sem chip: nada é extraído, nada entra no risco e o item desaparece", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(200);

  colar(win, doc.getElementById("prompt"), [
    arquivo(win, "recorte.png", "image/png", "foto-nao-anexada"),
  ]);
  await esperar(2200);

  assert.equal(
    eventos.extracoes.length,
    0,
    "a colagem não pode iniciar a análise antes de a ferramenta anexar o arquivo",
  );
  assert.deepEqual(linhas(doc), [], "a imagem não anexada não faz parte da composição");
  assert.equal(/Risco Alto/.test(aviso(doc)), false, "não há risco de arquivo que não foi anexado");
});

test("colar imagem aceita pela plataforma (com chip) entra na análise uma única vez", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(200);

  colar(win, doc.getElementById("prompt"), [arquivo(win, "recorte.png", "image/png", "foto-1")]);
  const chip = desenharChipImagem(doc, "recorte-chip");

  await ate(() => eventos.extracoes.length === 1, "a imagem desenhada deveria ser extraída");
  await ate(() => linhas(doc).length === 1, "a imagem deveria aparecer no aviso");
  await ate(() => /Risco Alto/.test(aviso(doc)), "o conteúdo da imagem deveria ser classificado");

  // Sem duplicata: um arquivo físico, um item.
  await esperar(300);
  assert.equal(linhas(doc).filter((linha) => linha.startsWith("Imagem")).length, 1);
  assert.equal(eventos.extracoes.length, 1);

  // Remover pelo controle da própria ferramenta tira a contribuição do risco.
  chip.remove();
  await ate(() => linhas(doc).length === 0, "remover o chip deveria remover o anexo do aviso");
  await esperar(200);
  assert.equal(/Risco Alto/.test(aviso(doc)), false, "o risco do anexo removido não pode continuar");
});

test("colagem provisória não prende o envio", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(200);

  colar(win, doc.getElementById("prompt"), [arquivo(win, "recorte.png", "image/png", "foto-2")]);
  const evento = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(
    evento.defaultPrevented,
    false,
    "um arquivo que a plataforma não anexou não pode bloquear o envio",
  );
});

test("aviso fica acima do compositor e não encobre editor, chips nem botões", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(200);

  escrever(win, doc.getElementById("prompt"), TEXTO_CPF);

  const host = hostDoAviso(doc);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o aviso deveria aparecer");
  await ate(() => host.style.bottom !== "", "o aviso deveria ser posicionado");

  const topoDoCompositor = 300; // data-topo do formulário nos testes
  const bordaInferior = win.innerHeight - parseFloat(host.style.bottom);
  const altura = parseFloat(host.style.maxHeight) || 0;

  assert.ok(
    bordaInferior <= topoDoCompositor,
    "a borda inferior do aviso precisa ficar acima do compositor (e dos chips)",
  );
  assert.ok(bordaInferior - altura >= 0, "o conteúdo precisa caber na janela");
  assert.equal(host.style.top, "", "ancorado pela base quando fica acima");

  // O compositor cresce/anda na página: o aviso precisa acompanhar.
  const formulario = doc.querySelector("form");
  formulario.dataset.topo = "200";
  formulario.dataset.altura = "340";
  win.dispatchEvent(new win.Event("resize"));
  await ate(
    () => win.innerHeight - parseFloat(host.style.bottom) <= 200,
    "o aviso deveria subir junto com o compositor",
  );
  const bordaNova = win.innerHeight - parseFloat(host.style.bottom);
  assert.ok(bordaNova <= 200, "a borda continua acima do topo novo do compositor");
  assert.ok(
    bordaNova - parseFloat(host.style.maxHeight) >= 0,
    "o conteúdo continua dentro da janela depois da mudança de altura",
  );
});

test("com pouco espaço acima, o aviso desce para baixo do compositor", async () => {
  const html = `
    <form data-largura="820" data-altura="120" data-topo="40">
      <div id="prompt" contenteditable="true" role="textbox"
           data-largura="780" data-altura="60" data-topo="50"></div>
      <div class="composer-attachments" data-largura="420" data-altura="32"></div>
      <button data-testid="send-button" data-largura="40" data-altura="40"></button>
    </form>`;
  const { win, doc } = montarJanela("chatgpt.com", html);
  await esperar(200);

  escrever(win, doc.getElementById("prompt"), TEXTO_CPF);
  const host = hostDoAviso(doc);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o aviso deveria aparecer");
  await ate(() => host.style.top !== "", "o aviso deveria ser posicionado abaixo");

  assert.equal(host.style.bottom, "", "sem âncora na base quando fica abaixo");
  assert.ok(
    parseFloat(host.style.top) >= 160,
    "o aviso começa depois da borda inferior do compositor",
  );
});

test("anexo analisado com regras antigas é identificado como desatualizado", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML_CHATGPT);
  await esperar(200);

  desenharChipImagem(doc, "ficha-chip");
  await esperar(100);
  escolher(win, doc.getElementById("anexo"), [
    arquivo(win, "ficha.png", "image/png", "foto-3"),
  ]);
  await ate(() => linhas(doc).length === 1, "o anexo deveria aparecer no aviso");
  await ate(() => /Risco Alto/.test(aviso(doc)), "o anexo deveria ser analisado");

  win.__listener(
    {
      tipo: "CONFIG_ATUALIZADA",
      cache: Object.assign({}, CONFIG, {
        regras: [{ nome: "Regra fictícia", area: "pessoal", risco: "baixo", padrao: "xyz" }],
      }),
    },
    {},
    () => {},
  );

  await ate(
    () => /regras anteriores/.test(aviso(doc)),
    "a classificação antiga precisa ser declarada como feita com as regras anteriores",
  );
  assert.equal(linhas(doc).length, 1, "o arquivo continua na composição");
});
