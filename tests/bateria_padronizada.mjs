/**
 * Bateria única de composição, executável em qualquer adaptador de plataforma.
 *
 * A mesma sequência de operações é repetida no DOM de cada ferramenta (ChatGPT,
 * Gemini, Claude, Copilot) e o resultado esperado é o MESMO: uma imagem
 * anexada = um anexo analisado; o alerta reflete apenas o que está na
 * composição agora. O que muda entre plataformas é só o adaptador de
 * interface — nunca a contagem, o estado ou a classificação.
 *
 * Cada cenário declara o resultado esperado ANTES da execução (quantidade de
 * anexos, tipos, extrações locais, categorias presentes/ausentes e painel).
 * A resposta do OCR/PDF é o service worker: aqui ela vem de `EXTRAIR_ANEXO`,
 * com atraso configurável por cenário.
 */
import assert from "node:assert/strict";
import { after, test } from "node:test";

import {
  CONFIG,
  arquivo,
  ate,
  colar,
  escolher,
  esperar,
  fecharJanelas,
  montarJanela,
  soltar,
} from "./ajuda_anexos.mjs";

const TEXTOS = {
  cpf: "Ficha do colaborador fictício. CPF: 529.982.247-25",
  token: "token sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3",
  email: "contato: maria.souza@exemplo-ficticio.com.br",
  neutro: "Reunião de equipe às 10h na sala 3.",
};

/** Conteúdo fictício do arquivo, para a resposta do OCR ser previsível. */
function conteudoDoAnexo(anexo) {
  try {
    return Buffer.from(String((anexo && anexo.dados) || ""), "base64").toString("utf8").trim();
  } catch (erro) {
    return "";
  }
}

function criarContexto(ad, opcoes = {}) {
  const { win, doc, eventos } = montarJanela(
    ad.host,
    ad.html,
    Object.assign(
      {
        // O compositor do adaptador vem primeiro; o cenário pode desenhar um
        // rascunho restaurado logo depois (recarregar a página).
        montar: (documento, janela) => {
          if (typeof ad.montar === "function") ad.montar(documento, janela);
          if (typeof opcoes.aoMontar === "function") {
            opcoes.aoMontar(documento, janela, ad);
          }
        },
        respostas: (anexo) => ({
          ok: true,
          texto: TEXTOS[conteudoDoAnexo(anexo)] || TEXTOS.neutro,
        }),
      },
      opcoes,
    ),
  );

  let contador = 0;

  function raizDoAviso() {
    const host = doc.getElementById("sentinela-governanca-host");
    return host && host.shadowRoot ? host.shadowRoot : null;
  }

  /** Linhas de anexo do aviso, como o colaborador as vê. */
  function linhas() {
    const raiz = raizDoAviso();
    if (!raiz) return [];
    return Array.from(raiz.querySelectorAll(".anexos .anexo")).map((item) =>
      item.textContent.replace(/\s+/g, " ").trim(),
    );
  }

  function aviso() {
    const raiz = raizDoAviso();
    if (!raiz) return "";
    return Array.from(raiz.querySelectorAll(".conteudo *"))
      .map((elemento) => elemento.textContent)
      .join(" | ");
  }

  function contarTipos(lista) {
    const totais = {};
    lista.forEach((linha) => {
      const tipo = /^PDF/.test(linha) ? "PDF" : /^Imagem/.test(linha) ? "Imagem" : "Outro";
      totais[tipo] = (totais[tipo] || 0) + 1;
    });
    return totais;
  }

  function limparInput() {
    const entrada = ad.arquivo(doc);
    if (!entrada) return;
    Object.defineProperty(entrada, "files", { value: [], configurable: true });
  }

  function anexarLote(itens) {
    const chips = itens.map((item) =>
      item.tipo === "pdf"
        ? ad.chipPdf(doc, item.nome)
        : ad.chipImagem(doc, "chip-" + item.nome + "-" + ++contador),
    );
    const arquivos = itens.map((item) =>
      arquivo(
        win,
        item.nome,
        item.tipo === "pdf" ? "application/pdf" : "image/png",
        item.conteudo || "neutro",
      ),
    );
    escolher(win, ad.arquivo(doc), arquivos);
    return chips;
  }

  function anexarImagem(nome, conteudo = "neutro") {
    return anexarLote([{ nome, tipo: "imagem", conteudo }])[0];
  }

  function anexarPdf(nome, conteudo = "neutro") {
    return anexarLote([{ nome, tipo: "pdf", conteudo }])[0];
  }

  function remover(chips) {
    (Array.isArray(chips) ? chips : [chips]).forEach((chip) => {
      if (chip) chip.remove();
    });
    limparInput();
  }

  async function aguardarAnexos(quantidade, limite = 9000) {
    await ate(
      () => linhas().length === quantidade,
      `esperava ${quantidade} anexo(s) no aviso e encontrou ${linhas().length}: ${linhas().join(" / ")}`,
      limite,
    );
    await ate(
      () => linhas().every((linha) => !/lendo|analisando|aguardando/.test(linha)),
      `a análise dos anexos precisa concluir: ${linhas().join(" / ")}`,
      limite,
    );
  }

  async function aguardarExtracao(quantidade, limite = 9000) {
    await ate(
      () => eventos.extracoes.length >= quantidade,
      `esperava ${quantidade} extração(ões) e viu ${eventos.extracoes.length}`,
      limite,
    );
  }

  function enviar() {
    const botao = ad.enviar(doc);
    assert.ok(botao, "o adaptador precisa de um botão de envio");
    const evento = new win.MouseEvent("click", { bubbles: true, cancelable: true, composed: true });
    botao.dispatchEvent(evento);
    return evento;
  }

  function modalAberto() {
    const raiz = raizDoAviso();
    return Boolean(raiz && raiz.querySelector(".modal"));
  }

  function atualizarRegras(regras) {
    win.__listener(
      {
        tipo: "CONFIG_ATUALIZADA",
        cache: Object.assign({}, CONFIG, { regras }),
      },
      {},
      () => {},
    );
  }

  async function verificar(esperado) {
    if (esperado.estabilizar === false) {
      // Cenários de carregamento: não há quiescência a esperar, só o estado
      // imediato que o aviso precisa declarar.
      await esperar(esperado.espera || 1500);
    } else {
      await aguardarAnexos(esperado.anexos);
      await esperar(80); // deixa o último redesenho do aviso concluir
    }
    const atuais = linhas();
    assert.equal(atuais.length, esperado.anexos, "quantidade de anexos lógicos");
    if (esperado.tipos) assert.deepEqual(contarTipos(atuais), esperado.tipos, "tipos na composição");
    if (typeof esperado.extracoes === "number") {
      assert.equal(eventos.extracoes.length, esperado.extracoes, "extrações locais executadas");
    }
    const texto = aviso();
    (esperado.contem || []).forEach((trecho) => {
      assert.ok(texto.includes(trecho), `esperava "${trecho}" no aviso: ${texto}`);
    });
    (esperado.sem || []).forEach((trecho) => {
      assert.ok(!texto.includes(trecho), `"${trecho}" não podia aparecer: ${texto}`);
    });
    if (esperado.painel) {
      assert.ok(texto.includes(esperado.painel), `esperava o painel "${esperado.painel}": ${texto}`);
    }
    return { linhas: atuais, texto };
  }

  return {
    ad,
    win,
    doc,
    eventos,
    anexarImagem,
    anexarPdf,
    anexarLote,
    remover,
    limparInput,
    aguardarAnexos,
    aguardarExtracao,
    esperar,
    enviar,
    modalAberto,
    atualizarRegras,
    verificar,
    linhas,
    aviso,
    escrever: (texto) => ad.escrever(win, doc, texto),
  };
}

const CENARIOS = [
  {
    nome: "1 · uma imagem",
    preparar: (c) => c.anexarImagem("cpf.png", "cpf"),
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF"], painel: "Risco Alto" },
  },
  {
    nome: "2 · um PDF",
    preparar: (c) => c.anexarPdf("token.pdf", "token"),
    esperado: { anexos: 1, tipos: { PDF: 1 }, extracoes: 1, painel: "Risco Alto" },
  },
  {
    nome: "3 · duas imagens",
    preparar: (c) =>
      c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "email.png", tipo: "imagem", conteudo: "email" },
      ]),
    esperado: { anexos: 2, tipos: { Imagem: 2 }, extracoes: 2, contem: ["CPF"], painel: "Risco Alto" },
  },
  {
    nome: "4 · três imagens",
    preparar: (c) =>
      c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "email.png", tipo: "imagem", conteudo: "email" },
        { nome: "neutro.png", tipo: "imagem", conteudo: "neutro" },
      ]),
    esperado: { anexos: 3, tipos: { Imagem: 3 }, extracoes: 3, contem: ["CPF"] },
  },
  {
    nome: "5 · dois PDFs",
    preparar: (c) =>
      c.anexarLote([
        { nome: "token.pdf", tipo: "pdf", conteudo: "token" },
        { nome: "neutro.pdf", tipo: "pdf", conteudo: "neutro" },
      ]),
    esperado: { anexos: 2, tipos: { PDF: 2 }, extracoes: 2, painel: "Risco Alto" },
  },
  {
    nome: "6 · uma imagem e um PDF",
    preparar: (c) =>
      c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "token.pdf", tipo: "pdf", conteudo: "token" },
      ]),
    esperado: { anexos: 2, tipos: { Imagem: 1, PDF: 1 }, extracoes: 2, contem: ["CPF", "2 tipos"] },
  },
  {
    nome: "7 · texto e imagem",
    preparar: async (c) => {
      c.escrever(TEXTOS.cpf);
      c.anexarImagem("email.png", "email");
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF", "2 tipos"], painel: "Risco Alto" },
  },
  {
    nome: "8 · texto e PDF",
    preparar: async (c) => {
      c.escrever(TEXTOS.cpf);
      c.anexarPdf("token.pdf", "token");
    },
    esperado: { anexos: 1, tipos: { PDF: 1 }, extracoes: 1, contem: ["CPF", "2 tipos"] },
  },
  {
    nome: "9 · texto, imagem e PDF",
    preparar: async (c) => {
      c.escrever(TEXTOS.cpf);
      c.anexarLote([
        { nome: "email.png", tipo: "imagem", conteudo: "email" },
        { nome: "token.pdf", tipo: "pdf", conteudo: "token" },
      ]);
    },
    esperado: { anexos: 2, tipos: { Imagem: 1, PDF: 1 }, extracoes: 2, contem: ["CPF", "3 tipos"] },
  },
  {
    nome: "10 · remover somente a imagem",
    preparar: async (c) => {
      const chips = c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "neutro.pdf", tipo: "pdf", conteudo: "neutro" },
      ]);
      await c.aguardarAnexos(2);
      c.remover(chips[0]);
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { PDF: 1 }, extracoes: 2, sem: ["CPF"], painel: "Nenhuma detecção" },
  },
  {
    nome: "11 · remover somente o PDF",
    preparar: async (c) => {
      const chips = c.anexarLote([
        { nome: "cpf.pdf", tipo: "pdf", conteudo: "cpf" },
        { nome: "neutro.png", tipo: "imagem", conteudo: "neutro" },
      ]);
      await c.aguardarAnexos(2);
      c.remover(chips[0]);
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 2, sem: ["CPF"], painel: "Nenhuma detecção" },
  },
  {
    nome: "12 · remover um arquivo entre três",
    preparar: async (c) => {
      const chips = c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "email.png", tipo: "imagem", conteudo: "email" },
        { nome: "neutro.png", tipo: "imagem", conteudo: "neutro" },
      ]);
      await c.aguardarAnexos(3);
      c.remover(chips[0]);
      await c.aguardarAnexos(2, 8000);
    },
    esperado: { anexos: 2, tipos: { Imagem: 2 }, extracoes: 3, sem: ["CPF"] },
  },
  {
    nome: "13 · remover todos os anexos",
    preparar: async (c) => {
      const chips = c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "token.pdf", tipo: "pdf", conteudo: "token" },
      ]);
      await c.aguardarAnexos(2);
      c.remover(chips);
      await c.aguardarAnexos(0, 8000);
    },
    esperado: { anexos: 0, extracoes: 2, sem: ["CPF", "Risco"] },
  },
  {
    nome: "14 · substituir imagem por PDF",
    preparar: async (c) => {
      const chip = c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1);
      c.remover(chip);
      c.anexarPdf("neutro.pdf", "neutro");
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { PDF: 1 }, extracoes: 2, sem: ["CPF"], painel: "Nenhuma detecção" },
  },
  {
    nome: "15 · substituir PDF por imagem",
    preparar: async (c) => {
      const chip = c.anexarPdf("cpf.pdf", "cpf");
      await c.aguardarAnexos(1);
      c.remover(chip);
      c.anexarImagem("neutro.png", "neutro");
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 2, sem: ["CPF"], painel: "Nenhuma detecção" },
  },
  {
    nome: "16 · reanexar o mesmo arquivo",
    preparar: async (c) => {
      const chip = c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1);
      c.remover(chip);
      await c.aguardarAnexos(0, 8000);
      c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 2, contem: ["CPF"], painel: "Risco Alto" },
  },
  {
    nome: "17 · anexar arquivos com nomes iguais",
    preparar: (c) =>
      c.anexarLote([
        { nome: "ficha.pdf", tipo: "pdf", conteudo: "cpf" },
        { nome: "ficha.pdf", tipo: "pdf", conteudo: "neutro" },
      ]),
    esperado: { anexos: 2, tipos: { PDF: 2 }, extracoes: 2, contem: ["CPF"] },
  },
  {
    nome: "18 · remover arquivo durante o processamento",
    opcoes: { atraso: 400 },
    preparar: async (c) => {
      const chip = c.anexarImagem("cpf.png", "cpf");
      await c.aguardarExtracao(1);
      c.remover(chip);
      await c.esperar(600); // o resultado do OCR chega com o anexo já removido
      await c.aguardarAnexos(0, 8000);
      await c.esperar(300);
      assert.equal(c.linhas().length, 0, "resultado atrasado não pode ressuscitar o anexo");
    },
    esperado: { anexos: 0, extracoes: 1, sem: ["CPF", "Risco"] },
  },
  {
    nome: "19 · resultados assíncronos fora de ordem",
    opcoes: { atraso: (anexo) => (anexo.tipo === "pdf" ? 20 : 350) },
    preparar: async (c) => {
      const chips = c.anexarLote([
        { nome: "cpf.png", tipo: "imagem", conteudo: "cpf" },
        { nome: "token.pdf", tipo: "pdf", conteudo: "token" },
      ]);
      await c.aguardarExtracao(2);
      c.remover(chips[0]);
      await c.aguardarAnexos(1, 8000);
      await c.esperar(500); // a resposta atrasada da imagem chega agora
    },
    esperado: { anexos: 1, tipos: { PDF: 1 }, extracoes: 2, sem: ["CPF"] },
  },
  {
    nome: "20 · alterar texto durante a análise de anexos",
    opcoes: { atraso: 250 },
    preparar: async (c) => {
      c.anexarImagem("neutro.png", "neutro");
      await c.aguardarExtracao(1);
      c.escrever(TEXTOS.cpf);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF", "1 tipo"], painel: "Risco Alto" },
  },
  {
    nome: "21 · atualizar regras durante a composição",
    preparar: async (c) => {
      c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1);
      c.atualizarRegras([{ nome: "Regra fictícia", area: "pessoal", risco: "baixo", padrao: "xyz" }]);
      await ate(
        () => /regras anteriores/.test(c.aviso()),
        "o anexo analisado com as regras anteriores precisa ser rotulado",
        6000,
      );
    },
    esperado: { anexos: 1, extracoes: 1, contem: ["regras anteriores"] },
  },
  {
    nome: "22 · navegar entre conversas",
    preparar: async (c) => {
      c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1);
      c.ad.limpar(c.doc);
      c.win.history.pushState({}, "", "/c/outra-conversa");
      c.escrever("");
      await c.aguardarAnexos(0, 8000);
    },
    esperado: { anexos: 0, extracoes: 1, sem: ["CPF", "Risco"] },
  },
  {
    nome: "23 · recarregar a página",
    // Depois de recarregar, a ferramenta restaura o rascunho com o chip
    // desenhado, mas o navegador limpa o input de arquivo: não há File. O
    // anexo precisa continuar contando como pendente — nunca sumir da
    // composição como se estivesse livre de risco.
    opcoes: {
      aoMontar: (doc, _win, ad) => ad.chipImagem(doc, "rascunho-restaurado"),
    },
    preparar: async () => {},
    esperado: {
      anexos: 1,
      tipos: { Imagem: 1 },
      extracoes: 0,
      estabilizar: false,
      espera: 3400,
      contem: ["lendo…"],
      sem: ["Nenhuma detecção"],
    },
  },
  {
    nome: "24 · tentar enviar durante a análise",
    opcoes: { atraso: 300 },
    preparar: async (c) => {
      c.anexarImagem("cpf.png", "cpf");
      await c.aguardarExtracao(1);
      const bloqueado = c.enviar();
      assert.equal(bloqueado.defaultPrevented, true, "não se envia com anexo ainda não analisado");
      await c.aguardarAnexos(1, 8000);
      const decidido = c.enviar();
      assert.equal(decidido.defaultPrevented, true, "risco alto exige decisão");
      assert.equal(c.modalAberto(), true, "o modal de decisão deveria abrir");
    },
    esperado: { anexos: 1, extracoes: 1, contem: ["CPF"] },
  },
  {
    nome: "25 · colar imagem",
    preparar: async (c) => {
      const evento = colar(c.win, c.ad.editor(c.doc), [
        arquivo(c.win, "cpf.png", "image/png", "cpf"),
      ]);
      assert.equal(evento.defaultPrevented, false, "a colagem nativa não pode ser consumida");
      c.ad.chipImagem(c.doc, "colado");
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF"] },
  },
  {
    nome: "26 · arrastar e soltar arquivos",
    preparar: async (c) => {
      const evento = soltar(c.win, c.ad.editor(c.doc), [
        arquivo(c.win, "cpf.png", "image/png", "cpf"),
      ]);
      assert.equal(evento.defaultPrevented, false, "o arraste nativo não pode ser consumido");
      c.ad.chipImagem(c.doc, "solto");
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF"] },
  },
  {
    nome: "27 · recriar dinamicamente o compositor",
    preparar: async (c) => {
      c.anexarImagem("cpf.png", "cpf");
      await c.aguardarAnexos(1);
      c.ad.recriar(c.doc);
      await c.aguardarAnexos(1, 8000);
    },
    esperado: { anexos: 1, tipos: { Imagem: 1 }, extracoes: 1, contem: ["CPF"], painel: "Risco Alto" },
  },
];

/**
 * Registra a bateria completa para um adaptador de plataforma.
 * `content` é o texto do content script, usado no cenário de recarga.
 */
export function bateria(ad) {
  after(fecharJanelas);

  CENARIOS.forEach((cenario) => {
    test(`${ad.nome} · ${cenario.nome}`, async () => {
      const c = criarContexto(ad, cenario.opcoes || {});
      await c.esperar(180); // interface e campo localizados
      await cenario.preparar(c);
      await c.verificar(cenario.esperado);
    });
  });
}
