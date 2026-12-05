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

function estadoDaSincronizacao(estadoAtual) {
  // Mesma regra das Opções: o popup e a página de opções mostram exatamente o
  // mesmo estado, no mesmo instante, inclusive antes do primeiro salvamento.
  if (!estadoAtual) return { texto: "Não sincronizado", chave: "neutro" };
  const andamento = estadoAtual.sincronizacao;
  const emAndamento =
    andamento &&
    andamento.estado === "sincronizando" &&
    (!andamento.iniciadoEm || Date.now() - Number(andamento.iniciadoEm) < 45000);
  if (emAndamento) return { texto: "Sincronizando…", chave: "atencao" };
  if (andamento && andamento.estado === "erro") {
    return { texto: "Falha na sincronização", chave: "erro" };
  }
  if (!estadoAtual.identificado) return { texto: "Não sincronizado", chave: "neutro" };
  if (!estadoAtual.cache || !estadoAtual.cache.atualizadoEm) {
    return { texto: "Não sincronizado", chave: "neutro" };
  }
  if (estadoAtual.status && !estadoAtual.status.conectado) {
    return { texto: "Falha na sincronização", chave: "erro" };
  }
  const idade = Date.now() - Number(estadoAtual.cache.atualizadoEm || 0);
  if (idade > 24 * 60 * 60 * 1000) return { texto: "Dados desatualizados", chave: "atencao" };
  return { texto: "Sincronizado", chave: "ok" };
}

function pintarSincronizacao(sincronizacao) {
  const classes = { ok: "status-ok", erro: "status-erro", atencao: "status-observacao" };
  elementos.statusTexto.textContent = sincronizacao.texto;
  elementos.statusTexto.className = "badge " + (classes[sincronizacao.chave] || "status-neutro");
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

  const sincronizacao = estadoDaSincronizacao(estado);
  pintarSincronizacao(sincronizacao);
  // Só uma falha de conexão merece texto aqui. Mensagens de sucesso do
  // service worker ("Alerta registrado.") não são status da extensão e não
  // devem aparecer quando o colaborador abre o popup.
  if (elementos.resultadoTeste && !elementos.resultadoTeste.textContent) {
    var falha = estado.status && estado.status.conectado === false;
    elementos.resultadoTeste.textContent = falha && estado.status.mensagem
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
    const detalhe = resposta.mensagem ? " · " + resposta.mensagem : "";
    elementos.resultadoTeste.textContent =
      "Conexão validada · " +
      segundos +
      " s" +
      detalhe +
      (resposta.identificado ? "" : " · conclua a identificação em Opções");
    elementos.resultadoTeste.className = "resultado-popup ok";
    // Testar não é sincronizar: o selo continua "Não sincronizado" até o
    // clique em Salvar, exatamente como nas Opções.
    await carregar();
  } else {
    elementos.resultadoTeste.textContent = resposta.mensagem || resposta.erro || "Servidor indisponível.";
    elementos.resultadoTeste.className = "resultado-popup erro";
    await carregar();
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
/**
 * Pede ao content script da aba o estado do compositor neste instante. Se a
 * aba não responder (página fora da política, extensão recarregada ou
 * content script antigo), devolve null para o popup cair no estado gravado.
 */
async function perguntarAoContentScript(tabId, mensagem) {
  return new Promise(function (resolver) {
    try {
      chrome.tabs.sendMessage(tabId, mensagem || { tipo: "VERIFICAR_CAMPO" }, function (resposta) {
        if (chrome.runtime.lastError) {
          resolver(null);
          return;
        }
        resolver(resposta && resposta.ok ? resposta : null);
      });
    } catch (erro) {
      resolver(null);
    }
  });
}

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
    const aoVivo = await perguntarAoContentScript(aba.id);
    const campo = aoVivo || (resposta && resposta.ok ? resposta.campo : null);
    // O aviso só aparece quando a IA está monitorada e o compositor realmente
    // não foi localizado. Sem estado (null) a página pode estar fora da
    // política ou o content script ainda estar varrendo: não avisa.
    aviso.hidden = !campo || campo.encontrado !== false;
  } catch (erro) {
    aviso.hidden = true;
  }
}

/**
 * Diagnóstico temporário de anexos.
 *
 * Pede à aba ativa o anel de eventos técnicos (sem conteúdo, sem nomes de
 * arquivo, sem texto extraído), mostra o build em execução e copia o JSON.
 * É a única forma de observar, no navegador real, em que etapa cada anexo
 * parou — sem depender do console de desenvolvedor.
 */
async function coletarDiagnostico() {
  const botao = elementos.diagnostico;
  const resultado = elementos.diagnosticoResultado;
  const area = elementos.diagnosticoJson;
  if (!botao || botao.disabled) return;
  botao.disabled = true;
  botao.textContent = "Coletando…";
  resultado.textContent = "";
  try {
    const abas = await chrome.tabs.query({ active: true, currentWindow: true });
    const aba = abas && abas[0];
    const resposta =
      aba && aba.id !== undefined
        ? await perguntarAoContentScript(aba.id, { tipo: "DIAGNOSTICO_ANEXOS" })
        : null;
    if (!resposta || !resposta.ok) {
      resultado.textContent =
        "Sem resposta da aba. Confirme que a página é uma IA monitorada e que a extensão foi recarregada.";
      resultado.className = "resultado-popup erro";
      return;
    }
    const eventos = Array.isArray(resposta.eventos) ? resposta.eventos : [];
    const pacote = {
      build: resposta.build || "desconhecido",
      coletadoEm: new Date().toISOString(),
      eventos: eventos,
    };
    if (elementos.diagnosticoBuild) {
      elementos.diagnosticoBuild.textContent = pacote.build;
    }
    const texto = JSON.stringify(pacote, null, 2);
    if (area) {
      area.textContent = texto;
      area.hidden = false;
    }
    try {
      await navigator.clipboard.writeText(texto);
      resultado.textContent = eventos.length + " eventos copiados.";
      resultado.className = "resultado-popup ok";
    } catch (erro) {
      resultado.textContent =
        eventos.length + " eventos. Selecione o texto abaixo para copiar.";
      resultado.className = "resultado-popup";
      if (area) {
        const selecao = window.getSelection();
        const intervalo = document.createRange();
        intervalo.selectNodeContents(area);
        if (selecao) {
          selecao.removeAllRanges();
          selecao.addRange(intervalo);
        }
      }
    }
  } catch (erro) {
    resultado.textContent = "Não foi possível coletar o diagnóstico.";
    resultado.className = "resultado-popup erro";
  } finally {
    botao.disabled = false;
    botao.textContent = "Copiar diagnóstico";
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
  elementos.diagnostico = document.getElementById("diagnostico");
  elementos.diagnosticoResultado = document.getElementById("diagnostico-resultado");
  elementos.diagnosticoJson = document.getElementById("diagnostico-json");
  elementos.diagnosticoBuild = document.getElementById("diagnostico-build");

  elementos.testar.addEventListener("click", testarConexao);
  if (elementos.diagnostico) {
    elementos.diagnostico.addEventListener("click", coletarDiagnostico);
  }

  // A primeira varredura do content script pode terminar depois de o popup
  // abrir: reconsulta sem exigir que o usuário feche e abra de novo.
  void carregarCampoDaPagina();
  const timerCampo = setInterval(carregarCampoDaPagina, 3000);
  // Enquanto o salvamento está em andamento, o popup acompanha o estado
  // persistido. Se o worker for interrompido, o selo deixa "Sincronizando…"
  // sozinho em vez de ficar animado para sempre.
  const timerSincronizacao = setInterval(function () {
    if (
      elementos.statusTexto &&
      elementos.statusTexto.textContent === "Sincronizando…"
    ) {
      void carregar();
    }
  }, 2000);
  window.addEventListener("unload", function () {
    clearInterval(timerCampo);
    clearInterval(timerSincronizacao);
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
