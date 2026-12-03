/**
 * Estado da composição: o que o aviso mostra é o que está anexado AGORA.
 *
 * Cada cenário percorre o ciclo real de edição da mensagem: adicionar,
 * analisar, remover, substituir, adicionar de novo — sem recarregar a página e
 * sem esperar prazo nenhum. O OCR/PDF é a resposta do service worker, como no
 * resto da suíte; a validação nas páginas reais continua necessária.
 */
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import {
  CONFIG,
  CONTENT,
  ate,
  arquivo,
  avaliarArquivo,
  banner,
  clicarEnvio,
  colar,
  desenharChipImagem,
  desenharChipPdf,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
  modal,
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

/** Linhas de anexo do aviso (tipo + nome + situação). */
function linhas(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return [];
  return Array.from(host.shadowRoot.querySelectorAll(".anexos .anexo")).map((item) =>
    item.textContent.replace(/\s+/g, " ").trim(),
  );
}

const analisado = (doc) => {
  const atuais = linhas(doc);
  return atuais.length > 0 && atuais.every((linha) => !/lendo|analisando/.test(linha));
};

function aviso(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return "";
  return Array.from(host.shadowRoot.querySelectorAll(".conteudo *"))
    .map((elemento) => elemento.textContent)
    .join(" | ");
}

const porTipo = (imagem, pdf) => (anexo) => (anexo.tipo === "pdf" ? pdf : imagem);

test("texto sem anexo não cria anexo nem pede extração", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  escrever(win, doc, TEXTO_CPF);

  await ate(() => aviso(doc).includes("Risco Alto"), "o CPF digitado deveria gerar risco");
  assert.equal(eventos.extracoes.length, 0, "nenhum anexo existe na composição");
  assert.deepEqual(linhas(doc), [], "a lista de anexos precisa ficar vazia");
});

test("uma imagem é um único anexo, analisado uma única vez", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_CPF }),
  });
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [arquivo(win, "print.png", "image/png")]);

  await ate(() => eventos.extracoes.length === 1, "a imagem deveria ser extraída");
  await ate(() => linhas(doc).length === 1, "a imagem deveria aparecer uma vez no aviso");
  assert.equal(eventos.extracoes.length, 1, "a imagem não pode ser extraída duas vezes");
  assert.match(linhas(doc)[0], /Imagem/);
});

test("texto e imagem somam detecções na mesma classificação", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);

  escrever(win, doc, TEXTO_CPF);
  escolher(win, doc.getElementById("anexo"), [arquivo(win, "print.png", "image/png")]);

  await ate(() => linhas(doc).length === 1, "a imagem deveria entrar na composição");
  await ate(
    () => /2 tipos/.test(aviso(doc)),
    "texto e imagem precisam ser classificados juntos",
  );
});

test("duas imagens e um PDF são três anexos, sem duplicar", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print-1.png", "image/png", "foto-1"),
    avaliarArquivo(win, "print-2.png", "image/png", "foto-2"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1"),
  ]);

  await ate(() => eventos.extracoes.length === 3, "os três anexos deveriam ser extraídos");
  await ate(() => linhas(doc).length === 3, "o aviso precisa listar três anexos");
  assert.equal(linhas(doc).filter((linha) => linha.startsWith("Imagem")).length, 2);
  assert.equal(linhas(doc).filter((linha) => linha.startsWith("PDF")).length, 1);
});

test("dois arquivos com o mesmo nome são anexos distintos", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-a"),
    avaliarArquivo(win, "doc.pdf", "application/pdf", "conteudo-b"),
  ]);

  await ate(() => eventos.extracoes.length === 2, "os dois PDFs deveriam ser analisados");
  await ate(() => linhas(doc).length === 2, "o aviso precisa listar dois anexos");
});

test("remover um de dois anexos tira só o risco do removido", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);

  const chipImagem = desenharChipImagem(doc, "miniatura-1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc-1"),
  ]);

  await ate(() => eventos.extracoes.length === 2, "os dois anexos deveriam ser extraídos");
  await ate(() => linhas(doc).length === 2, "o aviso deveria listar os dois anexos");
  await ate(() => /CPF/.test(aviso(doc)), "o CPF da imagem deveria aparecer");

  chipImagem.remove();

  await ate(
    () => linhas(doc).length === 1,
    "só o anexo removido deveria sair da composição",
    6000,
  );
  assert.match(linhas(doc)[0], /PDF/, "o PDF continua anexado");
  assert.doesNotMatch(aviso(doc), /CPF/, "a detecção da imagem removida não pode ficar");
});

test("remover todos os anexos zera o risco", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  const chip = desenharChipImagem(doc, "miniatura-1");
  desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => linhas(doc).length === 2, "os dois anexos deveriam aparecer");
  await ate(() => analisado(doc), "as duas análises deveriam concluir");

  chip.remove();
  doc.querySelector(".file-chip").remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });

  await ate(() => linhas(doc).length === 0, "sem anexo não pode sobrar linha de anexo", 6000);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("substituir imagem por PDF analisa só o novo arquivo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);

  const chipImagem = desenharChipImagem(doc, "miniatura-1");
  const entrada = doc.getElementById("anexo");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto-1")]);
  await ate(() => /CPF/.test(aviso(doc)), "a imagem deveria ser analisada");

  chipImagem.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  desenharChipPdf(doc, "novo.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "novo.pdf", "application/pdf", "doc-2")]);

  await ate(() => eventos.extracoes.length === 2, "o PDF novo deveria ser extraído");
  await ate(() => linhas(doc).length === 1, "só o PDF novo deveria permanecer", 6000);
  assert.match(linhas(doc)[0], /PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/, "o risco da imagem substituída precisa sair");
});

test("substituir PDF por imagem analisa só a nova imagem", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    respostas: porTipo({ ok: true, texto: TEXTO_TOKEN }, { ok: true, texto: TEXTO_CPF }),
  });
  await esperar(150);

  const entrada = doc.getElementById("anexo");
  const chipPdf = desenharChipPdf(doc, "ficha.pdf");
  escolher(win, entrada, [avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1")]);
  await ate(() => linhas(doc).length === 1, "o PDF deveria entrar na composição");
  await ate(() => analisado(doc), "a análise do PDF deveria concluir");

  chipPdf.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  desenharChipImagem(doc, "miniatura-1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto-1")]);

  await ate(() => eventos.extracoes.length === 2, "a imagem nova deveria ser extraída");
  await ate(() => linhas(doc).length === 1, "só a imagem deveria permanecer", 6000);
  assert.match(linhas(doc)[0], /Imagem/);
});

test("reanexar o mesmo arquivo volta a ser analisado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  const entrada = doc.getElementById("anexo");
  const chip = desenharChipImagem(doc, "miniatura-1");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto-1")]);
  await ate(() => linhas(doc).length === 1, "a imagem deveria aparecer");
  await ate(() => analisado(doc), "a análise da imagem deveria concluir");

  chip.remove();
  Object.defineProperty(entrada, "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "a imagem removida deveria sair", 6000);

  desenharChipImagem(doc, "miniatura-2");
  escolher(win, entrada, [avaliarArquivo(win, "print.png", "image/png", "foto-1")]);

  await ate(() => eventos.extracoes.length === 2, "o mesmo arquivo precisa ser analisado de novo");
  await ate(() => linhas(doc).length === 1, "o anexo reanexado deveria voltar ao aviso");
});

test("remover o anexo durante o OCR descarta o resultado pendente", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 320 });
  await esperar(150);

  const chip = desenharChipImagem(doc, "miniatura-1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração deveria começar");
  assert.match(aviso(doc), /Analisando/, "o aviso precisa declarar a análise em andamento");

  chip.remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });
  await ate(() => linhas(doc).length === 0, "o anexo removido deveria sair do aviso", 6000);

  // A resposta do OCR ainda vai chegar: não pode ressuscitar o risco.
  await esperar(500);
  assert.equal(linhas(doc).length, 0);
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
  assert.equal(eventos.extracoes.length, 1, "não há nova extração para o anexo removido");
});

test("remover um PDF durante a extração não deixa risco para trás", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 320 });
  await esperar(150);

  const chip = desenharChipPdf(doc, "ficha.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração do PDF deveria começar");

  chip.remove();
  Object.defineProperty(doc.getElementById("anexo"), "files", { value: [], configurable: true });
  await esperar(700);

  assert.equal(linhas(doc).length, 0, "o PDF removido não pode continuar no aviso");
  assert.doesNotMatch(aviso(doc), /Risco Alto/);
});

test("resultado assíncrono fora de ordem não contamina a composição atual", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, {
    atraso: (anexo) => (anexo.tipo === "pdf" ? 20 : 400),
    respostas: porTipo({ ok: true, texto: TEXTO_CPF }, { ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);

  const chipImagem = desenharChipImagem(doc, "miniatura-1");
  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => eventos.extracoes.length === 2, "as duas extrações começaram");

  // O PDF responde primeiro e a imagem é removida antes de responder.
  await ate(() => linhas(doc).length >= 1, "o PDF deveria aparecer no aviso");
  chipImagem.remove();
  await ate(() => linhas(doc).length === 1, "a imagem deveria sair", 6000);
  await esperar(600); // a resposta atrasada da imagem chega agora

  assert.equal(linhas(doc).length, 1, "só o PDF continua anexado");
  assert.match(linhas(doc)[0], /PDF/);
  assert.doesNotMatch(aviso(doc), /CPF/, "o resultado atrasado da imagem foi descartado");
});

test("falha de leitura do arquivo é declarada como não verificada", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, { falhaLeitura: true });
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);

  await ate(
    () => /Não foi possível verificar/.test(aviso(doc)),
    "a falha de leitura não pode virar ausência de risco",
    6000,
  );
  assert.doesNotMatch(aviso(doc), /Nenhuma detecção/);
});

test("digitar enquanto o anexo é processado soma as duas análises", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML, {
    atraso: 250,
    respostas: () => ({ ok: true, texto: TEXTO_TOKEN }),
  });
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);
  escrever(win, doc, TEXTO_CPF);

  await ate(() => /2 tipos/.test(aviso(doc)), "texto e anexo precisam entrar juntos", 6000);
});

test("envio durante análise pendente espera o resultado e depois decide", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML, { atraso: 260 });
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a extração deveria começar");

  const envio = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(envio.defaultPrevented, true, "não se envia com anexo ainda não analisado");
  assert.match(aviso(doc), /Aguardando a análise do anexo/);
  assert.equal(eventos.alertas.length, 0, "nada é registrado antes de concluir a análise");

  await ate(() => analisado(doc), "a análise do anexo deveria concluir");
  const segundo = clicarEnvio(win, doc, '[data-testid="send-button"]');
  assert.equal(segundo.defaultPrevented, true, "risco alto continua exigindo decisão");
  assert.ok(modal(doc), "o modal de decisão deveria abrir com a classificação final");
});

test("recriar o compositor não perde o anexo já analisado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  desenharChipImagem(doc, "miniatura-1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);
  await ate(() => eventos.extracoes.length === 1, "a imagem deveria ser extraída");
  await ate(() => analisado(doc), "a análise deveria concluir");
  const antes = eventos.extracoes.length;

  // A ferramenta redesenha o compositor inteiro (re-render da conversa).
  const form = doc.querySelector("form");
  const novo = doc.createElement("form");
  novo.dataset.largura = "820";
  novo.dataset.altura = "240";
  novo.innerHTML = `
    <div id="prompt" contenteditable="true" role="textbox"
         data-largura="780" data-altura="60"></div>
    <div class="composer-attachments" data-largura="420" data-altura="72">
      <div class="attachment" data-largura="72" data-altura="72">
        <img src="blob:foto" data-largura="72" data-altura="72" />
      </div>
    </div>
    <input id="anexo" type="file" />
    <button data-testid="send-button" data-largura="40" data-altura="40">Enviar</button>`;
  form.replaceWith(novo);

  await esperar(600);
  assert.equal(linhas(doc).length, 1, "o anexo não pode sumir no re-render");
  assert.match(aviso(doc), /Risco Alto/, "o risco do anexo continua válido");
  assert.equal(eventos.extracoes.length, antes, "o anexo não pode ser analisado de novo");
});

test("trocar de conversa descarta os anexos da conversa anterior", async () => {
  const { win, doc } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  desenharChipImagem(doc, "miniatura-1");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);
  await ate(() => linhas(doc).length === 1, "a imagem deveria aparecer");

  win.history.pushState({}, "", "/c/outra-conversa");
  doc.body.appendChild(doc.createElement("div"));
  escrever(win, doc, "");

  await ate(() => linhas(doc).length === 0, "a nova conversa não herda anexos", 6000);
});

test("reinjetar a extensão na aba não duplica o anexo existente", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "ficha.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => linhas(doc).length === 1, "o PDF deveria aparecer");
  const antes = eventos.extracoes.length;

  // O service worker reinjeta o content script na aba já aberta.
  win.eval(CONTENT);

  await esperar(800);
  assert.equal(linhas(doc).length, 1, "o rascunho restaurado continua sendo um anexo");
  assert.equal(eventos.extracoes.length, antes + 1, "a reinjeção analisa o anexo restaurado");
});

test("atualização de política reanalisa o texto sem repetir o OCR do anexo", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  desenharChipImagem(doc, "miniatura-1");
  escrever(win, doc, TEXTO_CPF);
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "print.png", "image/png", "foto-1"),
  ]);
  await ate(() => linhas(doc).length === 1, "a imagem deveria entrar na composição");
  await ate(() => /Risco Alto/.test(aviso(doc)), "o conjunto deveria ser classificado");
  const extracoes = eventos.extracoes.length;

  win.__listener(
    {
      tipo: "CONFIG_ATUALIZADA",
      cache: Object.assign({}, CONFIG, {
        mensagens: Object.assign({}, CONFIG.mensagens, {
          alto: "Mensagem atualizada pela política nova.",
        }),
      }),
    },
    {},
    () => {},
  );

  await ate(
    () => /Mensagem atualizada pela política nova/.test(aviso(doc)),
    "o texto deve ser reclassificado com a política atual",
  );
  assert.equal(eventos.extracoes.length, extracoes, "o anexo não é relido sem necessidade");
  assert.equal(linhas(doc).length, 1, "o anexo continua na composição");
});

test("colar uma imagem não apaga o PDF já anexado", async () => {
  const { win, doc, eventos } = montarJanela("chatgpt.com", HTML);
  await esperar(150);

  desenharChipPdf(doc, "tokens.pdf");
  escolher(win, doc.getElementById("anexo"), [
    avaliarArquivo(win, "tokens.pdf", "application/pdf", "doc-1"),
  ]);
  await ate(() => linhas(doc).length === 1, "o PDF deveria aparecer");

  colar(win, doc.getElementById("prompt"), [avaliarArquivo(win, "print.png", "image/png", "foto-1")]);
  // A ferramenta aceita a colagem e desenha o chip: a imagem passa a integrar
  // a composição (sem chip, ela nem chega a ser extraída).
  desenharChipImagem(doc, "print-colado");

  await ate(() => eventos.extracoes.length === 2, "a imagem colada deveria ser extraída");
  await ate(() => linhas(doc).length === 2, "o PDF anterior continua na composição");
  assert.equal(linhas(doc).filter((linha) => linha.startsWith("PDF")).length, 1);
  assert.equal(linhas(doc).filter((linha) => linha.startsWith("Imagem")).length, 1);
});
