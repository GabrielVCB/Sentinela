/**
 * Estabilidade da composição de anexos — sequência temporal dos eventos.
 *
 * Esta bateria reproduz os cenários em que o alerta oscilava: re-render do
 * chip, mutações de DOM sem mudança na composição, anexo sem representação
 * visual reconhecível, anexação contada duas vezes (colagem + input) e
 * resultado aplicado depois de mudança visual. Cada teste verifica a ORDEM dos
 * estados, não apenas o texto final do aviso.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  ate,
  avaliarArquivo,
  clicarEnvio,
  colar,
  desenharChipImagem,
  desenharChipPdf,
  diagnostico,
  escolher,
  esperar,
  fecharJanelas,
  modal,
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
    <div class="composer-attachments" data-largura="420" data-altura="72"></div>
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

function escrever(win, doc, texto) {
  const campo = doc.getElementById("prompt");
  campo.textContent = texto;
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
}

const porTipo = (imagem, pdf) => (anexo) => (anexo.tipo === "pdf" ? pdf : imagem);

const eventosDe = (win, nome) =>
  Array.from(diagnostico(win)).filter((item) => item.evento === nome);

function cabecalho(win) {
  return Array.from(diagnostico(win))
    .filter((item) =>
      [
        "ATTACH_DETECTED",
        "FILE_CAPTURED",
        "ANALYSIS_STARTED",
        "ANALYSIS_COMPLETED",
        "RESULT_APPLIED",
        "ATTACHMENT_REMOVED",
        "RESULT_DISCARDED",
        "ANALYSIS_FAILED",
      ].includes(item.evento),
    )
    .map((item) => item.evento);
}

// ---------------------------------------------------------------------------
// 1 e 2 — ciclo completo de um único anexo, com a sequência de estados
// ---------------------------------------------------------------------------

test("1 · imagem: ATTACH_DETECTED → FILE_CAPTURED → ANALYSIS_STARTED → ANALYSIS_COMPLETED → RESULT_APPLIED", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);

  await ate(() => linhas(doc).length === 1, "o anexo entra no aviso");
  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado é aplicado");

  assert.deepEqual(cabecalho(win), [
    "ATTACH_DETECTED",
    "FILE_CAPTURED",
    "ANALYSIS_STARTED",
    "ANALYSIS_COMPLETED",
    "RESULT_APPLIED",
  ]);

  const inicio = eventosDe(win, "ANALYSIS_STARTED")[0];
  const fim = eventosDe(win, "ANALYSIS_COMPLETED")[0];
  assert.equal(inicio.anexo, fim.anexo, "a mesma identidade técnica no ciclo");
  assert.equal(inicio.estadoAnterior, "aguardando");
  assert.equal(inicio.estadoNovo, "analisando");
  assert.equal(fim.estadoNovo, "analisado");
  assert.equal(fim.deteccoes, 1);
  assert.ok(fim.operacao >= 1, "a operação é identificada");
  assert.equal(typeof fim.geracao, "number", "a geração é registrada");

  // Diagnóstico não pode carregar conteúdo, nome de arquivo nem texto extraído.
  const bruto = JSON.stringify(diagnostico(win));
  assert.doesNotMatch(bruto, /print\.png/);
  assert.doesNotMatch(bruto, /529\.982/);
  assert.doesNotMatch(bruto, /foto/);
});

test("2 · PDF: um único ciclo de análise e resultado retido", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => linhas(doc).length === 1, "o PDF entra no aviso");
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o token é detectado");
  assert.equal(eventos.extracoes.length, 1);
  assert.deepEqual(cabecalho(win), [
    "ATTACH_DETECTED",
    "FILE_CAPTURED",
    "ANALYSIS_STARTED",
    "ANALYSIS_COMPLETED",
    "RESULT_APPLIED",
  ]);
});

// ---------------------------------------------------------------------------
// 3, 4, 5 — composição com mais de um arquivo (exemplo do item 5 do pedido)
// ---------------------------------------------------------------------------

test("3 · anexar B preserva A, consolida A+B e cada remoção tira só a sua parte", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  const entrada = doc.getElementById("anexo");

  // 1-2: anexar A e concluir.
  desenharChipImagem(doc, "m1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "a")]);
  await ate(() => /CPF/.test(aviso(doc)), "A analisada");
  const idA = eventosDe(win, "RESULT_APPLIED")[0].anexo;

  // 3-5: anexar B sem invalidar A.
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "tokens.pdf", "application/pdf", "b")]);
  await ate(() => linhas(doc).length === 2, "A e B na composição");
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "B analisada");
  assert.match(aviso(doc), /CPF/, "o resultado de A continua aplicado");
  assert.equal(eventos.extracoes.length, 2, "uma análise por arquivo lógico");

  // 6: consolidado.
  assert.match(aviso(doc), /2 tipos/, "A + B consolidados");

  // 7-8: remover A mantém B.
  doc.querySelector(".attachment").remove();
  await ate(() => linhas(doc).length === 1, "só B permanece", 6000);
  assert.match(linhas(doc)[0], /^PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/, "a contribuição de A saiu");
  assert.match(aviso(doc), /Token ou chave de API/, "B continua");

  // 9-10: remover B zera os resultados dos anexos.
  doc.querySelector(".file-chip").remove();
  await ate(() => linhas(doc).length === 0, "B removido", 6000);
  assert.doesNotMatch(aviso(doc), /Risco/);

  const removidos = eventosDe(win, "ATTACHMENT_REMOVED");
  assert.equal(removidos.length, 2, "cada remoção é registrada");
  assert.equal(removidos[0].anexo, idA, "a primeira remoção é o anexo A");
  assert.equal(removidos[0].estadoNovo, "removido");
  assert.equal(eventos.extracoes.length, 2, "nenhuma reanálise por remoção");
});

// ---------------------------------------------------------------------------
// 6, 7, 8 — ordem de conclusão e mudança visual do chip
// ---------------------------------------------------------------------------

test("6 · OCR concluído depois de o chip ser redesenhado ainda é aplicado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 400 });
  await esperar(150);
  const faixa = doc.querySelector(".composer-attachments");
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração começou");
  assert.match(aviso(doc), /Analisando/);

  // A ferramenta redesenha o cartão: nó novo, URL nova, mesmo anexo.
  const novo = doc.createElement("div");
  novo.className = "attachment";
  novo.dataset.largura = "72";
  novo.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.src = "blob:outra-pintura";
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  novo.appendChild(imagem);
  chip.replaceWith(novo);

  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado é aplicado ao chip novo");
  assert.equal(linhas(doc).length, 1, "um único anexo");
  assert.equal(eventos.extracoes.length, 1, "sem nova operação de leitura");
  assert.ok(faixa.contains(novo));
});

test("7 · PDF concluído antes da imagem não apaga nada", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    atraso: (anexo) => (anexo.tipo === "pdf" ? 20 : 420),
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF conclui primeiro");
  assert.match(aviso(doc), /Analisando/);
  await ate(() => /CPF/.test(aviso(doc)), "a imagem conclui depois");
  assert.equal(linhas(doc).length, 2);
  assert.equal(eventos.extracoes.length, 2);
});

test("8 · imagem concluída antes do PDF mantém as duas contribuições", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    atraso: (anexo) => (anexo.tipo === "pdf" ? 420 : 20),
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)), "a imagem conclui primeiro");
  assert.match(aviso(doc), /Analisando/);
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF conclui depois");
  assert.match(aviso(doc), /CPF/);
});

// ---------------------------------------------------------------------------
// 9, 10, 16 — mutações que não mudam a composição
// ---------------------------------------------------------------------------

test("9 · mutação do DOM sem alteração dos anexos não mexe no resultado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");
  const antes = eventos.extracoes.length;

  for (let i = 0; i < 8; i++) {
    const extra = doc.createElement("div");
    extra.className = "rodape";
    extra.textContent = "linha auxiliar " + i;
    doc.querySelector("form").appendChild(extra);
    await esperar(30);
    extra.remove();
    await esperar(30);
  }
  escrever(win, doc, "Segue o material.");

  await esperar(600);
  assert.equal(linhas(doc).length, 1, "o anexo continua na composição");
  assert.match(aviso(doc), /Risco Alto/, "o risco continua aplicado");
  assert.equal(eventos.extracoes.length, antes, "nenhuma leitura nova");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0, "nada foi removido");
});

/** Cartão de imagem com o nome visível, como o chip da maioria das IAs. */
function cartaoComNome(doc, origem, nome) {
  const cartao = doc.createElement("div");
  cartao.className = "attachment";
  cartao.dataset.largura = "120";
  cartao.dataset.altura = "96";
  const imagem = doc.createElement("img");
  imagem.src = origem;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  const rotulo = doc.createElement("span");
  rotulo.textContent = nome;
  cartao.appendChild(imagem);
  cartao.appendChild(rotulo);
  doc.querySelector(".composer-attachments").appendChild(cartao);
  return cartao;
}

test("10 · miniatura recriada com nome e URL novos não é outro anexo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const chip = cartaoComNome(doc, "blob:primeira", "print.png");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");

  // A ferramenta redesenha o cartão três vezes em menos de 100 ms: URL nova e
  // nome reescrito, mesma quantidade de anexos. Duas leituras no mesmo quadro
  // não são duas confirmações de remoção.
  for (let i = 0; i < 3; i++) {
    chip.replaceChildren();
    const nova = doc.createElement("img");
    nova.src = "blob:pintura-" + i;
    nova.dataset.largura = "72";
    nova.dataset.altura = "72";
    const rotulo = doc.createElement("span");
    rotulo.textContent = "print (" + (i + 1) + ").png";
    chip.appendChild(nova);
    chip.appendChild(rotulo);
    await esperar(25);
  }

  await esperar(900);
  assert.equal(linhas(doc).length, 1, "continua um anexo lógico");
  assert.equal(eventos.extracoes.length, 1, "sem reanálise");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 1);
  assert.match(aviso(doc), /Risco Alto/, "o resultado não foi substituído");
});

test("16 · reconciliações repetidas não alteram o estado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "resultado aplicado");
  const extracoes = eventos.extracoes.length;
  const resultado = eventosDe(win, "RESULT_APPLIED").length;

  for (let ciclo = 0; ciclo < 10; ciclo++) {
    doc.body.appendChild(doc.createElement("span"));
    doc.body.lastElementChild.remove();
    await esperar(120);
  }

  assert.equal(linhas(doc).length, 2, "dois anexos, sem duplicação");
  assert.equal(eventos.extracoes.length, extracoes, "nenhuma leitura extra");
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, resultado, "resultado estável");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

// ---------------------------------------------------------------------------
// 11, 12, 17, 18 — resultado, falha e ausência real de detecção
// ---------------------------------------------------------------------------

test("11 · arquivo sem bytes acessíveis é 'não verificado', nunca 'nenhuma detecção'", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, { falhaLeitura: true });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(
    () => /Não foi possível verificar/.test(aviso(doc)),
    "a falta de leitura precisa ser declarada",
    6000,
  );
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
  assert.deepEqual(cabecalho(win), [
    "ATTACH_DETECTED",
    "FILE_CAPTURED",
    "ANALYSIS_FAILED",
  ]);
  const falha = eventosDe(win, "ANALYSIS_FAILED")[0];
  assert.equal(falha.estadoNovo, "nao-verificado");
  assert.match(falha.motivo, /bytes/);
});

test("12 · falha de OCR mantém o anexo como não verificado", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: false, erro: "OCR indisponível" }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Não foi possível verificar/.test(aviso(doc)), "falha declarada");
  assert.equal(eventosDe(win, "ANALYSIS_FAILED").length, 1);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 0);
  assert.equal(linhas(doc).length, 1);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
});

test("17 · conteúdo sem correspondência só vira 'Nenhuma detecção' depois de concluir", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    atraso: 350,
    respostas: () => ({ ok: true, texto: SEM_DADOS }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "extração iniciada");
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/, "nada de ausência prematura");
  assert.match(aviso(doc), /Analisando/);
  await ate(() => /Nenhuma detecção/.test(aviso(doc)), "conclusão sem detecção");
  assert.equal(linhas(doc).length, 1);
  assert.equal(eventosDe(win, "RESULT_APPLIED").length, 1);
  assert.equal(eventosDe(win, "RESULT_APPLIED")[0].deteccoes, 0);
});

test("18 · risco identificado permanece enquanto o anexo estiver presente", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco identificado");

  for (let i = 0; i < 6; i++) {
    await esperar(400);
    assert.match(aviso(doc), /Risco Alto/, "o alerta não oscila");
    assert.equal(linhas(doc).length, 1);
  }
  assert.equal(eventos.extracoes.length, 1);
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

// ---------------------------------------------------------------------------
// 13, 14, 15 — reanexação, envio pendente e nova conversa
// ---------------------------------------------------------------------------

test("13 · reanexar o mesmo arquivo é uma nova anexação", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "primeira análise");
  const primeiroId = eventosDe(win, "RESULT_APPLIED")[0].anexo;

  chip.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o anexo saiu", 6000);

  desenharChipImagem(doc, "m2");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => eventos.extracoes.length === 2, "nova leitura");
  await ate(() => linhas(doc).length === 1, "o anexo reanexado entra");
  const ids = eventosDe(win, "ATTACH_DETECTED").map((item) => item.anexo);
  assert.notEqual(ids[ids.length - 1], primeiroId, "nova identidade técnica");
});

test("14 · envio durante operação pendente não classifica nem registra alerta", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 350 });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração começou");

  const envio = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(envio.defaultPrevented, true, "o envio é contido");
  assert.equal(eventos.alertas.length, 0, "nada é registrado antes do resultado");
  assert.equal(modal(doc), null);

  await ate(() => /Risco Alto/.test(aviso(doc)), "o resultado chega depois do clique");
  assert.equal(linhas(doc).length, 1, "o anexo pendente não foi perdido");
});

test("15 · nova conversa descarta os resultados da composição anterior", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "risco antes da navegação");

  win.history.pushState({}, "", "/c/outra-conversa");
  doc.body.appendChild(doc.createElement("div"));
  escrever(win, doc, "");

  await ate(() => linhas(doc).length === 0, "a nova conversa não herda anexos", 6000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

// ---------------------------------------------------------------------------
// Identidade: colagem + input da ferramenta = um único anexo
// ---------------------------------------------------------------------------

test("colar e depois selecionar o mesmo arquivo não cria dois anexos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 60 });
  await esperar(150);
  const entrada = doc.getElementById("anexo");

  colar(win, doc.getElementById("prompt"), [
    avaliarArquivo(win, "print.png", "image/png", "mesma-foto"),
  ]);
  await esperar(120);
  // A ferramenta aceita a colagem e o próprio input recebe o mesmo arquivo.
  desenharChipImagem(doc, "m1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "mesma-foto")]);

  await ate(() => /Risco Alto/.test(aviso(doc)), "o anexo é analisado");
  await esperar(400);
  assert.equal(eventos.extracoes.length, 1, "uma única leitura para o mesmo arquivo");
  assert.equal(linhas(doc).length, 1, "um único anexo lógico");
});

// ---------------------------------------------------------------------------
// Anexo sem representação visual reconhecível (Gemini)
// ---------------------------------------------------------------------------

test("imagem analisada sobrevive a um atraso de pintura do chip (Gemini)", async () => {
  const { win, doc, eventos } = montarJanela("gemini.google.com", HTML);
  await esperar(200);
  // A ferramenta demora a desenhar a miniatura: o resultado já existe e não
  // pode ser descartado enquanto a representação não apareceu.
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "captura"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o CPF da imagem é detectado");

  for (let i = 0; i < 5; i++) {
    await esperar(400);
    assert.equal(linhas(doc).length, 1, "o anexo não pode sumir enquanto pinta");
    assert.match(aviso(doc), /Risco Alto/, "o resultado não pode ser descartado");
  }

  // A miniatura chega atrasada e o mesmo resultado continua ligado a ela.
  desenharChipImagem(doc, "m1", "blob:gemini-preview");
  await esperar(600);
  assert.equal(linhas(doc).length, 1, "um único anexo depois da pintura");
  assert.match(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1, "uma única análise");
  assert.equal(eventosDe(win, "ATTACHMENT_REMOVED").length, 0);
});

test("sem qualquer representação por 6 s o anexo não fica preso no aviso", async () => {
  const { win, doc } = montarJanela("gemini.google.com", HTML);
  await esperar(200);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "foto.png", "image/png", "captura"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "o risco aparece");
  await ate(() => linhas(doc).length === 0, "a faixa vazia por tempo demais libera o aviso", 9000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});
