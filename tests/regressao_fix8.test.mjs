/**
 * Regressões da rodada 5.0.8-fix8:
 *
 *   I   — ChatGPT: miniatura, estado ("Enviando"/"Processando") e nome do
 *         MESMO cartão nunca geram registros nem pendências extras;
 *   II  — Gemini: o cartão definitivo sem miniatura/nome legível continua
 *         representando o registro original; o resultado sobrevive à troca;
 *   III — rastreamento por anexo no diagnóstico (bytes, OCR, resultado,
 *         remoção e erro técnico sanitizado).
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

/**
 * Cartão observado no upload real: miniatura (quando imagem), rótulo com
 * estado ("Processando arquivo.png"), status de interface e DOIS botões
 * (remover + visualizar). As duas representações do mesmo cartão não podem
 * virar dois anexos/pendências.
 */
function cartaoTransitorio(doc, id, texto, opcoes = {}) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "300";
  cartao.dataset.altura = "140";
  cartao.dataset.topo = "280";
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
  info.dataset.altura = "40";
  const rotulo = doc.createElement("span");
  rotulo.className = "nome";
  rotulo.textContent = texto;
  info.appendChild(rotulo);
  const estado = doc.createElement("span");
  estado.className = "estado-upload";
  estado.textContent = opcoes.estado || "";
  info.appendChild(estado);
  if (opcoes.falha) {
    const falha = doc.createElement("div");
    falha.className = "falha";
    falha.textContent = "Falha no upload";
    info.appendChild(falha);
  }
  cartao.appendChild(info);
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remove file");
  cartao.appendChild(remover);
  const visualizar = doc.createElement("button");
  visualizar.setAttribute("aria-label", "Visualizar arquivo");
  cartao.appendChild(visualizar);
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("ChatGPT · imagem: 'Processando' + miniatura sem nome = UM anexo em todas as transições", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    atraso: 250,
  });
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  escolher(win, entrada, [avaliarArquivo(win, "image.png", "image/png", "foto")]);

  // A ferramenta desenha o cartão transitório depois da seleção do File.
  const cartao = cartaoTransitorio(doc, "m1", "Processando image.png", {
    estado: "Enviando",
  });
  await esperar(350);

  let atuais = linhas(doc);
  assert.equal(atuais.length, 1, "um único registro lógico: " + atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/, atuais[0]);
  assert.doesNotMatch(
    atuais.join(" "),
    /Processando|ImagemEnviando|PDFEnviando|anexado no chat|anexo sem nome/i,
    "estado de interface não vira anexo",
  );
  assert.match(atuais[0], /enviando…/, "o mesmo registro mostra o estado de envio");

  // O cartão muda para "Enviando ..." sem trocar de arquivo.
  cartao.querySelector(".nome").textContent = "Enviando image.png";
  await esperar(350);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/);
  assert.match(atuais[0], /enviando…/);

  // Upload conclui: mesmo registro, agora com o resultado.
  cartao.querySelector(".nome").textContent = "image.png";
  cartao.querySelector(".estado-upload").textContent = "";
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(500);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^Imagemimage\.png/);
  assert.equal(eventos.extracoes.length, 1, "uma única leitura do arquivo");
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1, "uma única identidade lógica");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

test("ChatGPT · PDF: 'Processando contrato.pdf' é o mesmo anexo, sem pendência extra", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "contrato.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  const cartao = cartaoTransitorio(doc, "icone", "Processando contrato.pdf", {
    semImagem: true,
    estado: "Processando",
  });
  await ate(() => /Risco Alto/.test(aviso(doc)), "o PDF é analisado");
  await esperar(400);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /^PDFcontrato\.pdf/);
  assert.doesNotMatch(atuais.join(" "), /Processando|anexo sem nome|documento\.pdf/i);
  assert.deepEqual(eventos.extracoes, ["contrato.pdf:pdf"]);

  cartao.querySelector(".nome").textContent = "contrato.pdf";
  await esperar(400);
  atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
});

test("ChatGPT · dois arquivos distintos com o mesmo nome continuam sendo DOIS anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "curto"),
    avaliarArquivo(win, "foto.png", "image/png", "conteudo maior"),
  ]);
  const primeiro = cartaoTransitorio(doc, "a1", "foto.png");
  const segundo = cartaoTransitorio(doc, "a2", "foto.png");

  await ate(() => eventos.extracoes.length === 2, "os dois arquivos são lidos");
  await esperar(500);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 2, "dois cartões distintos = dois anexos: " + atuais.join(" / "));
  assert.ok(atuais.every((linha) => /^Imagemfoto\.png/.test(linha)), atuais.join(" / "));

  // Mudar o rótulo de um cartão não pode unir nem duplicar os dois.
  primeiro.querySelector(".nome").textContent = "Processando foto.png";
  await esperar(400);
  atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 2);
  assert.equal(eventos.extracoes.length, 2);

  // Remover um preserva o outro.
  segundo.remove();
  await ate(() => linhas(doc).length === 1, "só um anexo permanece", 4000);
  assert.match(linhas(doc)[0], /^Imagemfoto\.png/);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 1);
});

test("ChatGPT · cartão recriado, falha de upload, remoção e reanexação mantêm a contagem", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
  });
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  const antigo = cartaoTransitorio(doc, "m1", "Processando foto.png");
  await esperar(350);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));

  // Re-render: outro nó, outro id, mesmo arquivo e mesmo estado.
  const novo = cartaoTransitorio(doc, "m2", "Enviando foto.png");
  antigo.replaceWith(novo);
  await esperar(500);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));

  // Falha de upload no mesmo cartão: continua UM anexo, agora em falha.
  novo.querySelector(".nome").textContent = "Processando foto.png";
  const falha = doc.createElement("div");
  falha.className = "falha";
  falha.textContent = "Falha no upload";
  novo.querySelector(".info").appendChild(falha);
  await esperar(500);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.match(linhas(doc)[0], /falha no upload/i);

  // Remoção real pelo DOM e pelo input.
  novo.remove();
  limparInput(entrada);
  await ate(() => linhas(doc).length === 0, "o anexo sai", 4000);
  const host = doc.getElementById("sentinela-governanca-host");
  await ate(() => host.style.display === "none", "o aviso é ocultado", 2000);

  // Reanexar cria um único registro novo.
  escolher(win, entrada, [avaliarArquivo(win, "foto.png", "image/png", "foto")]);
  cartaoTransitorio(doc, "m3", "Processando foto.png");
  await ate(() => /Risco Alto/.test(aviso(doc)) && linhas(doc).length === 1, "reanexado", 4000);
  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 1);
  assert.equal(eventos.extracoes.length, 2, "uma leitura por anexação");
});

test("ChatGPT · imagem + PDF com rótulos transitórios são exatamente DOIS anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML_CHATGPT, {
    diagnostico: true,
    respostas: (anexo) =>
      anexo.tipo === "pdf" ? { ok: true, texto: TEXTO_TOKEN } : { ok: true, texto: TEXTO_CPF },
  });
  await esperar(150);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "foto"),
    avaliarArquivo(win, "doc.pdf", "application/pdf", "%PDF-1.4 fictício"),
  ]);
  const foto = cartaoTransitorio(doc, "m1", "Processando foto.png");
  const pdf = cartaoTransitorio(doc, "pdf", "Enviando doc.pdf", { semImagem: true });
  await ate(() => /CPF/.test(aviso(doc)) && /Token/.test(aviso(doc)), "dois resultados");
  await esperar(400);
  let atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.startsWith("Imagemfoto.png")), atuais.join(" / "));
  assert.ok(atuais.some((linha) => linha.startsWith("PDFdoc.pdf")), atuais.join(" / "));
  assert.doesNotMatch(atuais.join(" "), /Processando|anexado no chat|anexo sem nome/i);

  foto.querySelector(".nome").textContent = "foto.png";
  pdf.querySelector(".nome").textContent = "doc.pdf";
  await esperar(400);
  atuais = linhas(doc);
  assert.equal(atuais.length, 2, atuais.join(" / "));
  assert.equal(eventos.extracoes.length, 2);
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

function chipImagemGemini(doc, id, src = MINIATURA, nome = "", faixa = doc.querySelector(".attachment-tray")) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "160";
  chip.dataset.altura = "90";
  chip.dataset.topo = "620";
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

/** Cartão final do Gemini: sem miniatura, nome truncado e botão de ícone. */
function chipFinalIcone(doc, opcoes = {}) {
  const cartao = doc.createElement("div");
  cartao.className = opcoes.classe || "attachment";
  cartao.dataset.largura = opcoes.largura || "40";
  cartao.dataset.altura = opcoes.altura || "28";
  cartao.dataset.topo = "640";
  const nome = doc.createElement("span");
  nome.textContent = opcoes.texto || "foto_cliente_…";
  cartao.appendChild(nome);
  const remover = doc.createElement("div");
  remover.setAttribute("role", "button");
  remover.setAttribute("aria-label", "Remover imagem");
  cartao.appendChild(remover);
  (opcoes.pai || doc.querySelector(".conversation-container")).insertBefore(
    cartao,
    doc.querySelector(".text-input-field"),
  );
  return cartao;
}

function rotearPreviaNoFundo(win, dados, contador) {
  const original = win.chrome.runtime.sendMessage;
  win.chrome.runtime.sendMessage = function (mensagem, resposta) {
    if (mensagem && mensagem.tipo === "BAIXAR_PREVIA") {
      if (contador) contador.baixarPrevia = (contador.baixarPrevia || 0) + 1;
      resposta({ ok: true, mime: "image/png", dados });
      return;
    }
    return original.call(this, mensagem, resposta);
  };
}

test("Gemini · miniatura vira cartão sem imagem/nome legível: resultado permanece e não há segunda identidade", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 300,
  });
  await esperar(200);
  const faixa = doc.querySelector(".attachment-tray");
  const temporario = chipImagemGemini(doc, "m1", MINIATURA, "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-cliente.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");
  await esperar(200);

  // Fim do carregamento: sem <img>, nome truncado, botão role=button e cartão
  // menor que a antiga caixa mínima de 48×32.
  temporario.remove();
  const final = chipFinalIcone(doc, { classe: "attachment", texto: "print_cl…" });
  await esperar(1400);

  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /print-cliente\.png/);
  assert.match(aviso(doc), /Risco Alto/, "o resultado não pode desaparecer no carregamento");
  assert.equal(eventos.extracoes.length, 1, "uma única leitura do arquivo");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.equal(eventosDe(win, "ATTACH_DETECTED").length, 1);
  assert.ok(final.isConnected);
});

test("Gemini · cartão final sem classe de anexo é reconhecido pelo controle de remover", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 300,
  });
  await esperar(200);
  const temporario = chipImagemGemini(doc, "m1", MINIATURA, "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-cliente.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");

  temporario.remove();
  chipFinalIcone(doc, { classe: "chip-final", texto: "arquivo_sem_nome" });
  await esperar(1500);

  assert.equal(linhas(doc).length, 1, linhas(doc).join(" / "));
  assert.match(aviso(doc), /Risco Alto/, "o cartão reconhecido preserva o registro");
  assert.equal(eventos.extracoes.length, 1);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.ok(eventosDe(win, "VINCULO_CARTAO").length >= 1, "o vínculo fica no diagnóstico");
});

test("Gemini · prévia capturada vira cartão final sem imagem e mantém nome real e resultado", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 300,
  });
  await esperar(200);
  rotearPreviaNoFundo(win, "data:image/png;base64," + win.btoa("bytes-da-previa"));
  const provisorio = chipImagemGemini(doc, "previa-1", "https://lh3.googleusercontent.com/previa-x", "");
  await ate(() => eventos.extracoes.length === 1, "a prévia chega ao OCR");
  assert.match(aviso(doc), /Analisando|analisando/);

  provisorio.remove();
  const final = doc.createElement("div");
  final.className = "attachment";
  final.dataset.largura = "40";
  final.dataset.altura = "28";
  final.dataset.topo = "640";
  const rotulo = doc.createElement("span");
  rotulo.textContent = "print-cliente.png";
  final.appendChild(rotulo);
  const remover = doc.createElement("div");
  remover.setAttribute("role", "button");
  remover.setAttribute("aria-label", "Remover imagem");
  final.appendChild(remover);
  doc.querySelector(".conversation-container").insertBefore(
    final,
    doc.querySelector(".text-input-field"),
  );

  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado", 4000);
  await esperar(1200);
  const atuais = linhas(doc);
  assert.equal(atuais.length, 1, atuais.join(" / "));
  assert.match(atuais[0], /print-cliente\.png/);
  assert.doesNotMatch(atuais.join(" "), /imagem-anexada\.png/);
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

test("Gemini · bytes do File original chegam ao OCR e o diagnóstico rastreia uma única imagem", async () => {
  const contador = {};
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    respostas: () => ({ ok: true, texto: TEXTO_CPF }),
  });
  await esperar(200);
  rotearPreviaNoFundo(win, "data:image/png;base64," + win.btoa("nao-deveria-ser-usado"), contador);
  chipImagemGemini(doc, "m1", "https://lh3.googleusercontent.com/previa-x", "");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-cliente.png", "image/png", "foto-original"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "a imagem é analisada");
  await esperar(400);

  assert.equal(eventos.extracoes.length, 1);
  assert.equal(contador.baixarPrevia || 0, 0, "o File original evita buscar a miniatura");

  const pacote = diagnosticoCompleto(win);
  assert.ok(pacote.foco && pacote.foco.anexo, "há um anexo em foco no diagnóstico");
  const rastreio = pacote.foco.eventos || [];
  const nomes = rastreio.map((item) => item.evento);
  for (const esperado of [
    "ATTACH_DETECTED",
    "FILE_CAPTURED",
    "BYTES_READING",
    "BYTES_READY",
    "ANALYSIS_STARTED",
    "OCR_STARTED",
    "OCR_FINISHED",
    "ANALYSIS_COMPLETED",
    "RESULT_APPLIED",
  ]) {
    assert.ok(nomes.includes(esperado), "evento ausente no rastreio: " + esperado);
  }
  assert.ok(rastreio.every((item) => item.anexo === pacote.foco.anexo), "só um anexo no foco");

  const leituraInicio = rastreio.find((item) => item.evento === "BYTES_READING");
  const leituraFim = rastreio.find((item) => item.evento === "BYTES_READY");
  const ocrInicio = rastreio.find((item) => item.evento === "OCR_STARTED");
  const ocrFim = rastreio.find((item) => item.evento === "OCR_FINISHED");
  assert.equal(leituraInicio.origemBytes, "arquivo original");
  assert.ok(leituraFim.leituraFimEm >= leituraInicio.leituraInicioEm);
  assert.ok(ocrFim.ocrFimEm >= ocrInicio.ocrInicioEm);
  assert.equal(ocrFim.ok, true);
  assert.equal(ocrFim.caracteres, TEXTO_CPF.length);
  const resultado = rastreio.find((item) => item.evento === "RESULT_APPLIED");
  assert.equal(resultado.etapa, "resultado_ocr");

  const bruto = JSON.stringify(pacote);
  assert.doesNotMatch(bruto, /print-cliente\.png/);
  assert.doesNotMatch(bruto, /529\.982/);
  assert.doesNotMatch(bruto, /googleusercontent/);
});

test("Gemini · remover durante a análise descarta o OCR atrasado e não reaplica o resultado", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML_GEMINI, {
    diagnostico: true,
    atraso: 500,
  });
  await esperar(200);
  const entrada = doc.getElementById("anexo");
  const chip = chipImagemGemini(doc, "m1", MINIATURA, "print.png");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => eventos.extracoes.length === 1, "OCR iniciado");

  chip.remove();
  limparInput(entrada);
  await ate(() => linhas(doc).length === 0, "anexo removido", 4000);
  await esperar(900);

  assert.equal(linhas(doc).length, 0, "resultado atrasado não recria o anexo");
  assert.doesNotMatch(aviso(doc), /Risco Alto|CPF/);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 0);
  const descartado = eventosDe(win, "RESULT_DISCARDED");
  assert.ok(descartado.length >= 1, "o descarte fica registrado");
  assert.match(descartado[0].motivo, /removido|substituída|composição/i);
  assert.ok(eventosDe(win, "ATTACHMENT_REMOVED").length >= 1);
  assert.ok(eventosDe(win, "OCR_FINISHED").some((item) => item.ok === false));
});

test("Gemini · falha de captura dos bytes é explícita, sanitizada e vira 'não verificado'", async () => {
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
  chipImagemGemini(doc, "m1", "https://lh3.googleusercontent.com/sem-bytes", "");
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha declarada", 7000);
  await esperar(600);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
  assert.match(linhas(doc).join(" "), /não verificado/i);
  assert.equal(linhas(doc).length, 1);

  const falhas = eventosDe(win, "CAPTURE_VISUAL_FAILED")
    .concat(eventosDe(win, "CAPTURE_VISUAL_DEFERRED"), eventosDe(win, "anexo-nao-verificado"));
  assert.ok(falhas.length >= 1);
  assert.ok(falhas[falhas.length - 1].etapa, "a etapa exata da falha fica registrada");
  const bruto = JSON.stringify(diagnosticoCompleto(win));
  assert.doesNotMatch(bruto, /googleusercontent/);
  assert.doesNotMatch(bruto, /sem-bytes/);
});
