/** Sentinela — popup: status resumido e teste de conexão. */
"use strict";

const elementos = {};

function formatarQuando(ms) {
  if (!ms) return "—";
  var diferenca = Date.now() - ms;
  if (diferenca < 60 * 1000) return "agora";
  if (diferenca < 60 * 60 * 1000) return Math.floor(diferenca / 60000) + " min atrás";
  if (diferenca < 24 * 60 * 60 * 1000) return Math.floor(diferenca / 3600000) + " h atrás";
  return new Date(ms).toLocaleDateString("pt-BR");
}

async function enviar(mensagem) {
  return new Promise(function (resolver) {
    try {
      chrome.runtime.sendMessage(mensagem, function (resposta) {
        if (chrome.runtime.lastError) {
          resolver({ ok: false, erro: chrome.runtime.lastError.message });
          return;
        }
        resolver(resposta || { ok: false, erro: "Sem resposta do service worker." });
      });
    } catch (erro) {
      resolver({ ok: false, erro: erro.message });
    }
  });
}

function pintarStatus(conectado, texto, estado) {
  elementos.statusTexto.textContent = texto || "Desconectado";
  const classe =
    estado === "erro"
      ? "status-erro"
      : estado === "observacao"
        ? "status-observacao"
        : conectado
          ? "status-ok"
          : "status-neutro";
  elementos.statusTexto.className = "badge " + classe;
}

function pintarMonitoramento(valor) {
  const ativo = valor === true;
  const definido = valor === true || valor === false;
  elementos.monitoramento.textContent = !definido
    ? "Aguardando"
    : ativo
      ? "Ativo"
      : "Desativado";
  elementos.monitoramento.className =
    "badge " + (ativo ? "status-ok" : definido ? "status-neutro" : "status-observacao");
}

async function carregar() {
  // Confere a versão da política em segundo plano. Além de atualizar o estado,
  // isso aplica imediatamente uma IA desativada no painel às abas já abertas.
  void enviar({ tipo: "OBTER_CONFIG" });
  const estado = await enviar({ tipo: "OBTER_ESTADO" });
  if (!estado.ok) {
    pintarStatus(false, "Não foi possível ler a configuração.");
    return;
  }

  const configuracao = estado.configuracao || {};
  pintarMonitoramento(configuracao.monitoramentoAtivo);
  elementos.departamento.textContent = configuracao.departamento || "não configurado";
  elementos.colaborador.textContent = configuracao.colaborador || "não configurado";
  elementos.regras.textContent = estado.cache ? estado.cache.totalRegras : 0;
  const falhaSincronizacao = Boolean(
    estado.cache && estado.status && !estado.status.conectado && estado.status.mensagem,
  );
  elementos.sincronizacao.textContent = estado.cache
    ? formatarQuando(estado.cache.atualizadoEm) + (falhaSincronizacao ? " · falha" : "")
    : falhaSincronizacao
      ? "falha · nunca sincronizado"
      : "nunca";
  elementos.sincronizacao.title = estado.cache && estado.cache.atualizadoEm
    ? "Última sincronização bem-sucedida: " +
      new Date(estado.cache.atualizadoEm).toLocaleString("pt-BR") +
      (falhaSincronizacao ? " · falha na tentativa mais recente" : "")
    : "Nenhuma sincronização concluída.";

  const sincronizando = Boolean(
    estado.sincronizacao &&
      estado.sincronizacao.estado === "sincronizando" &&
      (!estado.sincronizacao.iniciadoEm ||
        Date.now() - Number(estado.sincronizacao.iniciadoEm) < 45000),
  );
  if (sincronizando) {
    pintarStatus(false, "Sincronizando…", "observacao");
  } else if (!(configuracao.apiToken || "").trim()) {
    pintarStatus(false, "Não configurado", "neutro");
  } else if (!estado.identificado) {
    // Só aparece como conectado depois de salvar a identificação obrigatória.
    pintarStatus(false, "Identificação pendente", "observacao");
  } else if (estado.status && estado.status.conectado) {
    pintarStatus(true, "Conectado");
  } else if (estado.status && estado.status.mensagem) {
    pintarStatus(false, "Sem conexão", "erro");
  } else {
    pintarStatus(false, "Nunca sincronizado", "neutro");
  }
  if (sincronizando && elementos.resultadoTeste && !elementos.resultadoTeste.textContent) {
    elementos.resultadoTeste.textContent = "Sincronizando configuração…";
  }
  if (elementos.resultadoTeste && !elementos.resultadoTeste.textContent) {
    elementos.resultadoTeste.textContent = estado.status && estado.status.mensagem
      ? estado.status.mensagem
      : "";
  }
}

async function testarConexao() {
  if (elementos.testar.disabled) return;
  elementos.testar.disabled = true;
  elementos.testar.textContent = "Testando…";
  elementos.resultadoTeste.textContent = "Verificando servidor, código e regras…";
  elementos.resultadoTeste.className = "resultado-popup";
  const resposta = await enviar({ tipo: "TESTAR_CONEXAO" });
  elementos.testar.disabled = false;
  elementos.testar.textContent = "Testar conexão";
  const segundos = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(
    (resposta.latenciaMs || 0) / 1000,
  );
  if (resposta.ok) {
    if (resposta.identificado) {
      pintarStatus(true, "Conectado");
    } else {
      pintarStatus(false, "Identificação pendente", "observacao");
    }
    const detalhe = resposta.mensagem ? " · " + resposta.mensagem : "";
    elementos.resultadoTeste.textContent =
      "Conexão validada · " +
      segundos +
      " s" +
      detalhe +
      (resposta.identificado ? "" : " · conclua a identificação em Opções");
    elementos.resultadoTeste.className = "resultado-popup ok";
  } else {
    pintarStatus(false, "Falha na conexão", "erro");
    elementos.resultadoTeste.textContent = resposta.mensagem || resposta.erro || "Servidor indisponível.";
    elementos.resultadoTeste.className = "resultado-popup erro";
  }
}

/**
 * Estado do campo de entrada na aba ativa.
 *
 * O content script informa ao service worker quando encontra (ou deixa de
 * encontrar) o compositor. A mensagem só aparece quando a página é uma IA
 * monitorada e o campo não foi localizado — páginas fora da política não
 * enviam estado e portanto não mostram nada.
 */
async function carregarCampoDaPagina() {
  const aviso = elementos.avisoCampo;
  if (!aviso || !chrome.tabs || typeof chrome.tabs.query !== "function") return;
  try {
    const abas = await chrome.tabs.query({ active: true, currentWindow: true });
    const aba = abas && abas[0];
    if (!aba || aba.id === undefined || aba.id === null) {
      aviso.hidden = true;
      return;
    }
    const resposta = await enviar({ tipo: "OBTER_ESTADO_CAMPO", tabId: aba.id });
    const campo = resposta && resposta.ok ? resposta.campo : null;
    // O aviso só aparece quando a IA está monitorada e o compositor realmente
    // não foi localizado. Sem estado (null) a página pode estar fora da
    // política ou o content script ainda estar varrendo: não avisa.
    aviso.hidden = !campo || campo.encontrado !== false;
  } catch (erro) {
    aviso.hidden = true;
  }
}

document.addEventListener("DOMContentLoaded", function () {
  elementos.statusTexto = document.getElementById("status-texto");
  elementos.monitoramento = document.getElementById("monitoramento");
  elementos.departamento = document.getElementById("departamento");
  elementos.colaborador = document.getElementById("colaborador");
  elementos.regras = document.getElementById("regras");
  elementos.sincronizacao = document.getElementById("sincronizacao");
  elementos.testar = document.getElementById("testar");
  elementos.opcoes = document.getElementById("opcoes");
  elementos.resultadoTeste = document.getElementById("resultado-teste");
  elementos.avisoCampo = document.getElementById("aviso-campo");

  elementos.testar.addEventListener("click", testarConexao);

  // A primeira varredura do content script pode terminar depois de o popup
  // abrir: reconsulta sem exigir que o usuário feche e abra de novo.
  void carregarCampoDaPagina();
  const timerCampo = setInterval(carregarCampoDaPagina, 3000);
  window.addEventListener("unload", function () {
    clearInterval(timerCampo);
  });
  elementos.opcoes.addEventListener("click", function () {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  // Quando a sincronização termina e grava uma política nova, o popup aberto
  // atualiza sozinho sem precisar ser fechado e reaberto.
  chrome.storage.onChanged.addListener(function (mudancas, area) {
    if (area !== "local") return;
    if (
      !mudancas.cacheConfig &&
      !mudancas.configuracao &&
      !mudancas.estadoSincronizacao &&
      !mudancas.statusConexao
    ) {
      return;
    }
    void carregar();
  });

  void carregar();
});
