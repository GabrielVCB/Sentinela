import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  fecharJanelas,
  montarJanela,
  escolher,
  colar,
  soltar,
  esperar,
  ate,
  arquivo,
  diagnosticoCompleto,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const CPF = "CPF 529.982.247-25";
const TOKEN = "Token sk-ABCDEFGHIJKLMNOPQRST12345";

function avaliarArquivo(win, nome, tipo, conteudo) {
  return arquivo(win, nome, tipo, conteudo);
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

function eventosDe(win, tipo) {
  return diagnosticoCompleto(win).eventos.filter((evento) => evento.evento === tipo);
}

const HTML_GEMINI = `
  <div class="conversation-container markdown" data-largura="900" data-altura="600" data-topo="80">
    <div class="attachment-tray" data-largura="380" data-altura="80" data-topo="620"></div>
    <div class="text-input-field" data-largura="820" data-altura="150" data-topo="700">
      <rich-textarea data-largura="780" data-altura="60" data-topo="720">
        <div class="ql-editor" contenteditable="true"
             data-largura="770" data-altura="24" data-topo="720"></div>
      </rich-textarea>
      <input id="anexo" type="file" />
      <button aria-label="Send message" data-largura="40" data-altura="40"></button>
    </div>
  </div>`;

function chipGemini(doc, id, opcoes = {}) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = opcoes.largura || "160";
  chip.dataset.altura = opcoes.altura || "90";
  chip.dataset.topo = "620";
  if (!opcoes.semImagem) {
    const imagem = doc.createElement("img");
    imagem.id = id;
    imagem.src = opcoes.src || MINIATURA;
    imagem.dataset.largura = opcoes.larguraImagem || "72";
    imagem.dataset.altura = opcoes.alturaImagem || "72";
    chip.appendChild(imagem);
  }
  if (opcoes.texto) {
    const rotulo = doc.createElement("span");
    rotulo.textContent = opcoes.texto;
    chip.appendChild(rotulo);
  }
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remover arquivo");
  chip.appendChild(remover);
  if (opcoes.noCompositor) {
    doc.body.appendChild(chip);
  } else {
    doc.querySelector(".attachment-tray").appendChild(chip);
  }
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

const HTML_CHATGPT = `
  <div class="composer" data-largura="820" data-altura="140" data-topo="700">
    <div class="composer-attachments" data-largura="760" data-altura="110" data-topo="590"></div>
    <div class="ProseMirror" contenteditable="true"
         data-largura="760" data-altura="40" data-topo="730"></div>
    <input id="anexo" type="file" multiple />
    <button aria-label="Send message" data-largura="40" data-altura="40"></button>
  </div>`;

function cartaoChatGPTGeral(doc, opcoes = {}) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = opcoes.largura || "300";
  cartao.dataset.altura = opcoes.altura || "140";
  if (!opcoes.semImagem) {
    const thumb = doc.createElement("div");
    thumb.className = "thumb";
    thumb.dataset.largura = "64";
    thumb.dataset.altura = "64";
    const imagem = doc.createElement("img");
    imagem.id = opcoes.id || "thumb";
    imagem.src = MINIATURA;
    imagem.dataset.largura = "64";
    imagem.dataset.altura = "64";
    thumb.appendChild(imagem);
    cartao.appendChild(thumb);
  }
  const info = doc.createElement("div");
  info.className = "info";
  info.dataset.largura = "200";
  info.dataset.altura = "40";
  const rotulo = doc.createElement("span");
  rotulo.className = "nome";
  rotulo.textContent = opcoes.nome || "";
  info.appendChild(rotulo);
  const estado = doc.createElement("span");
  estado.className = "estado-upload";
  estado.textContent = opcoes.estado || "";
  info.appendChild(estado);
  cartao.appendChild(info);
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remove file");
  cartao.appendChild(remover);
  if (opcoes.visualizar) {
    const visualizar = doc.createElement("button");
    visualizar.setAttribute("aria-label", "Visualizar arquivo");
    cartao.appendChild(visualizar);
  }
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

// ---------------------------------------------------------------------------
// Gemini
// ---------------------------------------------------------------------------

test("Gemini · cartão final com miniatura sem nome mantém o nome do File original e o resultado", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 250,
  });
  await esperar(200);
  const provisorio = chipGemini(doc, "m1", { texto: "WhatsApp Image 2026-12-05 at 10.00.00.jpeg" });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "WhatsApp Image 2026-12-05 at 10.00.00.jpeg", "image/jpeg", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");
  await esperar(200);

  // O Gemini recria o cartão: a miniatura some, o rótulo trunca e não há
  // extensão. Isso não pode apagar a identidade do arquivo original.
  provisorio.remove();
  const final = chipGemini(doc, "m2", {
    texto: "WhatsApp Image 2026-12-05 at 10.0…",
    comNovaMiniatura: true,
  });
  final.dataset.largura = "64";
  final.dataset.altura = "36";
  await esperar(1200);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^ImagemWhatsApp Image 2026/);
  assert.doesNotMatch(atuais.join(" "), /anexo sem nome/i);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.equal(eventos.extracoes.length, 1);
  const registro = diagnosticoCompleto(win).composicao.registros[0];
  assert.equal(registro.nomeDisponivel, true);
  const nome = eventosDe(win, "NOME_ORIGINAL")[0];
  assert.equal(nome.origemNome, "arquivo_original");
});

test("Gemini · miniatura recriada com <img> sem nome depois do upload não gera pendência", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 200,
  });
  await esperar(200);
  const provisorio = chipGemini(doc, "m1", { texto: "" });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-cliente.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");
  await esperar(150);
  provisorio.remove();
  const final = chipGemini(doc, "m2", { texto: "" });
  await esperar(900);
  const pacote = diagnosticoCompleto(win);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.equal(pacote.composicao.pendentes, 0, JSON.stringify(pacote.composicao.pendentesDetalhe));
  assert.equal(pacote.composicao.registros.length, 1);
  assert.equal(pacote.composicao.registros[0].nomeDisponivel, true);
  assert.equal(pacote.foco.anexo, pacote.composicao.registros[0].id);
});

test("Gemini · arquivo sem nome não inventa 'imagem-anexada.png' e conclui o OCR", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "", "image/png", "foto"),
  ]);
  chipGemini(doc, "m1", { texto: "" });
  await ate(() => /Risco Alto/.test(aviso(doc)), "OCR concluído");

  assert.deepEqual(eventos.extracoes, [":imagem"]);
  assert.match(linhas(doc).join(" "), /anexo sem nome/);
  assert.doesNotMatch(linhas(doc).join(" "), /imagem-anexada\.png/);
  const registro = diagnosticoCompleto(win).composicao.registros[0];
  assert.equal(registro.nomeDisponivel, false);
  const criado = eventosDe(win, "REGISTRO_CRIADO")[0];
  assert.equal(criado.nomeDisponivel, false);
  const nome = eventosDe(win, "NOME_ORIGINAL")[0];
  assert.equal(nome.disponivel, false);
  assert.equal(eventosDe(win, "BYTES_SOURCE_SELECTED").length, 1);
  assert.equal(eventosDe(win, "OCR_REQUESTED").length, 1);
  assert.equal(eventosDe(win, "OCR_STARTED").length, 1);
  assert.equal(eventosDe(win, "OCR_FINISHED").length, 1);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 1);
});

test("Gemini · colar imagem no bloco do compositor preserva o File original e analisa", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {});
  await esperar(150);
  const nome = "WhatsApp Image 2026-12-05 at 11.22.33.jpeg";
  const arquivoColado = avaliarArquivo(win, nome, "image/jpeg", "foto");
  colar(win, doc.querySelector(".text-input-field"), [arquivoColado]);
  await esperar(100);
  chipGemini(doc, "m1", { texto: nome });
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");
  assert.deepEqual(eventos.extracoes, [nome + ":imagem"]);
  assert.match(linhas(doc).join(" "), /^ImagemWhatsApp Image 2026/);
});

test("Gemini · soltar imagem no bloco do compositor preserva o File original e analisa", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {});
  await esperar(150);
  const nome = "captura-cliente.jpg";
  soltar(win, doc.querySelector(".text-input-field"), [
    avaliarArquivo(win, nome, "image/jpeg", "foto"),
  ]);
  await esperar(100);
  chipGemini(doc, "m1", { texto: nome });
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");
  assert.deepEqual(eventos.extracoes, [nome + ":imagem"]);
});

test("Gemini · falha definitiva de prévia mostra causa técnica sem esperar prazo máximo", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, { diagnostico: true });
  await esperar(150);
  let tentativasWorker = 0;
  const original = win.chrome.runtime.sendMessage;
  win.chrome.runtime.sendMessage = function (mensagem, resposta) {
    if (mensagem && mensagem.tipo === "BAIXAR_PREVIA") {
      tentativasWorker++;
      resposta({ ok: false, motivo: "origem recusou" });
      return;
    }
    return original.call(this, mensagem, resposta);
  };
  win.fetch = () => Promise.reject(new Error("bloqueado por CORS"));
  win.HTMLCanvasElement.prototype.getContext = () => null;
  Object.defineProperty(win.HTMLImageElement.prototype, "complete", {
    configurable: true,
    get: () => true,
  });
  Object.defineProperty(win.HTMLImageElement.prototype, "naturalWidth", {
    configurable: true,
    get: () => 72,
  });
  Object.defineProperty(win.HTMLImageElement.prototype, "naturalHeight", {
    configurable: true,
    get: () => 72,
  });
  const inicio = Date.now();
  chipGemini(doc, "m1", { src: "https://lh3.googleusercontent.com/previa-bloqueada", texto: "" });
  await ate(() => eventosDe(win, "CAPTURE_VISUAL_FAILED").length === 1, "falha definitiva", 3500);
  const demora = Date.now() - inicio;
  assert.ok(demora < 2500, "não pode esperar o prazo máximo: " + demora + "ms");
  await esperar(600);
  const textos = linhas(doc).join(" ");
  assert.match(textos, /não verificado — /, textos + " | " + JSON.stringify(diagnosticoCompleto(win).composicao.pendentesDetalhe));
  assert.match(textos, /CORS|origem|bloque/i, textos);
  assert.doesNotMatch(textos, /lh3\.googleusercontent/);
  assert.equal(tentativasWorker, 1, "estratégia que falhou definitivamente não se repete");
  const pacote = diagnosticoCompleto(win);
  assert.ok(eventosDe(win, "PREVIA_ESTRATEGIA").length >= 2);
  assert.ok(eventosDe(win, "CAPTURE_VISUAL_FAILED").length >= 1);
  assert.ok(pacote.foco.eventos.length >= 2, JSON.stringify(pacote.foco));
  const bruto = JSON.stringify(pacote.foco);
  assert.doesNotMatch(bruto, /lh3\.googleusercontent/);
  assert.match(bruto, /motivoTecnico|captura|estratégia|estrate/);
});

test("Gemini · leitura de bytes que falha informa causa e não fica como pendência sem nome", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    falhaLeitura: true,
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  chipGemini(doc, "m1", { texto: "foto.png" });
  await ate(() => eventosDe(win, "ANALYSIS_FAILED").length === 1, "falha de leitura registrada", 4000);
  await esperar(300);
  const pacote = diagnosticoCompleto(win);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.match(linhas(doc).join(" "), /foto\.png/);
  assert.match(linhas(doc).join(" "), /não foi possível|falha/i);
  assert.doesNotMatch(linhas(doc).join(" "), /anexo sem nome/i);
  assert.equal(pacote.composicao.pendentes, 0);
  assert.equal(pacote.composicao.registros[0].estado, "nao-verificado");
  assert.ok(pacote.composicao.registros[0].erroTecnico);
  assert.equal(eventosDe(win, "BYTES_FAILED").length, 1);
});

test("Gemini · OCR com falha mantém o arquivo e explica a falha", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    respostas: () => ({ ok: false, codigo: "falha_ocr", erro: "Não foi possível ler a imagem." }),
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  chipGemini(doc, "m1", { texto: "foto.png" });
  await ate(() => eventosDe(win, "ANALYSIS_FAILED").length === 1, "OCR falhou");
  await esperar(300);
  assert.match(linhas(doc).join(" "), /foto\.png/);
  assert.match(linhas(doc).join(" "), /Não foi possível ler a imagem\./);
  assert.match(aviso(doc), /Não foi possível verificar/);
  const pacote = diagnosticoCompleto(win);
  assert.equal(pacote.composicao.registros.length, 1);
  assert.equal(pacote.composicao.registros[0].estado, "nao-verificado");
  const fim = eventosDe(win, "OCR_FINISHED")[0];
  assert.equal(fim.ok, false);
  assert.ok(fim.erroTecnico);
});

test("Gemini · remoção durante a análise descarta o resultado atrasado", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 500,
  });
  await esperar(150);
  const chip = chipGemini(doc, "m1", { texto: "foto.png" });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
  ]);
  await ate(() => eventosDe(win, "OCR_STARTED").length === 1, "OCR iniciado", 2000);
  chip.remove();
  await esperar(1300);
  const pacote = diagnosticoCompleto(win);
  assert.equal(linhas(doc).length, 0, linhas(doc).join(" / "));
  assert.equal(pacote.anexosLogicos, 0);
  assert.doesNotMatch(aviso(doc), /Risco Alto|CPF/);
  assert.ok(eventosDe(win, "RESULT_DISCARDED").length >= 1 || eventosDe(win, "ATTACHMENT_REMOVED").length >= 1);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 0);
});

// ---------------------------------------------------------------------------
// ChatGPT
// ---------------------------------------------------------------------------

test("ChatGPT · cartão grande (600×280) com dois botões mantém uma identidade e estados no mesmo registro", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    atraso: 300,
  });
  await esperar(150);
  const cartao = cartaoChatGPTGeral(doc, {
    largura: "600",
    altura: "280",
    nome: "image.png",
    estado: "Enviando",
    visualizar: true,
  });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "image.png", "image/png", "foto"),
  ]);
  await esperar(100);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 1, "seleção: " + atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/);
  assert.doesNotMatch(atuais[0], /Enviando|Processando|anexado no chat/i);

  // Upload conclui no mesmo cartão; análise ainda pendente.
  cartao.querySelector(".estado-upload").textContent = "Processando";
  await esperar(80);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, "durante envio: " + atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/);
  assert.doesNotMatch(atuais[0], /Enviando|Processando|anexado no chat/i);

  cartao.querySelector(".estado-upload").textContent = "anexado no chat";
  await ate(() => /Risco Alto/.test(aviso(doc)), "analisada");
  await esperar(350);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, "conclusão: " + atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/);
  assert.doesNotMatch(atuais.join(" "), /Enviando|Processando|anexado no chat|imagem-anexada\.png|anexo sem nome/i);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.equal(eventos.extracoes.length, 1);
  assert.equal(diagnosticoCompleto(win).composicao.pendentes, 0);
});

test("ChatGPT · PDF com cartão grande e rótulos transitórios mantém um registro até a conclusão", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    atraso: 300,
    respostas: () => ({ ok: true, texto: TOKEN }),
  });
  await esperar(150);
  const cartao = cartaoChatGPTGeral(doc, {
    largura: "600",
    altura: "280",
    semImagem: true,
    nome: "contrato.pdf",
    estado: "Enviando",
    visualizar: true,
  });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await esperar(100);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 1, "seleção: " + atuais.join(" / "));
  assert.match(atuais[0], /^PDFcontrato\.pdf/);

  cartao.querySelector(".estado-upload").textContent = "Processando contrato.pdf";
  await esperar(80);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, "processando: " + atuais.join(" / "));
  assert.match(atuais[0], /^PDFcontrato\.pdf/);
  assert.doesNotMatch(atuais[0], /Processando|Enviando|anexado no chat/i);

  cartao.querySelector(".estado-upload").textContent = "anexado no chat";
  await ate(() => /Risco Alto/.test(aviso(doc)), "PDF analisado");
  await esperar(350);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^PDFcontrato\.pdf/);
  assert.doesNotMatch(atuais.join(" "), /Processando|Enviando|anexado no chat|anexo sem nome/i);
  assert.deepEqual(eventos.extracoes, ["contrato.pdf:pdf"]);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

test("ChatGPT · dois anexos com o mesmo nome em cartões grandes: contagem 2, remoção e reanexação", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    atraso: 250,
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "curto"),
    avaliarArquivo(win, "foto.png", "image/png", "conteudo maior"),
  ]);
  const primeiro = cartaoChatGPTGeral(doc, {
    largura: "560",
    altura: "260",
    id: "a1",
    nome: "Processando foto.png",
    estado: "Enviando",
    visualizar: true,
  });
  const segundo = cartaoChatGPTGeral(doc, {
    largura: "560",
    altura: "260",
    id: "a2",
    nome: "Enviando foto.png",
    estado: "Processando",
    visualizar: true,
  });
  await ate(() => eventos.extracoes.length === 2, "dois arquivos lidos");
  await esperar(400);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.ok(atuais.every((linha) => /^Imagemfoto\.png/.test(linha)), atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /Processando|Enviando/);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 2);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);

  segundo.remove();
  await ate(() => linhas(doc).length === 1, "só um permanece", 4000);
  assert.match(linhas(doc)[0], /^Imagemfoto\.png/);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 1);

  // Reanexar o mesmo arquivo cria um novo registro lógico e volta a contar 2.
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "curto"),
  ]);
  cartaoChatGPTGeral(doc, {
    largura: "560",
    altura: "260",
    id: "a3",
    nome: "Processando foto.png",
    estado: "Enviando",
    visualizar: true,
  });
  await ate(() => eventos.extracoes.length === 3, "terceira leitura");
  await esperar(400);
  atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 3);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 1);
});

test("ChatGPT · remover todos os anexos oculta o aviso sem clique e sem histórico", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TOKEN } : { ok: true, texto: CPF },
  });
  await esperar(150);
  const imagem = cartaoChatGPTGeral(doc, { id: "a1", nome: "foto.png" });
  const pdf = cartaoChatGPTGeral(doc, { id: "a2", semImagem: true, nome: "contrato.pdf" });
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "dois resultados");
  await esperar(300);

  pdf.remove();
  await ate(() => linhas(doc).length === 1, "PDF removido", 4000);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.doesNotMatch(aviso(doc), /Token/);

  imagem.remove();
  await ate(() => linhas(doc).length === 0, "linhas removidas", 4000);
  await esperar(400);
  assert.doesNotMatch(aviso(doc), /CPF|Token|Risco Alto/);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 2);
  assert.equal(eventos.extracoes.length, 2);
});
