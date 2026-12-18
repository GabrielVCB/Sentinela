/**
 * Bateria do subsistema reconstruído de anexos.
 *
 * Cada cenário percorre o ciclo real da composição — anexar, processar,
 * manter, remover, reanexar — sem recarregar a página. O OCR/PDF é a resposta
 * do service worker, com atraso controlado. A validação nas páginas reais das
 * quatro ferramentas continua sendo necessária e está descrita no relatório.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  CONFIG,
  ate,
  avaliarArquivo,
  clicarEnvio,
  colar,
  desenharChipImagem,
  desenharChipPdf,
  escolher,
  esperar,
  fecharJanelas,
  modal,
  montarJanela,
  soltar,
} from "./ajuda_anexos.mjs";

afterEach(fecharJanelas);

const TEXTO_CPF = "Ficha do colaborador fictício. CPF: 529.982.247-25";
const TEXTO_TOKEN = "token sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3";

const HTML = `
  <form data-largura="820" data-altura="240">
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div class="composer-attachments" data-largura="420" data-altura="72"></div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>
  </form>`;

function escrever(win, doc, texto) {
  const campo = doc.getElementById("prompt");
  campo.textContent = texto;
  campo.dispatchEvent(new win.Event("input", { bubbles: true }));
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

const analisado = (doc) => {
  const atuais = linhas(doc);
  return atuais.length > 0 && atuais.every((linha) => !/lendo|analisando/.test(linha));
};

function limparEntrada(doc) {
  Object.defineProperty(doc.getElementById("anexo"), "files", {
    value: [],
    configurable: true,
  });
}

function porTipo(imagem, pdf) {
  return (anexo) => (anexo.tipo === "pdf" ? pdf : imagem);
}

test("1 · uma imagem é um anexo lógico analisado uma vez", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a imagem deveria ser extraída");
  await ate(() => linhas(doc).length === 1, "uma única linha de anexo");
  assert.equal(linhas(doc).filter((l) => l.startsWith("Imagem")).length, 1);
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
});

test("2 · um PDF é um anexo lógico analisado uma vez", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "o PDF deveria ser extraído");
  await ate(() => linhas(doc).length === 1, "uma única linha de anexo");
  assert.match(linhas(doc)[0], /^PDF/);
});

test("3 · três imagens são três anexos e o indicador não oscila", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 320 });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipImagem(doc, "m2");
  desenharChipImagem(doc, "m3");

  const leituras = [];
  const amostra = setInterval(() => leituras.push(aviso(doc)), 25);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-1.png", "image/png", "a"),
    avaliarArquivo(win, "print-2.png", "image/png", "b"),
    avaliarArquivo(win, "print-3.png", "image/png", "c"),
  ]);

  await ate(() => eventos.extracoes.length === 3, "três extrações independentes");
  await ate(() => linhas(doc).length === 3 && analisado(doc), "três anexos concluídos");
  clearInterval(amostra);

  assert.equal(linhas(doc).filter((l) => l.startsWith("Imagem")).length, 3);
  assert.ok(
    leituras.every((texto) => !/Nenhuma detecção/.test(texto)),
    "o aviso não pode declarar ausência de risco durante a análise",
  );
  assert.ok(
    leituras.every((texto) => !/Analisando [2-9]/.test(texto) || /3 anexos/.test(texto)),
    "a contagem de pendentes nunca pode passar do número de anexos",
  );
});

test("4 · três PDFs são três anexos, sem fundir nomes iguais", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipPdf(doc, "a.pdf");
  desenharChipPdf(doc, "b.pdf");
  desenharChipPdf(doc, "c.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "a.pdf", "application/pdf", "1"),
    avaliarArquivo(win, "b.pdf", "application/pdf", "2"),
    avaliarArquivo(win, "c.pdf", "application/pdf", "3"),
  ]);
  await ate(() => eventos.extracoes.length === 3, "três PDFs extraídos");
  await ate(() => linhas(doc).length === 3, "três linhas de anexo");
  assert.equal(linhas(doc).filter((l) => l.startsWith("PDF")).length, 3);
});

test("5 · imagem e PDF coexistem sem um absorver o outro", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  const chipImagem = desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "os dois anexos extraídos");
  await ate(() => /CPF/.test(aviso(doc)), "o CPF da imagem aparece");

  chipImagem.remove();
  await ate(() => linhas(doc).length === 1, "só o PDF permanece", 6000);
  assert.match(linhas(doc)[0], /^PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/, "o risco da imagem removida sai junto");
});

test("6 · texto, imagem e PDF são consolidados na mesma classificação", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_TOKEN }, { ok: true, texto: TEXTO_CPF }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "ficha.pdf");
  escrever(win, doc, "Segue o material solicitado.");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => linhas(doc).length === 2, "os dois anexos entram");
  await ate(() => /2 tipos/.test(aviso(doc)), "texto e anexos formam um só alerta", 6000);
});

test("7 · remover um arquivo tira apenas as detecções dele", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => linhas(doc).length === 2, "dois anexos listados");
  doc.querySelector(".file-chip").remove();
  await ate(() => linhas(doc).length === 1, "o PDF removido sai do aviso", 6000);
  assert.match(linhas(doc)[0], /^Imagem/);
  assert.doesNotMatch(aviso(doc), /Token ou chave de API/, "o token do PDF removido não fica");
});

test("8 · remover todos os anexos zera o risco de anexo", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "a"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "b"),
  ]);
  await ate(() => linhas(doc).length === 2, "dois anexos");
  chip.remove();
  doc.querySelector(".file-chip").remove();
  limparEntrada(doc);
  await ate(() => linhas(doc).length === 0, "nenhuma linha após remover tudo", 6000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("9 · substituir imagem por PDF analisa só o novo arquivo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)), "a imagem é analisada");

  chip.remove();
  limparEntrada(doc);
  desenharChipPdf(doc, "novo.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "novo.pdf", "application/pdf", "doc-2"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "o PDF novo é extraído");
  await ate(() => linhas(doc).length === 1, "só o PDF novo permanece", 6000);
  assert.match(linhas(doc)[0], /^PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/);
});

test("10 · substituir PDF por imagem analisa só a nova imagem", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_TOKEN }, { ok: true, texto: TEXTO_CPF }),
  });
  await esperar(150);
  const chip = desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => /CPF/.test(aviso(doc)), "o PDF é analisado");

  chip.remove();
  limparEntrada(doc);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "a imagem nova é extraída");
  await ate(() => linhas(doc).length === 1, "só a imagem permanece", 6000);
  assert.match(linhas(doc)[0], /^Imagem/);
  assert.doesNotMatch(aviso(doc), /CPF/, "o risco do PDF substituído sai");
});

test("11 · reanexar o mesmo arquivo inicia nova análise", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const entrada = doc.getElementById("anexo");
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => eventos.extracoes.length === 1, "primeira análise");

  chip.remove();
  limparEntrada(doc);
  await ate(() => linhas(doc).length === 0, "o anexo removido sai", 6000);

  desenharChipImagem(doc, "m2");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto")]);
  await ate(() => eventos.extracoes.length === 2, "o mesmo arquivo é analisado de novo");
  await ate(() => linhas(doc).length === 1, "o anexo reanexado volta ao aviso");
});

test("12 · arquivos com nomes iguais são anexos distintos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipPdf(doc, "doc.pdf");
  desenharChipPdf(doc, "doc.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-a"),
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-b"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "duas extrações");
  await ate(() => linhas(doc).length === 2, "dois anexos lógicos");
});

test("13 · conteúdos iguais em anexações distintas contam duas vezes", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  desenharChipImagem(doc, "m2");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "copia-1.png", "image/png", "mesmo-conteudo"),
    avaliarArquivo(win, "copia-2.png", "image/png", "mesmo-conteudo"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "cada anexação é processada");
  await ate(() => linhas(doc).length === 2, "duas linhas de anexo");
  assert.equal(new Set(eventos.extracoes).size, 2, "duas anexações independentes");
});

test("14 · remover durante o OCR descarta o resultado pendente", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 350 });
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração começou");
  assert.match(aviso(doc), /Analisando/);

  chip.remove();
  limparEntrada(doc);
  await ate(() => linhas(doc).length === 0, "o anexo sai durante a análise", 6000);
  await esperar(500);
  assert.equal(linhas(doc).length, 0, "o callback atrasado não ressuscita o anexo");
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("15 · remover durante a extração de PDF não deixa risco preso", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 350 });
  await esperar(150);
  const chip = desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração do PDF começou");
  chip.remove();
  limparEntrada(doc);
  await esperar(800);
  assert.equal(linhas(doc).length, 0);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("16 · respostas fora de ordem não contaminam a composição atual", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    atraso: (anexo) => (anexo.tipo === "pdf" ? 20 : 450),
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  const chipImagem = desenharChipImagem(doc, "m1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "as duas extrações começaram");
  await ate(() => /Token ou chave de API/.test(aviso(doc)), "o PDF respondeu primeiro");
  chipImagem.remove();
  await ate(() => linhas(doc).length === 1, "a imagem saiu", 6000);
  await esperar(700);
  assert.equal(linhas(doc).length, 1);
  assert.match(linhas(doc)[0], /^PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/);
});

test("17 · falha de processamento é declarada, nunca vira ausência de risco", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: false, erro: "OCR indisponível" }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração tentou rodar");
  await ate(
    () => /Não foi possível verificar/.test(aviso(doc)),
    "a falha precisa ser explicitada",
    6000,
  );
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
  assert.match(linhas(doc)[0], /OCR indisponível/);
});

test("18 · atualização de regras reclassifica sem repetir o OCR", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escrever(win, doc, TEXTO_CPF);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "classificação inicial");
  const extracoes = eventos.extracoes.length;

  win.__listener(
    {
      tipo: "CONFIG_ATUALIZADA",
      cache: Object.assign({}, CONFIG, {
        mensagens: Object.assign({}, CONFIG.mensagens, {
          alto: "Política nova aplicada.",
        }),
      }),
    },
    {},
    () => {},
  );

  await ate(() => /Política nova aplicada/.test(aviso(doc)), "o texto é reclassificado");
  assert.equal(eventos.extracoes.length, extracoes, "nenhum novo OCR");
  assert.equal(linhas(doc).length, 1, "o anexo continua na composição");
});

test("19 · alterar o texto durante o processamento soma as análises", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    atraso: 300,
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  escrever(win, doc, TEXTO_CPF);
  await ate(() => /2 tipos/.test(aviso(doc)), "texto e anexo juntos", 6000);
});

test("20 · envio durante análise pendente espera e depois decide", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 300 });
  await esperar(150);
  desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração começou");

  const envio = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(envio.defaultPrevented, true, "não se envia com análise pendente");
  assert.match(aviso(doc), /Aguardando a análise do anexo/);
  assert.equal(eventos.alertas.length, 0, "nada é registrado antes do resultado");

  await ate(() => analisado(doc), "a análise conclui");
  const segundo = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(segundo.defaultPrevented, true, "risco alto continua exigindo decisão");
  assert.ok(modal(doc), "o modal abre com a classificação final");
});

test("21 · recriar o compositor preserva o anexo e não repete a extração", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  desenharChipImagem(doc, "m1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => analisado(doc), "análise concluída");
  const antes = eventos.extracoes.length;

  const form = doc.querySelector("form");
  const novo = doc.createElement("form");
  novo.dataset.largura = "820";
  novo.dataset.altura = "240";
  novo.innerHTML = `
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div class="composer-attachments" data-largura="420" data-altura="72">
      <div class="attachment" data-largura="72" data-altura="72">
        <img src="blob:re-render" data-largura="72" data-altura="72" />
      </div>
    </div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>`;
  form.replaceWith(novo);

  await esperar(700);
  assert.equal(linhas(doc).length, 1, "o anexo não pode sumir no re-render");
  assert.match(aviso(doc), /Risco Alto/, "o resultado continua válido");
  assert.equal(eventos.extracoes.length, antes, "sem nova extração");
});

test("22 · colar imagem só conta como anexo quando a ferramenta a desenha", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 40 });
  await esperar(150);
  colar(win, doc.getElementById("prompt"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await esperar(400);
  assert.equal(eventos.extracoes.length, 0, "evento de colagem não é anexação");
  assert.match(aviso(doc), /Analisando/, "a colagem aparece como pendência");

  desenharChipImagem(doc, "colado");
  await ate(() => eventos.extracoes.length === 1, "o chip inicia a análise");
  await ate(() => linhas(doc).length === 1, "o anexo colado entra no aviso");
});

test("23 · arrastar e soltar segue a mesma regra da colagem", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 40 });
  await esperar(150);
  soltar(win, doc.getElementById("prompt"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await esperar(350);
  assert.equal(eventos.extracoes.length, 0, "drop não prova anexação");
  desenharChipImagem(doc, "solto");
  await ate(() => eventos.extracoes.length === 1, "o chip desenhado inicia a análise");
  await ate(() => linhas(doc).length === 1, "o anexo solto entra no aviso");
});

test("24 · remover pelo controle nativo da ferramenta tira o risco na hora", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);
  const chip = desenharChipImagem(doc, "m1");
  const remover = doc.createElement("button");
  remover.setAttribute("aria-label", "Remover anexo");
  chip.appendChild(remover);
  remover.addEventListener("click", () => chip.remove());
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto"),
  ]);
  await ate(() => /Risco Alto/.test(aviso(doc)), "anexo analisado");

  remover.click();
  await ate(() => linhas(doc).length === 0, "o risco do anexo sai sem ação no Sentinela", 6000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("25 · adições e remoções repetidas não criam anexos fantasmas", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 20 });
  await esperar(150);
  const entrada = doc.getElementById("anexo");

  for (let ciclo = 1; ciclo <= 3; ciclo++) {
    const chip = desenharChipImagem(doc, "m" + ciclo);
    escolher(win, entrada, [
      avaliarArquivo(win, "print.png", "image/png", "foto-" + ciclo),
    ]);
    await ate(() => linhas(doc).length === 1, `ciclo ${ciclo}: anexo presente`);
    // A remoção só é um ciclo válido depois que a anexação iniciou a extração;
    // esperar só a linha do aviso removia o chip antes da leitura dos bytes.
    await ate(() => eventos.extracoes.length === ciclo, `ciclo ${ciclo}: extração iniciada`);
    chip.remove();
    limparEntrada(doc);
    await ate(() => linhas(doc).length === 0, `ciclo ${ciclo}: anexo removido`, 6000);
  }

  await esperar(600);
  assert.equal(linhas(doc).length, 0, "nenhum anexo fantasma no fim");
  assert.equal(eventos.extracoes.length, 3, "uma extração por anexação efetiva");
});
