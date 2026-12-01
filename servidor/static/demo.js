/**
 * Sentinela — apoio ao modo demonstração.
 *
 * Este arquivo só é carregado na página /demo. Ele:
 *  - marca cada requisição com o identificador da visita, para o servidor
 *    devolver um estado isolado;
 *  - mantém a visita na sessionStorage: recarregar a página ou trocar de aba
 *    não perde as alterações, mas uma nova visita começa na base inicial;
 *  - limpa a visita no botão "Sair da demonstração" (e a landing também limpa
 *    ao abrir a demonstração);
 *  - oferece a ação "Restaurar demonstração", com confirmação e aviso claro.
 *
 * Nenhuma chamada aqui alcança a API administrativa real: o painel.js é
 * carregado com base "/demo" e todas as rotas apontam para o ambiente
 * fictício.
 */
(function () {
  "use strict";

  var BASE = "/demo";
  var CHAVE_SESSAO = "sentinela-demo-sessao";

  // A visita vive na sessionStorage (por aba e por origem). Ela sobrevive a
  // recarregamentos e à navegação interna do painel — o que não deve devolver
  // a base inicial —, mas não é compartilhada entre abas nem entre visitantes.
  function lerSessao() {
    try {
      return window.sessionStorage.getItem(CHAVE_SESSAO) || "";
    } catch (erro) {
      return "";
    }
  }

  function gravarSessao(valor) {
    try {
      window.sessionStorage.setItem(CHAVE_SESSAO, valor);
    } catch (erro) {
      /* sem armazenamento de sessão: a visita dura só esta página */
    }
  }

  function encerrarSessao() {
    try {
      window.sessionStorage.removeItem(CHAVE_SESSAO);
    } catch (erro) {
      /* nada a limpar */
    }
  }

  var TOKEN = lerSessao();
  if (!/^[A-Za-z0-9-]{8,64}$/.test(TOKEN)) {
    TOKEN =
      window.crypto && window.crypto.randomUUID
        ? window.crypto.randomUUID()
        : String(Date.now()) + "-" + Math.random().toString(16).slice(2);
    gravarSessao(TOKEN);
  }

  var fetchOriginal = window.fetch.bind(window);
  window.fetch = function (recurso, opcoes) {
    var url = typeof recurso === "string" ? recurso : (recurso && recurso.url) || "";
    var alvo = url;
    // Endereço absoluto da mesma origem volta a ser um caminho, para a regra
    // abaixo valer também quando o painel monta a URL completa.
    if (alvo.indexOf(window.location.origin) === 0) {
      alvo = alvo.slice(window.location.origin.length);
    }
    // Qualquer chamada à API real feita a partir da demonstração é desviada
    // para a API fictícia. Não é só uma proteção extra: um painel.js antigo em
    // cache poderia pedir /api/... direto e transformar a demonstração em um
    // espelho do painel real (com sessão e dados verdadeiros).
    if (alvo.indexOf("/api/") === 0) {
      alvo = BASE + alvo;
    }
    if (alvo.indexOf(BASE + "/api/") === 0) {
      var configuracao = Object.assign({}, opcoes || {});
      var cabecalhos = new Headers(configuracao.headers || {});
      cabecalhos.set("X-Demo-Sessao", TOKEN);
      configuracao.headers = cabecalhos;
      // A página da demonstração nunca é servida do cache do navegador.
      configuracao.cache = "no-store";
      return fetchOriginal(alvo, configuracao);
    }
    return fetchOriginal(recurso, opcoes);
  };

  var CHAVE_FILTROS = "sentinela-filtros-alertas";
  var CHAVE_AVISO = "sentinela-demo-restaurada";
  var CHAVE_DICA = "sentinela-demo-dica-vista";

  function avisar(texto, tipo) {
    var toast = document.getElementById("toast");
    if (!toast) return;
    toast.textContent = texto;
    toast.className = "toast " + (tipo || "");
    toast.hidden = false;
    clearTimeout(avisar.timer);
    avisar.timer = setTimeout(function () {
      toast.hidden = true;
    }, 5200);
  }

  function montarDialogo() {
    var dialogo = document.createElement("dialog");
    dialogo.className = "dialogo dialogo-estreito";
    dialogo.id = "demo-dialogo-restaurar";
    dialogo.innerHTML =
      '<div class="formulario-dialogo">' +
      '<p class="rotulo">Demonstração</p>' +
      '<h2>Restaurar a base inicial?</h2>' +
      '<p class="subtitulo">Todas as alterações feitas nesta visita — regras, ' +
      "mensagens, departamentos, alertas, IAs monitoradas e filtros — voltam ao " +
      "conteúdo original. Nada do sistema real é afetado.</p>" +
      '<div class="dialogo-acoes">' +
      '<button type="button" class="botao" data-demo-cancelar>Cancelar</button>' +
      '<button type="button" class="botao marca" data-demo-confirmar>Restaurar demonstração</button>' +
      "</div></div>";
    document.body.appendChild(dialogo);
    return dialogo;
  }

  function restaurar(dialogo) {
    var botao = dialogo.querySelector("[data-demo-confirmar]");
    var cancelar = dialogo.querySelector("[data-demo-cancelar]");
    botao.disabled = true;
    botao.textContent = "Restaurando…";
    fetch(BASE + "/api/restaurar", { method: "POST", credentials: "same-origin" })
      .then(function (resposta) {
        if (!resposta.ok) throw new Error("Não foi possível restaurar a demonstração.");
        return resposta.json();
      })
      .then(function () {
        try {
          window.localStorage.removeItem(CHAVE_FILTROS);
          window.sessionStorage.setItem(CHAVE_AVISO, "1");
        } catch (erro) {
          /* armazenamento indisponível: a página recarrega do mesmo jeito */
        }
        // Uma recarga limpa mantém a visita e evita qualquer resposta antiga
        // em cache na página.
        window.location.replace("/demo/?restaurada=1");
      })
      .catch(function (erro) {
        botao.disabled = false;
        botao.textContent = "Restaurar demonstração";
        cancelar.focus();
        avisar(erro.message || "Falha ao restaurar.", "erro");
      });
  }

  document.addEventListener("DOMContentLoaded", function () {
    // "Sair da demonstração" encerra a visita: a próxima entrada recebe a base
    // inicial, sem depender de eventos de fechamento de aba.
    var sair = document.getElementById("demo-sair");
    if (sair) {
      sair.addEventListener("click", function () {
        encerrarSessao();
        try {
          window.localStorage.removeItem(CHAVE_FILTROS);
        } catch (erro) {
          /* sem armazenamento: nada a limpar */
        }
      });
    }

    var acionador = document.getElementById("demo-restaurar");
    if (acionador) {
      acionador.addEventListener("click", function () {
        var dialogo = document.getElementById("demo-dialogo-restaurar") || montarDialogo();
        var confirmar = dialogo.querySelector("[data-demo-confirmar]");
        var cancelar = dialogo.querySelector("[data-demo-cancelar]");
        confirmar.disabled = false;
        confirmar.textContent = "Restaurar demonstração";
        confirmar.onclick = function () {
          restaurar(dialogo);
        };
        cancelar.onclick = function () {
          dialogo.close();
        };
        if (!dialogo.open) dialogo.showModal();
        cancelar.focus();
      });
    }

    // Orientação curta apenas na primeira visita: some para sempre depois de
    // fechada (ou depois de já ter aparecido uma vez).
    var dica = document.getElementById("demo-dica");
    if (dica) {
      var dicaVista = false;
      try {
        dicaVista = window.localStorage.getItem(CHAVE_DICA) === "1";
      } catch (erro) {
        /* sem armazenamento: mostra a orientação de novo */
      }
      if (!dicaVista) {
        dica.hidden = false;
        var fecharDica = dica.querySelector("[data-demo-dica-fechar]");
        if (fecharDica) {
          fecharDica.addEventListener("click", function () {
            dica.hidden = true;
            try {
              window.localStorage.setItem(CHAVE_DICA, "1");
            } catch (erro) {
              /* sem armazenamento: some só nesta visita */
            }
          });
        }
      }
    }

    try {
      if (window.sessionStorage.getItem(CHAVE_AVISO)) {
        window.sessionStorage.removeItem(CHAVE_AVISO);
        avisar("Demonstração restaurada com os dados iniciais.");
      }
    } catch (erro) {
      /* sem armazenamento de sessão, nada a restaurar */
    }
  });
})();
