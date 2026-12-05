/**
 * Apoio para os testes de estado dos anexos.
 *
 * Monta uma janela jsdom com o content script e o motor de detectores, e
 * simula apenas o que a página faria: seleção por input, colagem, chips
 * desenhados no compositor, remoção de chip, recriação do compositor e
 * navegação. O OCR/PDF continua sendo a resposta do service worker
 * (`EXTRAIR_ANEXO`), com atraso configurável para testar análise pendente.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { JSDOM } from "jsdom";

const RAIZ = path.resolve(import.meta.dirname, "..");
export const DETECTORES = readFileSync(path.join(RAIZ, "extensao/detectores.js"), "utf8");
export const CONTENT = readFileSync(path.join(RAIZ, "extensao/content.js"), "utf8");

export const CONFIG = {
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

export const esperar = (ms) => new Promise((resolver) => setTimeout(resolver, ms));

export const janelas = [];

export function fecharJanelas() {
  while (janelas.length) {
    const win = janelas.pop();
    try {
      win.close();
    } catch (erro) {
      /* janela já descartada */
    }
  }
}

export async function ate(condicao, mensagem, limite = 4000) {
  const inicio = Date.now();
  while (Date.now() - inicio < limite) {
    if (condicao()) return;
    await esperar(25);
  }
  throw new Error(mensagem);
}

export function montarJanela(host, html, opcoes = {}) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "https://" + host + "/",
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const doc = win.document;
  janelas.push(win);

  const eventos = { extracoes: [], alertas: [], respostas: [], diag: [] };
  const respostas = opcoes.respostas || (() => ({ ok: true, texto: "CPF: 529.982.247-25" }));
  const atrasoPadrao = typeof opcoes.atraso === "number" ? opcoes.atraso : 10;
  const atrasoDe = typeof opcoes.atraso === "function" ? opcoes.atraso : () => atrasoPadrao;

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

  if (opcoes.falhaLeitura) {
    win.FileReader = class {
      readAsDataURL() {
        setTimeout(() => {
          if (typeof this.onerror === "function") this.onerror();
        }, 5);
      }
    };
  }

  win.chrome = {
    runtime: {
      id: "teste",
      getURL: (caminho) => "chrome-extension://teste/" + caminho,
      lastError: null,
      onMessage: {
        addListener(fn) {
          win.__listener = fn;
        },
      },
      sendMessage(mensagem, resposta) {
        const responder = typeof resposta === "function" ? resposta : () => {};
        if (mensagem && mensagem.tipo === "EXTRAIR_ANEXO") {
          eventos.extracoes.push(mensagem.anexo.nome + ":" + mensagem.anexo.tipo);
          // Simula worker preso: a resposta nunca chega.
          if (opcoes.semResposta) return;
          const retorno = respostas(mensagem.anexo);
          setTimeout(() => responder(retorno), atrasoDe(mensagem.anexo));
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
          resposta(
            Object.assign(
              { cacheConfig: CONFIG },
              opcoes.diagnostico ? { diagnosticoAnexos: true } : {},
            ),
          );
        },
        set() {},
      },
      onChanged: { addListener() {} },
    },
  };

  doc.body.innerHTML = html;
  if (typeof opcoes.montar === "function") opcoes.montar(doc, win);
  win.eval(DETECTORES);
  win.eval(opcoes.content || CONTENT);
  return { dom, win, doc, eventos };
}

export function arquivo(win, nome, tipo, conteudo = "fictício") {
  return new win.File([conteudo], nome, { type: tipo, lastModified: 1700000000000 });
}

/** Seleciona arquivos no input como o navegador faria. */
export function escolher(win, entrada, arquivos) {
  Object.defineProperty(entrada, "files", { value: arquivos, configurable: true });
  entrada.dispatchEvent(new win.Event("change", { bubbles: true, cancelable: true }));
}

export function colar(win, alvo, arquivos, texto = "") {
  const evento = new win.Event("paste", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(evento, "clipboardData", {
    value: { files: arquivos, items: [], getData: () => texto },
  });
  alvo.dispatchEvent(evento);
  return evento;
}

/** Solta arquivos no compositor, como o drag-and-drop nativo. */
export function soltar(win, alvo, arquivos) {
  const evento = new win.Event("drop", { bubbles: true, cancelable: true, composed: true });
  Object.defineProperty(evento, "dataTransfer", {
    value: { files: arquivos, items: [], types: ["Files"] },
  });
  alvo.dispatchEvent(evento);
  return evento;
}

export function banner(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  return host && host.shadowRoot ? host.shadowRoot.textContent : "";
}

/** Texto do aviso sem o CSS do Shadow DOM. */
export function aviso(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return "";
  return Array.from(host.shadowRoot.querySelectorAll(".conteudo *"))
    .map((elemento) => elemento.textContent)
    .join(" | ");
}

/** Resposta completa do diagnóstico técnico de anexos (apenas metadados). */
export function diagnosticoCompleto(win) {
  let resposta = null;
  if (typeof win.__listener === "function") {
    win.__listener({ tipo: "DIAGNOSTICO_ANEXOS" }, {}, (dados) => {
      resposta = dados || null;
    });
  }
  return resposta;
}

/** Eventos do diagnóstico técnico de anexos (apenas metadados). */
export function diagnostico(win) {
  const resposta = diagnosticoCompleto(win);
  return (resposta && resposta.eventos) || [];
}

export function modal(doc) {
  const host = doc.getElementById("sentinela-governanca-host");
  if (!host || !host.shadowRoot) return null;
  return host.shadowRoot.querySelector(".modal");
}

export function clicarEnvio(win, doc, seletor) {
  const botao = doc.querySelector(seletor);
  const evento = new win.MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
  botao.dispatchEvent(evento);
  return evento;
}

export function avaliarArquivo(win, nome, tipo, conteudo) {
  return arquivo(win, nome, tipo, conteudo);
}

/** Chip de imagem desenhado pela ferramenta dentro da faixa de anexos. */
// jsdom resolve `blob:` como URL relativa; uma data URL é reconhecida pelo
// seletor `img[src^="data:image"]` do content script, como no navegador.
const MINIATURA =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function desenharChipImagem(
  doc,
  id,
  origem = MINIATURA,
  faixa = doc.querySelector(".composer-attachments"),
) {
  const chip = doc.createElement("div");
  chip.className = "attachment";
  chip.dataset.largura = "72";
  chip.dataset.altura = "72";
  const imagem = doc.createElement("img");
  imagem.id = id;
  imagem.src = origem;
  imagem.dataset.largura = "72";
  imagem.dataset.altura = "72";
  chip.appendChild(imagem);
  faixa.appendChild(chip);
  return chip;
}

/** Chip de PDF (só o nome) desenhado pela ferramenta. */
export function desenharChipPdf(doc, nome, faixa = doc.querySelector(".composer-attachments")) {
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
