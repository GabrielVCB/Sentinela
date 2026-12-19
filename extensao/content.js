/**
 * Sentinela — content script.
 *
 * Lê o campo de texto das IAs, analisa localmente com debounce e injeta um
 * aviso translúcido em Shadow DOM (imune ao CSS do site). Intercepta o envio
 * quando o risco é médio ou alto e registra apenas metadados.
 *
 * Fontes analisadas, todas no navegador:
 *  - texto digitado;
 *  - colagens de blocos extensos (código, listas, textos);
 *  - imagens e prints colados (OCR local na página offscreen);
 *  - arquivos PDF anexados (extração local de texto).
 *
 * O texto nunca é enviado ao servidor. Depois de classificado, o conteúdo
 * extraído é descartado; o alerta carrega só tipos, áreas, risco e origem.
 */
(function () {
  "use strict";

  // A injeção em abas já abertas pode reencontrar um content script ativo.
  // Se a instalação anterior ficou órfã (extensão atualizada/reiniciada), ela
  // não recebe mais eventos; nesse caso a nova injeção assume a aba em vez de
  // ficar bloqueada até o funcionário recarregar a página.
  var instanciaAnterior = globalThis.__SENTINELA_CONTENT_ATIVO__;
  var anteriorAtiva = false;
  try {
    anteriorAtiva =
      Boolean(instanciaAnterior) &&
      typeof instanciaAnterior.ativa === "function" &&
      instanciaAnterior.ativa();
  } catch (erro) {
    // Contexto antigo invalidado: a nova injeção pode assumir a aba.
    anteriorAtiva = false;
  }
  if (anteriorAtiva) {
    // A injeção pode ter sido feita justamente para avisar de uma mudança de
    // política. A instância que já está na página confere a versão na hora.
    try {
      if (typeof instanciaAnterior.atualizar === "function") {
        instanciaAnterior.atualizar();
      }
    } catch (erro) {
      /* instância antiga sem o gancho de atualização */
    }
    return;
  }
  globalThis.__SENTINELA_CONTENT_ATIVO__ = {
    ativa: function () {
      return contextoAtivo() && !(estado && estado.encerrado);
    },
    atualizar: function () {
      if (!estado || !contextoAtivo() || estado.encerrado) return;
      solicitarConfig();
    },
  };

  // -------------------------------------------------------------------------
  // Seletores centralizados por site (fáceis de manter quando o DOM muda).
  // -------------------------------------------------------------------------
  var SITES = {
    "chatgpt.com": {
      nome: "ChatGPT",
      campos: [
        "#prompt-textarea",
        'div[contenteditable="true"]#prompt-textarea',
        'textarea[data-testid="prompt-textarea"]',
        "form textarea",
        'div[contenteditable="true"][role="textbox"]',
      ],
      enviar: [
        '[data-testid="send-button"]',
        "#composer-submit-button",
        'button[aria-label*="Send"]',
        'button[aria-label*="Enviar"]',
      ],
    },
    "chat.openai.com": {
      nome: "ChatGPT",
      campos: ["#prompt-textarea", "textarea", 'div[contenteditable="true"]'],
      enviar: [
        '[data-testid="send-button"]',
        'button[aria-label*="Send"]',
        'button[aria-label*="Enviar"]',
      ],
    },
    "gemini.google.com": {
      nome: "Gemini",
      campos: [
        "rich-textarea [contenteditable]:not([contenteditable='false'])",
        "rich-textarea .ql-editor",
        "rich-textarea textarea",
        // O compositor atual do Gemini fica dentro de .text-input-field e o
        // editor pode ser um contenteditable sem papel/label próprios.
        ".text-input-field [contenteditable]:not([contenteditable='false'])",
        ".text-input-field textarea",
        "div.ql-editor[contenteditable]",
        "[contenteditable='plaintext-only'][role='textbox']",
        "[contenteditable='plaintext-only'][data-placeholder]",
        "[contenteditable='plaintext-only']",
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"][aria-label*="prompt" i]',
        'div[contenteditable="true"][aria-label]',
        "[contenteditable][data-placeholder]",
        '[contenteditable="true"]',
        '[role="textbox"]',
        'div[contenteditable="true"]',
        'textarea[aria-label*="prompt" i]',
        'textarea[placeholder*="Gemini" i]',
        "textarea",
      ],
      enviar: [
        'button[aria-label*="Send message"]',
        'button[aria-label*="Enviar mensagem"]',
        'button[aria-label*="Enviar"]',
        'button.send-button',
        'button[data-test-id="send-button"]',
        'button[aria-label*="Send"]',
      ],
    },
    "claude.ai": {
      nome: "Claude",
      campos: [
        'div[contenteditable="true"].ProseMirror',
        'fieldset div[contenteditable="true"]',
        'div[contenteditable="true"]',
        "textarea",
      ],
      enviar: [
        'button[aria-label="Send Message"]',
        'button[aria-label*="Send"]',
        'button[aria-label*="Enviar"]',
        'button[type="submit"]',
      ],
    },
    "copilot.microsoft.com": {
      nome: "Copilot",
      // O compositor do Copilot vive dentro de Shadow DOM: a busca precisa
      // atravessar as raízes abertas (ver consultarCampo).
      campos: [
        "textarea#userInput",
        'textarea[data-testid="composer-input"]',
        'textarea[data-test-id="composer-input"]',
        'textarea[aria-label*="Message"]',
        'textarea[aria-label*="mensagem"]',
        'textarea[placeholder*="Message"]',
        'textarea[placeholder*="mensagem"]',
        "textarea[placeholder]",
        'div[contenteditable="true"][role="textbox"]',
        'div[contenteditable="true"][aria-label]',
        'div[contenteditable="true"]',
      ],
      enviar: [
        'button[data-testid="submit-button"]',
        'button[data-test-id="send-button"]',
        'button[aria-label*="Submit"]',
        'button[aria-label*="Enviar"]',
        'button[aria-label*="Send"]',
        'button[title*="Send"]',
        'button[title*="Enviar"]',
        'button[type="submit"]',
      ],
    },
  };

  // O Copilot já respondeu em copilot.microsoft.com, copilot.cloud.microsoft e
  // copilot.com (o endereço que o Edge usa). Os três apontam para o mesmo site.
  SITES["copilot.cloud.microsoft"] = SITES["copilot.microsoft.com"];
  SITES["copilot.com"] = SITES["copilot.microsoft.com"];

  // O servidor manda o catálogo atualizado (inclusive chats adicionados no
  // painel). Os seletores padrão ficam aqui como fallback offline.
  var SITES_POR_HOST = {};
  var CAMPOS_GENERICOS = [
    "textarea",
    "[contenteditable]:not([contenteditable='false'])",
    '[role="textbox"]',
  ];
  var ENVIAR_GENERICOS = [
    'button[type="submit"]',
    'button[data-testid*="send"]',
    'button[data-test-id*="send"]',
    'button[aria-label*="Send"]',
    'button[aria-label*="Enviar"]',
  ];

  function montarMapaDeSites(sites) {
    var mapa = {};
    var configurados = Array.isArray(sites) ? sites : [];

    if (!configurados.length) {
      Object.keys(SITES).forEach(function (host) {
        mapa[host] = SITES[host];
      });
      return mapa;
    }

    configurados.forEach(function (site) {
      if (!site || !site.id || !Array.isArray(site.hosts)) return;
      var base = null;
      for (var i = 0; i < site.hosts.length; i++) {
        if (SITES[site.hosts[i]]) {
          base = SITES[site.hosts[i]];
          break;
        }
      }
      var definicao = {
        id: String(site.id),
        nome: String(site.nome || site.id),
        // Chats adicionados pelo painel não têm um DOM conhecido para
        // confirmar a remoção visual de anexos.
        custom: site.padrao === false,
        // Para IAs conhecidas, combina os seletores do servidor com os do
        // código. Assim um catálogo antigo no banco não apaga um seletor novo
        // (o Gemini já mudou o compositor mais de uma vez).
        campos: (function () {
          var lista = [];
          var fontes = [];
          if (base) fontes.push(base.campos);
          if (Array.isArray(site.campos) && site.campos.length) fontes.push(site.campos);
          if (!fontes.length) fontes.push(CAMPOS_GENERICOS);
          fontes.forEach(function (fonte) {
            fonte.forEach(function (seletor) {
              if (seletor && lista.indexOf(seletor) < 0) lista.push(seletor);
            });
          });
          return lista;
        })(),
        enviar:
          Array.isArray(site.enviar) && site.enviar.length
            ? site.enviar.slice()
            : base
              ? base.enviar.slice()
              : ENVIAR_GENERICOS.slice(),
      };
      site.hosts.forEach(function (host) {
        var limpo = String(host || "")
          .trim()
          .toLowerCase()
          .replace(/^www\./, "");
        if (limpo) mapa[limpo] = definicao;
      });
    });

    // Mantém os chats conhecidos mesmo se o servidor antigo não mandar o campo
    // `sites`; a política de ativação continua vindo de sitesAtivos.
    Object.keys(SITES).forEach(function (host) {
      if (!mapa[host]) mapa[host] = SITES[host];
    });
    return mapa;
  }

  function aplicarCatalogo(sites) {
    SITES_POR_HOST = montarMapaDeSites(sites);
  }

  aplicarCatalogo(null);

  // Espelho local das mensagens padrão (fallback quando o servidor nunca respondeu).
  var MENSAGENS_PADRAO = {
    baixo: "Conteúdo de baixo risco identificado. Confira as informações antes de enviar.",
    sem_deteccao: "Nenhum dado sensível identificado pelas regras ativas.",
    medio: "Verifique as informações identificadas e compartilhe somente o necessário.",
    alto: "Dados sensíveis identificados. Remova essas informações antes de enviar.",
  };

  var CONFIGURACAO_PADRAO = {
    serverUrl: "",
    departamento: "",
    colaborador: "",
    // Fallback offline. A política real vem do painel em /api/config.
    monitoramentoAtivo: true,
    sitesAtivos: ["chatgpt", "gemini", "claude", "copilot"],
  };

  var ROTULOS = { baixo: "Baixo", medio: "Médio", alto: "Alto" };
  var ROTULOS_ANEXO = { imagem: "Imagem", pdf: "PDF", arquivo: "Anexo" };

  function plural(total, singular, plural) {
    return total + " " + (Number(total) === 1 ? singular : plural);
  }
  var LIMITE_ARQUIVO = 6 * 1024 * 1024; // 6 MB em base64 é seguro para a mensagem
  var MAXIMO_ANEXOS = 8;
  // Quanto tempo o aviso espera os bytes de um anexo que aparece no compositor
  // mas não passou por change/paste/drop. Depois disso o anexo é declarado
  // "não verificado": o envio volta a ser possível, sem afirmar que está limpo.
  var PRAZO_CAPTURA_VISUAL = 10000;
  // Teto absoluto de bloqueio. Nenhum estado de carregamento pode prender o
  // colaborador indefinidamente.
  var PRAZO_MAXIMO_BLOQUEIO = 30000;
  // Colagem e arraste são intenção, não prova de anexação: quem decide é o
  // desenho no compositor. Estes limites dizem apenas quanto tempo o Sentinela
  // espera esse desenho antes de concluir que a plataforma não anexou o
  // arquivo — a presença continua sendo lida do DOM, nunca do evento.
  var DESCANSO_COLAGEM = 1200;
  var PRAZO_CONFIRMACAO_ANEXO = 15000;
  // Altura mínima útil do aviso para preferir um dos lados do compositor.
  var ALTURA_MINIMA_AVISO = 96;
  var DEBOUNCE = 250;
  var INTERVALO_VIGIA = 1000; // rede de segurança para editores que não avisam mudanças
  // Tolerância para o editor sumir durante a re-criação do compositor. Curta o
  // bastante para não manter um aviso de uma página que mudou, longa o
  // bastante para cobrir o re-render que a plataforma faz ao anexar um arquivo.
  var PRAZO_CAMPO_AUSENTE = 2500;

  var estado = {
    settings: CONFIGURACAO_PADRAO,
    config: { regras: [], mensagens: MENSAGENS_PADRAO },
    site: null,
    campo: null,
    analise: { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 },
    expandirDeteccoes: false,
    forcarBanner: false,
    textoAnalisado: "",
    analisando: false,
    timer: null,
    host: null,
    shadow: null,
    raizBanner: null,
    raizModal: null,
    modalAberto: false,
    bannerOculto: false,
    bannerVisivel: false,
    assinaturaBanner: "",
    permitirEnvio: false,
    ultimoBotao: null,
    ultimoRegistro: null,
    snapshotPendente: null,
    colagem: null,
    colagemEm: null,
    anexos: [],
    // Última caixa válida do compositor: mantém o aviso no lugar enquanto a
    // ferramenta recria o editor ao anexar/remover um arquivo.
    ultimaArea: null,
    // Desde quando o compositor deixou de ser encontrado. Uma re-criação do
    // editor não pode ser tratada como "a página perdeu o compositor" no
    // primeiro quadro; só depois do prazo a ausência é confirmada.
    campoAusenteDesde: 0,
    // Anexos desenhados no compositor cujos bytes ainda não chegaram.
    pendentesVisuais: [],
    // Desde quando o compositor mostra um anexo sem bytes disponíveis.
    anexosPendentesDesde: 0,
    anexoNaoVerificado: false,
    raizesDeCaptura: [],
    entradasDeCaptura: null,
    diagnosticoAnexos: [],
    diagnosticoAtivo: false,
    raizesSombra: [],
    varreduraEm: 0,
    urlAtual: location.href,
    observador: null,
    observadorTamanho: null,
    alvosTamanho: [],
    localizarTimer: null,
    posicaoTimer: null,
    vigias: [],
    encerrado: false,
    interfaceIniciada: false,
    eventosRegistrados: false,
    sincronizacaoIniciada: false,
    sincronizacaoTimer: null,
    limpandoPrompt: null,
    timerAjudaEnvio: null,
    textoIgnorado: "",
    ignorarTextoAte: 0,
    // Desde quando existe um pedido de análise pendente. Impede que eventos
    // sucessivos (digitação, re-render) adiem a análise indefinidamente.
    analisePedidaEm: 0,
    tema: "claro",
    temaEm: 0,
    varreduraInicialAgendada: false,
  };

  // -------------------------------------------------------------------------
  // Utilidades
  // -------------------------------------------------------------------------

  function criarId() {
    try {
      if (crypto && typeof crypto.randomUUID === "function") return crypto.randomUUID();
    } catch (erro) {
      /* ambientes sem randomUUID */
    }
    return "evt-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  /** Impressão digital simples para deduplicar envios sem guardar o texto. */
  function impressao(texto) {
    var hash = 2166136261;
    for (var i = 0; i < texto.length; i++) {
      hash ^= texto.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(36) + "-" + texto.length;
  }

  function hostNormalizado() {
    return location.hostname.replace(/^www\./, "");
  }

  function siteParaHost(host) {
    var chaves = Object.keys(SITES_POR_HOST);
    for (var i = 0; i < chaves.length; i++) {
      if (host === chaves[i] || host.endsWith("." + chaves[i])) return SITES_POR_HOST[chaves[i]];
    }
    return null;
  }

  function detectarSite() {
    return siteParaHost(hostNormalizado());
  }

  function siteAutorizado() {
    var site = detectarSite();
    var grupo = site ? String(site.id || "") : "";
    var ativos = estado.settings.sitesAtivos || [];
    return Boolean(grupo) && ativos.indexOf(grupo) >= 0;
  }

  function monitoramentoAtivo() {
    return Boolean(estado.settings.monitoramentoAtivo) && siteAutorizado();
  }

  function motor() {
    return globalThis.PainelDetectores || null;
  }

  function mensagemDoNivel(nivel) {
    var mensagens = estado.config.mensagens || {};
    return mensagens[nivel] || MENSAGENS_PADRAO[nivel];
  }

  /**
   * Diagnóstico de anexos — metadados apenas.
   *
   * Registra ferramenta, tipo, evento de captura, se o File foi obtido, estado
   * do processamento, duração e motivo de falha. Nunca registra conteúdo,
   * texto extraído, nome de arquivo, URL ou dado pessoal. Fica em memória
   * (anel de 200 eventos) e só vai ao console quando o modo de diagnóstico é
   * ligado no armazenamento local (`diagnosticoAnexos`).
   */
  function registrarDiagnostico(evento, dados) {
    var item = {
      em: new Date().toISOString(),
      ferramenta: estado.site ? estado.site.nome || estado.site.id : hostNormalizado(),
      evento: String(evento || ""),
    };
    var origem = dados || {};
    Object.keys(origem).forEach(function (chave) {
      var valor = origem[chave];
      if (valor === undefined || valor === null) return;
      item[chave] =
        typeof valor === "number" || typeof valor === "boolean" ? valor : String(valor);
    });
    item.build = DIAG_BUILD;
    item.anexosLogicos = estado.anexos ? estado.anexos.length : 0;
    try {
      item.desdeInicioMs = Math.round(performance.now());
    } catch (erro) {
      item.desdeInicioMs = 0;
    }
    estado.diagnosticoAnexos.push(item);
    if (estado.diagnosticoAnexos.length > 400) estado.diagnosticoAnexos.shift();
    if (estado.diagnosticoAtivo) {
      try {
        console.debug("[Sentinela][anexos]", item);
      } catch (erro) {
        /* console indisponível */
      }
    }
  }

  // -------------------------------------------------------------------------
  // Inicialização
  // -------------------------------------------------------------------------

  /**
   * A extensão pode ser atualizada (ou desligada) com a página já aberta. Nesse
   * caso o script antigo continua na página, mas perde o contato com a extensão
   * — o navegador responde "Extension context invalidated". Em vez de repetir
   * erro no console, o monitoramento é encerrado com um aviso único.
   */
  function contextoAtivo() {
    try {
      return Boolean(chrome && chrome.runtime && chrome.runtime.id);
    } catch (erro) {
      return false;
    }
  }

  function encerrarPorAtualizacao() {
    if (estado.encerrado) return;
    estado.encerrado = true;
    if (estado.observador) {
      estado.observador.disconnect();
      estado.observador = null;
    }
    estado.vigias.forEach(function (id) {
      clearInterval(id);
    });
    estado.vigias = [];
    if (estado.sincronizacaoTimer) {
      clearInterval(estado.sincronizacaoTimer);
      estado.sincronizacaoTimer = null;
    }
    if (estado.timer) {
      clearTimeout(estado.timer);
      estado.timer = null;
    }
    esconderInterface();
    console.info(
      "[Sentinela] extensão atualizada. Recarregue a página para reativar o monitoramento.",
    );
  }

  function ehContextoInvalido(erro) {
    var texto = String((erro && erro.message) || erro || "").toLowerCase();
    return texto.indexOf("context invalidated") >= 0 || texto.indexOf("message port closed") >= 0;
  }

  function configuracaoLocal(valor) {
    var copia = Object.assign({}, valor || {});
    // A política de monitoramento agora é global, definida no painel.
    delete copia.monitoramentoAtivo;
    delete copia.sitesAtivos;
    return Object.assign({}, CONFIGURACAO_PADRAO, copia);
  }

  /**
   * Liga a infraestrutura uma única vez. Pode ser chamada de novo quando o
   * painel ativa um chat que estava desligado; antes, isso só funcionava depois
   * de recarregar a página.
   */
  function garantirMonitoramento() {
    if (estado.encerrado) return false;
    estado.site = detectarSite();
    if (!estado.site) return false;
    criarInterface();
    if (!estado.eventosRegistrados) {
      registrarEventos();
      estado.eventosRegistrados = true;
    }
    if (!estado.observador) observarCampo();
    agendarVarreduraInicial();
    ligarCapturaDeArquivos();
    return true;
  }

  function normalizarTema(valor) {
    return valor === "escuro" ? "escuro" : "claro";
  }

  function aplicarTema(valor, em) {
    var escolhido = normalizarTema(valor);
    var momento = Number(em) || 0;
    // O tema é salvo em duas chaves; um evento atrasado não pode reverter o
    // valor mais novo escolhido nas opções.
    if (momento && estado.temaEm && momento < estado.temaEm) return;
    if (momento > estado.temaEm) estado.temaEm = momento;
    estado.tema = escolhido;
    if (estado.host) estado.host.dataset.tema = escolhido;
  }

  function iniciar() {
    if (!contextoAtivo()) return;

    // Etiqueta do build em execução: permite comparar a aba aberta com o ZIP
    // instalado antes de qualquer conclusão sobre o comportamento observado.
    try {
      console.info("[Sentinela] anexos · build " + DIAG_BUILD + " · " + hostNormalizado());
    } catch (erro) {
      /* console indisponível */
    }
    registrarDiagnostico("INICIO", { build: DIAG_BUILD, pagina: hostNormalizado() });

    // Remove uma interface órfã de uma injeção/versão anterior antes de decidir
    // se esta aba deve ou não continuar monitorada.
    var antigo = document.getElementById("sentinela-governanca-host");
    if (antigo) antigo.remove();

    iniciarAtualizacaoAoVivo();
    chrome.storage.local.get(
      [
        "configuracao",
        "cacheConfig",
        "temaExtensao",
        "temaExtensaoEm",
        "diagnosticoAnexos",
      ],
      function (dados) {
        aplicarTema(dados.temaExtensao, dados.temaExtensaoEm);
        estado.diagnosticoAtivo = Boolean(dados.diagnosticoAnexos);
        estado.settings = configuracaoLocal(dados.configuracao);
        if (dados.cacheConfig) {
          aplicarConfig(dados.cacheConfig);
        }
        // Só monta a interface se a IA estiver realmente autorizada. Em uma IA
        // desativada, a aba continua escutando a política para poder voltar a
        // funcionar assim que o painel reativar, mas sem exibir aviso.
        if (monitoramentoAtivo()) garantirMonitoramento();
        solicitarConfig();
      },
    );
  }

  /**
   * Enquanto o chat estiver visível, confere a versão da política ao ganhar
   * foco e a cada 5 s. Assim uma alteração feita pelo administrador aparece
   * na conversa aberta sem recarregar a página nem pedir ação ao funcionário.
   */
  function iniciarAtualizacaoAoVivo() {
    if (estado.sincronizacaoIniciada) return;
    estado.sincronizacaoIniciada = true;

    function conferirSeVisivel() {
      if (estado.encerrado || document.visibilityState !== "visible") return;
      solicitarConfig();
    }

    estado.sincronizacaoTimer = setInterval(function () {
      // Vale para qualquer aba visível, mesmo quando o foco está no painel
      // administrativo em outra janela. É isso que faz o aviso sumir assim
      // que a IA é desativada, sem exigir clicar de volta no chat.
      if (estado.encerrado || document.visibilityState !== "visible") return;
      solicitarConfig();
    }, 5000);
    window.addEventListener("focus", conferirSeVisivel);
    document.addEventListener("visibilitychange", conferirSeVisivel);
  }

  function solicitarConfig() {
    if (!contextoAtivo()) return;
    try {
      chrome.runtime.sendMessage({ tipo: "OBTER_CONFIG" }, function (resposta) {
        if (chrome.runtime.lastError) return;
        if (resposta && resposta.cache) aplicarConfig(resposta.cache);
      });
    } catch (erro) {
      /* extensão recarregada: a página será atualizada pelo usuário */
    }
  }

  function aplicarConfig(cache) {
    if (!cache) return;
    aplicarCatalogo(cache.sites);
    estado.site = detectarSite();
    var regrasAnteriores = impressao(JSON.stringify(estado.config.regras || []));
    estado.config = {
      regras: Array.isArray(cache.regras) ? cache.regras : [],
      mensagens: Object.assign({}, MENSAGENS_PADRAO, cache.mensagens || {}),
      // Ativação e sites vêm do painel. O cache mantém a última política mesmo
      // quando o servidor está dormindo ou a rede falha.
      monitoramentoAtivo:
        typeof cache.monitoramentoAtivo === "boolean"
          ? cache.monitoramentoAtivo
          : estado.config.monitoramentoAtivo,
      sitesAtivos: Array.isArray(cache.sitesAtivos)
        ? cache.sitesAtivos.slice()
        : estado.config.sitesAtivos,
    };
    if (typeof estado.config.monitoramentoAtivo === "boolean") {
      estado.settings.monitoramentoAtivo = estado.config.monitoramentoAtivo;
    }
    if (Array.isArray(estado.config.sitesAtivos)) {
      estado.settings.sitesAtivos = estado.config.sitesAtivos.slice();
    }
    if (!estado.site) {
      removerInterface();
      return;
    }
    if (!monitoramentoAtivo()) {
      removerInterface();
      return;
    }
    // O texto extraído dos anexos é descartado depois da análise, então uma
    // troca de regras não pode reclassificá-los sem ler os bytes de novo. O
    // resultado anterior é mantido (nunca se perde um risco já detectado) e o
    // anexo passa a ser declarado como analisado com as regras anteriores.
    if (regrasAnteriores !== impressao(JSON.stringify(estado.config.regras || []))) {
      estado.anexos.forEach(function (anexo) {
        if (anexo.status === "pronto") anexo.regrasDesatualizadas = true;
      });
    }
    garantirMonitoramento();
    localizarCampo();
    if (estado.textoAnalisado || estado.anexos.length) analisar();
  }

  // -------------------------------------------------------------------------
  // Campo de entrada
  // -------------------------------------------------------------------------

  function observarCampo() {
    localizarCampo();

    estado.observador = new MutationObserver(agendarLocalizacao);
    estado.observador.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
    // O clique no controle nativo de remover é a evidência mais direta de que
    // o anexo saiu — independe de a ferramenta desmontar o cartão do DOM.
    document.addEventListener("click", tratarCliqueDeRemocao, true);

    // Alguns sites montam o editor apenas após interação do usuário.
    estado.vigias.push(setInterval(localizarCampo, 1500));
    // Gemini e Copilot às vezes trocam o conteúdo do editor sem disparar
    // "input" na janela. Este vigia compara o texto a cada 1 s; o evento
    // input/MutationObserver continua sendo o caminho rápido.
    estado.vigias.push(setInterval(vigiarTexto, INTERVALO_VIGIA));
    // Relógio próprio das operações de anexo: encerra leitura/análise em
    // estado explícito mesmo quando o compositor não é reconhecido (era o
    // "analisando…" eterno do Copilot). Não depende do DOM.
    estado.vigias.push(setInterval(vigiarOperacoesDeAnexo, INTERVALO_VIGIA_OPERACOES));
    window.addEventListener("resize", agendarPosicao, { passive: true });
    window.addEventListener("scroll", agendarPosicao, { passive: true });
    // Foco/visibilidade já são tratados por `iniciarAtualizacaoAoVivo`, que
    // mantém um único poll de política por aba.
  }

  /**
   * A extensão pode carregar depois de a página já ter restaurado um rascunho
   * ou um anexo. Esta varredura encontra esse conteúdo existente sem esperar
   * um evento de digitação/colagem.
   */
  function analisarConteudoExistente() {
    if (estado.encerrado || !monitoramentoAtivo() || !estado.campo) return;
    capturarAnexosExistentes();
    var texto = lerTexto();
    if (!texto.trim() && estado.anexos.length === 0) return;

    if (texto !== estado.textoAnalisado) {
      agendarAnalise(0);
      return;
    }
    if (estado.bannerVisivel || estado.bannerOculto) return;
    if (estado.analise.deteccoes.length > 0) {
      renderizarBanner();
    } else {
      // Cobre o caso em que a primeira análise ocorreu antes de o motor de
      // detectores estar disponível: repete uma vez, sem esperar uma tecla.
      analisar();
    }
  }

  function agendarVarreduraInicial() {
    if (estado.varreduraInicialAgendada) return;
    estado.varreduraInicialAgendada = true;
    [250, 1000, 2500, 5000].forEach(function (atraso) {
      setTimeout(function () {
        if (estado.encerrado || !contextoAtivo()) return;
        analisarConteudoExistente();
      }, atraso);
    });
  }

  /**
   * Bytes de uma prévia. Para `<img>` usa o canvas; para uma prévia pintada
   * como fundo CSS carrega a própria URL numa Image temporária (blob:/data:).
   * Prévia https de outra origem não pode ser desenhada: o caminho de bytes da
   * integração (adaptador) é quem resolve.
   */
  function blobDaImagem(imagem) {
    return new Promise(function (resolver) {
      var alvo = imagem;
      var ehImagemHtml = Boolean(imagem) && String(imagem.tagName || "").toUpperCase() === "IMG";

      function converter() {
        try {
          var largura = alvo.naturalWidth || alvo.width;
          var altura = alvo.naturalHeight || alvo.height;
          if (!largura || !altura) {
            resolver(null);
            return;
          }
          var canvas = document.createElement("canvas");
          canvas.width = largura;
          canvas.height = altura;
          var contexto = canvas.getContext("2d");
          if (!contexto) {
            resolver(null);
            return;
          }
          contexto.drawImage(alvo, 0, 0);
          canvas.toBlob(function (blob) {
            resolver(blob || null);
          }, "image/png");
        } catch (erro) {
          resolver(null);
        }
      }

      if (!ehImagemHtml) {
        var fonte = origemDaImagem(imagem);
        if (!/^(blob:|data:)/i.test(fonte)) {
          resolver(null);
          return;
        }
        try {
          alvo = new Image();
          alvo.addEventListener("load", converter, { once: true });
          alvo.addEventListener(
            "error",
            function () {
              resolver(null);
            },
            { once: true },
          );
          alvo.src = fonte;
        } catch (erro) {
          resolver(null);
        }
        return;
      }

      if (alvo.complete && alvo.naturalWidth) {
        converter();
        return;
      }
      alvo.addEventListener("load", converter, { once: true });
      alvo.addEventListener(
        "error",
        function () {
          resolver(null);
        },
        { once: true },
      );
      // Miniatura ainda carregando não é falha de captura: devolve a pendência
      // para a próxima leitura tentar de novo, em vez de marcar o anexo como
      // "não verificado" por 20 s (era o caso da primeira pintura do Gemini).
      setTimeout(function () {
        if (alvo.complete && alvo.naturalWidth) converter();
        else if (!alvo.complete) resolver({ pendente: true });
        else resolver(null);
      }, 4000);
    });
  }

  // -------------------------------------------------------------------------
  // Integrações por plataforma (adaptadores)
  // -------------------------------------------------------------------------
  //
  // CONTRATO COMUM. O adaptador descreve COMO a interface da ferramenta
  // desenha e entrega os anexos; ele nunca conta anexos, classifica risco,
  // guarda resultado ou decide remoção — isso é do gerenciador central, que é
  // o mesmo para todas as ferramentas.
  //
  //   id, nome, hosts
  //     identidade da integração; `hosts` é só a reserva quando o catálogo
  //     do servidor ainda não trouxe o `id` do site.
  //   regioesDeAnexos(detalhe) -> Element[]
  //     faixas desenhadas FORA do contêiner reconhecido do compositor
  //     (portal de prévia). Vazio quando a faixa está dentro da região.
  //   ajustarObservacao(observacao, contexto) -> {tipo, rotulo} | null
  //     o desenho esconde o tipo real do arquivo (nome em ramo irmão).
  //     Não altera contagem: só corrige tipo/rótulo da representação.
  //   bytesDaMiniatura(imagem) -> Promise<Blob|null> | null
  //     caminho de bytes próprio da ferramenta; `null` usa o canvas genérico.
  //   protegerAlemDaRegiao(unir, detalhe)
  //     retângulos que o aviso não pode cobrir (miniaturas, chips, remover).
  //
  // Um adaptador novo é um objeto desta lista. Nenhum outro ponto do núcleo
  // conhece seletor de ChatGPT, Gemini, Claude ou Copilot.

  /**
   * Cartão de uma miniatura desenhada perto do compositor.
   *
   * Sobe pelo DOM enquanto o contêiner ainda cabe num cartão de anexo e para no
   * primeiro ancestral que dê sinal de arquivo: um único nome, um controle de
   * remover ou uma classe de anexo/prévia. Nenhum seletor de plataforma entra
   * aqui: o sinal vale para qualquer ferramenta que desenhe a prévia fora do
   * editor. Sem isso, a imagem do Gemini que não usa as classes conhecidas
   * ficava invisível e nunca era analisada.
   */
  function cartaoDaMiniaturaProxima(imagem) {
    if (!imagem || imagem.nodeType !== 1) return null;
    var campo = estado.campo;
    if (campo && (contemElemento(imagem, campo) || contemElemento(campo, imagem))) return null;
    try {
      if (imagem.closest("button, a, [role='button'], [role='menuitem'], [role='tab']")) return null;
      if (imagem.closest("#sentinela-governanca-host")) return null;
    } catch (erro) {
      /* sem closest: segue com as medidas */
    }
    if (emRegiaoDeMensagem(imagem) && !emCompositor(imagem)) return null;
    var medidaDaImagem = medidas(imagem);
    // Miniatura ainda carregando não tem dimensão natural, mas o cartão já
    // existe: ela continua candidata para o carregamento ser acompanhado.
    if (
      !(Number(medidaDaImagem.width) >= 24 && Number(medidaDaImagem.height) >= 24) &&
      imagem.complete !== false
    ) {
      return null;
    }
    var melhor = null;
    var no = imagem;
    for (var passos = 0; passos < 5; passos++) {
      var pai = paiNoDom(no);
      if (!pai || pai.nodeType !== 1) break;
      if (campo && (contemElemento(pai, campo) || contemElemento(campo, pai))) break;
      if (ehRegiaoDeComposicao(pai)) break;
      var caixa = medidas(pai);
      if (!(caixa.width > 0 && caixa.height > 0)) break;
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) break;
      var nomes = 0;
      try {
        nomes = nomesDentro(pai).length;
      } catch (erro) {
        nomes = 0;
      }
      if (nomes > 1) break;
      var controles = 0;
      try {
        controles = pai.querySelectorAll(
          "button[aria-label*='remove' i], button[aria-label*='remover' i], " +
            "button[aria-label*='excluir' i], button[aria-label*='delete' i], " +
            "button[aria-label*='fechar' i], button[aria-label*='close' i], " +
            "button[title*='remove' i], button[title*='remover' i]",
        ).length;
      } catch (erro) {
        controles = 0;
      }
      var classe = "";
      try {
        classe =
          String(pai.getAttribute("class") || "") + " " + String(pai.getAttribute("id") || "");
      } catch (erro) {
        classe = "";
      }
      var pareceAnexo = /attach|preview|file|upload|chip|thumb|anexo|document/i.test(classe);
      if (nomes === 1 || controles > 0 || pareceAnexo) melhor = pai;
      no = pai;
    }
    return melhor;
  }

  /**
   * Faixas de anexo desenhadas em portal, perto do compositor. Usada pelos
   * adaptadores cuja ferramenta desenha a prévia fora do contêiner do editor
   * (Gemini e Copilot). O filtro de proximidade evita tratar um painel da
   * conversa como faixa de anexos.
   */
  /** Cartão de anexo a partir do controle de remover (sem depender de img/classe). */
  function cartaoDoControleDeRemocao(controle, regiao) {
    if (!controle || controle.nodeType !== 1) return null;
    var campo = estado.campo;
    if (campo && (contemElemento(controle, campo) || contemElemento(campo, controle))) return null;
    try {
      if (controle.closest("#sentinela-governanca-host")) return null;
    } catch (erro) {
      /* sem closest */
    }
    var melhor = null;
    var no = controle;
    for (var passos = 0; passos < 6; passos++) {
      var pai = paiNoDom(no);
      if (!pai || pai.nodeType !== 1) break;
      if (regiao && (pai === regiao || !contemElemento(regiao, pai))) break;
      if (campo && (contemElemento(pai, campo) || contemElemento(campo, pai))) break;
      if (ehRegiaoDeComposicao(pai)) break;
      if (ehContenedorDeFaixa(pai)) break;
      var caixa = medidas(pai);
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) break;
      var quantos = 0;
      try {
        quantos = pai.querySelectorAll(SELETOR_REMOVER).length;
      } catch (erro) {
        quantos = 0;
      }
      if (quantos > 1) break;
      if (Number(caixa.width) >= 24 && Number(caixa.height) >= 24) {
        melhor = pai;
      }
      no = pai;
    }
    return melhor;
  }

  function faixasDeAnexoProximas(detalhe) {
    var campo = estado.campo;
    if (!campo || !campo.isConnected) return [];
    var area = campo.getBoundingClientRect();
    if (!(area.width > 0 && area.height > 0)) return [];
    var raiz = campo.getRootNode ? campo.getRootNode() : document;
    var candidatos = [];
    try {
      candidatos = consultarNaRegiao(
        raiz,
        "[class*='attachment' i], [class*='file-preview' i], [class*='file-chip' i], [class*='upload-preview' i], [class*='anexo' i], [data-testid*='attachment' i], [data-test-id*='attachment' i], [style*='background-image']",
      ).slice(0, 120);
    } catch (erro) {
      candidatos = [];
    }
    // A prévia pode usar classes que a integração não conhece. O cartão da
    // própria miniatura é o sinal independente de seletor.
    var miniaturas = [];
    try {
      miniaturas = consultarNaRegiao(raiz, "img").slice(0, 60);
    } catch (erro) {
      miniaturas = [];
    }
    for (var m = 0; m < miniaturas.length && m < 40; m++) {
      var cartaoDaImagem = cartaoDaMiniaturaProxima(miniaturas[m]);
      if (cartaoDaImagem && candidatos.indexOf(cartaoDaImagem) < 0) {
        candidatos.push(cartaoDaImagem);
      }
    }
    // O controle de remover é prova de cartão mesmo quando a miniatura virou
    // ícone e o nome ficou truncado (Gemini depois do upload).
    var controles = [];
    try {
      controles = consultarNaRegiao(
        raiz,
        "button[aria-label*='remove' i], button[aria-label*='remover' i], " +
          "button[aria-label*='excluir' i], button[aria-label*='delete' i], " +
          "[role='button'][aria-label*='remove' i], [role='button'][aria-label*='remover' i], " +
          "[role='button'][aria-label*='excluir' i], [role='button'][aria-label*='delete' i]",
      ).slice(0, 40);
    } catch (erro) {
      controles = [];
    }
    for (var c = 0; c < controles.length; c++) {
      var cartaoDoControle = cartaoDoControleDeRemocao(controles[c], null);
      if (cartaoDoControle && candidatos.indexOf(cartaoDoControle) < 0) {
        candidatos.push(cartaoDoControle);
      }
    }
    var faixas = [];
    for (var i = 0; i < candidatos.length && faixas.length < MAXIMO_ANEXOS; i++) {
      var no = candidatos[i];
      if (!no || no.nodeType !== 1 || !no.isConnected) continue;
      if (no === campo || (estado.campo && contemElemento(no, estado.campo))) continue;
      if (detalhe && detalhe.regiao && contemElemento(detalhe.regiao, no)) continue;
      if (detalhe && detalhe.regiao && contemElemento(no, detalhe.regiao)) continue;
      if (ehRegiaoDeComposicao(no)) continue;
      if (!elementoVisivel(no)) continue;
      var caixa = medidas(no);
      if (!(caixa.width > 0 && caixa.height > 0)) continue;
      if (caixa.height > window.innerHeight * 0.4) continue;
      if (caixa.width > Math.max(area.width * 1.5, 480)) continue;
      if (caixa.bottom < area.top - 320 || caixa.top > area.bottom + 160) continue;
      if (caixa.right < area.left - 40 || caixa.left > area.right + 40) continue;
      var repetida = false;
      for (var f = 0; f < faixas.length; f++) {
        if (faixas[f] === no || contemElemento(faixas[f], no)) {
          repetida = true;
          break;
        }
      }
      if (!repetida) faixas.push(no);
    }
    return faixas;
  }

  /**
   * Bytes de uma prévia servida por http(s). O `fetch` da página costuma
   * recusar por CORS; nesse caso devolve `null` e o caminho genérico (canvas)
   * assume. Não é uma requisição ao servidor do Sentinela: é a própria imagem
   * que a ferramenta já carregou na aba.
   */
  function blobDeDataUrl(dados, mime) {
    var texto = String(dados || "");
    var partes = texto.indexOf(",") >= 0 ? texto.split(",") : ["", texto];
    var binario = atob(partes[1] || "");
    var bytes = new Uint8Array(binario.length);
    for (var i = 0; i < binario.length; i++) bytes[i] = binario.charCodeAt(i);
    return new Blob([bytes], { type: mime || "image/png" });
  }

  var PRAZO_PREVIA_MS = 2500;

  /** Guarda o resultado de cada estratégia de captura da prévia (sem URL). */
  function registrarTentativaPrevia(origem, estrategia, ok, erroTecnico, motivo, ms) {
    if (!origem) return;
    if (!composicao.previaTentativas) composicao.previaTentativas = {};
    var lista = composicao.previaTentativas[origem] || [];
    lista.push({
      estrategia: estrategia,
      ok: Boolean(ok),
      erroTecnico: ok ? "" : erroTecnico || "erro_local",
      motivo: ok ? "" : motivo || "",
      ms: ms || 0,
    });
    composicao.previaTentativas[origem] = lista.slice(-4);
    var chaves = Object.keys(composicao.previaTentativas);
    if (chaves.length > 24) delete composicao.previaTentativas[chaves[0]];
    registrarDiagnostico("PREVIA_ESTRATEGIA", {
      estrategia: estrategia,
      ok: Boolean(ok),
      erroTecnico: ok ? "" : erroTecnico || "erro_local",
      motivo: motivo || "",
      ms: ms || 0,
    });
  }

  /**
   * Busca a prévia pelo service worker. O `fetch` do content script sofre a
   * política de CORS da página; o worker, com permissão de host, lê a mesma
   * imagem que a ferramenta já carregou. Sem permissão, devolve null e o
   * caminho da página/canvas assume.
   */
  function buscarBytesDaImagemNoFundo(url) {
    if (!url || !chrome.runtime || typeof chrome.runtime.sendMessage !== "function") {
      registrarTentativaPrevia(url, "worker", false, "worker_indisponivel", "service worker indisponível", 0);
      return Promise.resolve(null);
    }
    var inicio = Date.now();
    return new Promise(function (resolver) {
      var respondido = false;
      var concluir = function (valor, erroTecnico, motivo) {
        if (respondido) return;
        respondido = true;
        registrarTentativaPrevia(url, "worker", Boolean(valor), erroTecnico, motivo, Date.now() - inicio);
        resolver(valor);
      };
      var limite = setTimeout(function () {
        registrarDiagnostico("PREVIA_FUNDO", { ok: false, motivo: "tempo esgotado" });
        concluir(null, "tempo_esgotado", "worker não respondeu no prazo");
      }, PRAZO_PREVIA_MS);
      try {
        chrome.runtime.sendMessage({ tipo: "BAIXAR_PREVIA", url: url }, function (resposta) {
          clearTimeout(limite);
          if (chrome.runtime.lastError || !resposta || !resposta.ok || !resposta.dados) {
            var detalhe =
              (resposta && resposta.motivo) ||
              (chrome.runtime.lastError ? "service worker indisponível" : "resposta inválida");
            var codigo = /url inv|lida/i.test(detalhe)
              ? "url_invalida"
              : /não é imagem/i.test(detalhe)
                ? "nao_imagem"
                : /tamanho/i.test(detalhe)
                  ? "arquivo_grande"
                  : /recusou/i.test(detalhe)
                    ? "captura_bloqueada_origem"
                    : /indispon|worker|message port|receiving end/i.test(detalhe)
                      ? "captura_sem_permissao"
                      : "falha_worker";
            registrarDiagnostico("PREVIA_FUNDO", { ok: false, motivo: detalhe });
            concluir(null, codigo, detalhe);
            return;
          }
          try {
            concluir(blobDeDataUrl(resposta.dados, resposta.mime), "", "");
          } catch (erro) {
            registrarDiagnostico("PREVIA_FUNDO", { ok: false, motivo: "resposta inválida" });
            concluir(null, "falha_worker", "bytes inválidos do worker");
          }
        });
      } catch (erro) {
        clearTimeout(limite);
        registrarDiagnostico("PREVIA_FUNDO", { ok: false, motivo: "service worker indisponível" });
        concluir(null, "captura_sem_permissao", "service worker indisponível");
      }
    });
  }

  function buscarBytesDaImagem(url) {
    var buscarFetch =
      typeof window !== "undefined" && typeof window.fetch === "function"
        ? window.fetch.bind(window)
        : typeof fetch === "function"
          ? fetch
          : null;
    if (!buscarFetch || !url) {
      registrarTentativaPrevia(url, "pagina_http", false, "http_indisponivel", "fetch indisponível", 0);
      return Promise.resolve(null);
    }
    var inicio = Date.now();
    var controlador = null;
    var limite = null;
    try {
      if (typeof AbortController === "function") {
        controlador = new AbortController();
        limite = setTimeout(function () {
          try {
            controlador.abort();
          } catch (erro) {
            /* já encerrado */
          }
        }, PRAZO_PREVIA_MS);
      }
    } catch (erro) {
      controlador = null;
    }
    var pedido;
    try {
      pedido = buscarFetch(url, {
        credentials: "omit",
        cache: "force-cache",
        mode: "cors",
        signal: controlador ? controlador.signal : undefined,
      });
    } catch (erro) {
      if (limite) clearTimeout(limite);
      registrarTentativaPrevia(url, "pagina_http", false, "captura_bloqueada_origem", "origem recusou a leitura", Date.now() - inicio);
      registrarDiagnostico("PREVIA_HTTP", { ok: false, motivo: "origem recusou a leitura" });
      return Promise.resolve(null);
    }
    return Promise.resolve(pedido)
      .then(function (resposta) {
        if (!resposta || !resposta.ok) {
          var status = resposta && resposta.status ? String(resposta.status) : "";
          throw Object.assign(new Error("http_status"), { erroTecnico: "http_status", motivo: status ? "HTTP " + status : "origem recusou a leitura" });
        }
        var tipo = "";
        try {
          tipo = String(resposta.headers && resposta.headers.get ? resposta.headers.get("content-type") : "");
        } catch (erro) {
          tipo = "";
        }
        if (tipo && tipo.indexOf("image/") !== 0) {
          throw Object.assign(new Error("nao_imagem"), { erroTecnico: "nao_imagem", motivo: "resposta não é imagem" });
        }
        return resposta.blob();
      })
      .then(function (blob) {
        if (limite) clearTimeout(limite);
        if (!blob || !blob.size || blob.size > LIMITE_ARQUIVO) {
          registrarTentativaPrevia(url, "pagina_http", false, "sem_bytes_previa", "sem bytes utilizáveis", Date.now() - inicio);
          registrarDiagnostico("PREVIA_HTTP", { ok: false, motivo: "sem bytes utilizáveis" });
          return null;
        }
        registrarTentativaPrevia(url, "pagina_http", true, "", "", Date.now() - inicio);
        registrarDiagnostico("PREVIA_HTTP", { ok: true, bytes: blob.size });
        return blob;
      })
      .catch(function (erro) {
        if (limite) clearTimeout(limite);
        var motivoErro = String((erro && erro.message) || "").toLowerCase();
        var erroTecnico =
          (erro && erro.erroTecnico) ||
          (motivoErro.indexOf("abort") >= 0 ? "tempo_esgotado" : "captura_bloqueada_origem");
        registrarTentativaPrevia(
          url,
          "pagina_http",
          false,
          erroTecnico,
          (erro && erro.motivo) || (erroTecnico === "tempo_esgotado" ? "fetch não respondeu no prazo" : "origem recusou a leitura"),
          Date.now() - inicio,
        );
        registrarDiagnostico("PREVIA_HTTP", { ok: false, motivo: "origem recusou a leitura" });
        return null;
      });
  }

  var ADAPTADOR_PADRAO = {
    id: "generico",
    nome: "Genérico",
    regioesDeAnexos: function () {
      return [];
    },
    ajustarObservacao: function () {
      return null;
    },
    bytesDaMiniatura: function () {
      return null;
    },
    protegerAlemDaRegiao: function () {},
  };

  var ADAPTADORES = [
    {
      id: "chatgpt",
      nome: "ChatGPT",
      hosts: ["chatgpt.com", "chat.openai.com"],
      /**
       * ChatGPT — miniatura e nome em ramos irmãos.
       *
       * O cartão real é `div.attachment > (div.thumb > img) + (div.info >
       * span[nome]) + button[remover]`. O nome não está no cartão da imagem,
       * então a prévia da primeira página de um PDF era lida como "imagem",
       * não casava com o registro do PDF e virava um segundo anexo — a
       * duplicação observada nos testes reais.
       *
       * O cartão é reconhecido por DOIS sinais juntos: um único nome de
       * arquivo e UM único controle de remover. A faixa com dois chips tem
       * dois botões e nunca é tomada por cartão, então uma imagem real ao lado
       * de um PDF não é absorvida.
       */
      ajustarObservacao: function (observacao, contexto) {
        if (!observacao) return null;
        var regiao = contexto && contexto.regiao;
        var no = observacao.elemento;
        var cartao = cartaoLogicoDe(no, regiao) || cartaoDeUmArquivo(no);
        var nomes = cartao ? nomesDentro(cartao) : [];
        var nomeCru = nomes.length === 1 ? nomes[0].rotulo : "";
        var nomeLimpo = nomeCru ? limparPrefixoDeEnvio(nomeCru) : "";
        var temPrefixo = Boolean(nomeLimpo) && nomeLimpo !== String(nomeCru).trim();
        var alvo = cartao || observacao.cartao || no;
        var falhou =
          textoIndicaFalhaDeUpload(alvo) || textoIndicaFalhaDeUpload(observacao.cartao);
        var emEnvio =
          textoIndicaEstadoEnvio(alvo) ||
          (observacao.estadoUpload === "enviando" && !nomeLimpo);
        // Rótulo escrito (ícone/texto do upload sem miniatura): pode chegar
        // como "Enviando arquivo.pdf", "Processando arquivo.pdf" ou
        // "Falha no upload" no cartão.
        if (observacao.tipo !== "imagem" || (!observacao.imagem && !observacao.origem)) {
          if (!nomeLimpo && !falhou && !emEnvio) return null;
          var ajusteTexto = {
            motivo: falhou
              ? "falha de upload no cartão"
              : nomeLimpo
                ? "rótulo de estado removido"
                : "estado de envio no cartão",
          };
          if (nomeLimpo && NOME_DE_ARQUIVO.test(nomeLimpo)) {
            ajusteTexto.rotulo = nomeLimpo;
            ajusteTexto.tipo = tipoDoRotulo(nomeLimpo);
          } else if (nomeLimpo) {
            return null;
          }
          if (falhou) ajusteTexto.estadoUpload = "falha";
          else if (emEnvio || temPrefixo) ajusteTexto.estadoUpload = "enviando";
          return ajusteTexto;
        }
        var ajuste = null;
        if (nomeLimpo && NOME_DE_ARQUIVO.test(nomeLimpo)) {
          ajuste = {
            tipo: tipoDoRotulo(nomeLimpo),
            rotulo: nomeLimpo,
            motivo: "nome do cartão em ramo irmão",
          };
        }
        if (falhou) {
          return {
            estadoUpload: "falha",
            motivo: "falha de upload no cartão",
          };
        }
        if (ajuste) {
          if (emEnvio || temPrefixo) {
            ajuste.estadoUpload = "enviando";
            ajuste.motivo = temPrefixo
              ? "prefixo de estado de envio removido"
              : "estado de envio no cartão";
          }
          return ajuste;
        }
        if (emEnvio) {
          return { estadoUpload: "enviando", motivo: "estado de envio no cartão" };
        }
        return null;
      },
    },
    {
      id: "gemini",
      nome: "Gemini",
      hosts: ["gemini.google.com"],
      /** A faixa pode ser desenhada fora do bloco reconhecido do editor. */
      regioesDeAnexos: function (detalhe) {
        return faixasDeAnexoProximas(detalhe);
      },
      /**
       * Gemini — prévia em https do Google.
       *
       * A miniatura é servida por `lh3.googleusercontent.com`. Desenhá-la em
       * canvas contamina o canvas (origem cruzada) e `toBlob` falha sempre,
       * então a imagem ficava "não verificada" apesar de estar anexada. O
       * caminho de bytes da integração tenta a própria URL da prévia antes de
       * cair no canvas.
       */
      bytesDaMiniatura: function (imagem) {
        var fonte = origemDaImagem(imagem);
        if (!/^https?:/i.test(fonte)) return null;
        // Worker e fetch da página correm juntos: uma estratégia bloqueada não
        // soma espera à outra. O primeiro caminho com bytes vence.
        return Promise.all([
          buscarBytesDaImagemNoFundo(fonte).catch(function () {
            return null;
          }),
          buscarBytesDaImagem(fonte).catch(function () {
            return null;
          }),
        ]).then(function (resultados) {
          return resultados[0] || resultados[1] || null;
        });
      },
      protegerAlemDaRegiao: function (unir, detalhe) {
        var faixas = faixasDeAnexoProximas(detalhe);
        for (var i = 0; i < faixas.length; i++) unir(medidas(faixas[i]));
      },
    },
    {
      id: "claude",
      nome: "Claude",
      hosts: ["claude.ai"],
      // Referência funcional: miniatura, nome e remover no mesmo cartão. O
      // adaptador não precisa de nenhum desvio; existe para deixar explícito
      // que o comportamento é intencional, não acidente do núcleo.
    },
    {
      id: "copilot",
      nome: "Copilot",
      hosts: ["copilot.microsoft.com", "copilot.cloud.microsoft", "copilot.com"],
      /** A faixa fica em portal próprio, dentro do Shadow DOM do compositor. */
      regioesDeAnexos: function (detalhe) {
        return faixasDeAnexoProximas(detalhe);
      },
      /**
       * Copilot — o aviso não pode cobrir a faixa de anexos.
       *
       * A faixa é desenhada acima do editor, às vezes fora do contêiner
       * reconhecido. Ela entra na área protegida mesmo fora da região lida, e
       * o posicionamento é recalculado a cada mudança de altura do compositor.
       */
      protegerAlemDaRegiao: function (unir, detalhe) {
        var faixas = faixasDeAnexoProximas(detalhe);
        for (var i = 0; i < faixas.length; i++) unir(medidas(faixas[i]));
      },
    },
  ];

  /**
   * Adaptador da ferramenta aberta. O `id` vem do catálogo do servidor; os
   * hosts são só a reserva para quando o catálogo ainda não chegou.
   */
  function adaptadorAtual() {
    var site = estado.site;
    var chaves = [site ? String(site.id || "") : "", hostNormalizado()];
    for (var i = 0; i < ADAPTADORES.length; i++) {
      var adaptador = ADAPTADORES[i];
      for (var c = 0; c < chaves.length; c++) {
        if (!chaves[c]) continue;
        if (adaptador.id === chaves[c]) return adaptador;
        if (adaptador.hosts && adaptador.hosts.indexOf(chaves[c]) >= 0) return adaptador;
      }
    }
    return ADAPTADOR_PADRAO;
  }

  // -------------------------------------------------------------------------
  // Anexos: gerenciador central da composição atual
  // -------------------------------------------------------------------------
  //
  // Este é o ÚNICO motor de anexos da extensão. Ele tem três peças:
  //
  //   adaptador  — `lerComposicao` descreve o que o compositor desenha AGORA,
  //                um item por anexo lógico (miniatura + nome do MESMO arquivo
  //                são uma coisa só);
  //   gerente    — `sincronizarComposicao` casa registros com representações,
  //                cria pendências e remove o que deixou de existir;
  //   operações  — `iniciarExtracao` processa os bytes e aplica o resultado
  //                somente ao registro que ainda está na composição.
  //
  // Não existe histórico: `estado.anexos` é a composição deste instante.
  // Nenhum resultado de arquivo removido pode voltar ao aviso.

  // Nome de arquivo exibido pelo chip. Espaços são comuns ("Captura de tela
  // 2026-12-05 123456.png") e antes impediam o reconhecimento do rótulo: a
  // miniatura ficava sem chave estável e o anexo podia ser re-capturado a cada
  // re-render. Barras, aspas e quebras continuam fora; a extensão é exigida no
  // fim, então uma frase comum não passa por arquivo.
  var NOME_DE_ARQUIVO =
    /^[^\s/\\"'<>|][^/\\"'<>\n]{0,79}\.(pdf|png|jpe?g|webp|gif|bmp|heic|heif|tiff?|docx?|xlsx?|pptx?|csv|txt|md|json|zip|rar|7z)$/i;
  var EXTENSOES_IMAGEM = /\.(png|jpe?g|webp|gif|bmp|heic|heif|tiff?)$/i;
  // A ferramenta desenha o MESMO arquivo com um rótulo transitório durante o
  // envio ("Enviando foto.png", "Uploading foto.png"). Esse prefixo é estado
  // visual do upload, nunca parte do nome nem uma nova anexação.
  var PREFIXO_ENVIO =
    /^(?:(?:enviando|uploading|sending|carregando|anexando|processando|processing|preparando|preparing|analisando|analyzing)[\s.:…–—-]+|fazendo\s+upload(?:\s+de)?[\s.:…–—-]+)/i;
  // O estado também pode vir depois do nome ("image.png Processando").
  var SUFIXO_ENVIO =
    /\s*[\(\[|·–—-]?\s*(?:enviando|uploading|sending|carregando|anexando|processando|processing|preparando|preparing|analisando|analyzing|anexado\s+no\s+chat)\s*[\)\]]?\s*[.…]*$/i;
  // Rótulo composto só por estado de interface nunca é nome de arquivo.
  var TEXTO_SO_ESTADO =
    /^(?:enviando|uploading|sending|carregando|anexando|processando|processing|preparando|preparing|analisando|analyzing|anexado(?:\s+no\s+chat)?|falha\s+no\s+upload|upload\s+failed)\s*[.…]*$/i;
  // O texto do cartão junta o nome e a mensagem sem espaço
  // ("...pngFalha no upload"), então não há fronteira de palavra antes dela.
  var SINAL_FALHA_UPLOAD =
    /(?:falha\s+no\s+upload|falha\s+ao\s+enviar|erro\s+no\s+upload|upload\s+falhou|upload\s+failed|failed\s+to\s+upload|n[ãa]o\s+foi\s+poss[íi]vel\s+enviar)\b/i;
  var SINAL_ESTADO_ENVIO =
    /\b(?:enviando|uploading|sending|carregando|anexando|processando|processing|preparando|preparing|analisando|analyzing)\b/i;

  function limparPrefixoDeEnvio(rotulo) {
    var texto = String(rotulo || "").replace(/\s+/g, " ").trim();
    for (var i = 0; i < 4; i++) {
      var antes = texto;
      texto = texto.replace(PREFIXO_ENVIO, "").trim();
      texto = texto.replace(SUFIXO_ENVIO, "").trim();
      if (texto === antes) break;
    }
    if (TEXTO_SO_ESTADO.test(texto)) return "";
    return texto;
  }

  function textoIndicaEstadoEnvio(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    var texto = "";
    try {
      texto = String(elemento.textContent || "").replace(/\s+/g, " ").trim();
    } catch (erro) {
      return false;
    }
    if (!texto || texto.length > 600) return false;
    return SINAL_ESTADO_ENVIO.test(texto);
  }

  /** Nome comparável: sem prefixo de estado de envio e sem caixa alta. */
  function rotuloDeComparacao(valor) {
    return normalizarRotulo(limparPrefixoDeEnvio(valor));
  }

  function nomesEquivalentes(a, b) {
    var limpoA = rotuloDeComparacao(a);
    var limpoB = rotuloDeComparacao(b);
    if (!limpoA || !limpoB) return false;
    return limpoA === limpoB || mesmoNome(limpoA, limpoB);
  }

  /** Sinal confiável da plataforma dentro de um cartão de anexo. */
  function textoIndicaFalhaDeUpload(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    var texto = "";
    try {
      texto = String(elemento.textContent || "").replace(/\s+/g, " ").trim();
    } catch (erro) {
      return false;
    }
    if (!texto || texto.length > 600) return false;
    return SINAL_FALHA_UPLOAD.test(texto);
  }

  // Origem de cada captura, como aparece no diagnóstico. Sem nome de arquivo.
  var MOTIVOS_DE_CAPTURA = {
    arquivo: "seleção (input de arquivo)",
    colar: "colagem",
    soltar: "arraste e solta",
    restaurado: "restauração do input",
    preview: "captura visual da miniatura",
  };

  // Contêiner visual de um anexo (chip, cartão, miniatura com nome).
  var LARGURA_MAXIMA_CHIP = 420;
  var ALTURA_MAXIMA_CHIP = 220;
  var LIMITE_ROTULO = 80;
  // Controle nativo de remover um anexo. É comportamento, não seletor de
  // plataforma: qualquer botão que se anuncie assim dentro do compositor é
  // evidência direta de que o usuário removeu o arquivo.
  var SELETOR_REMOVER =
    "button[aria-label*='remove' i], button[aria-label*='remover' i], " +
    "button[aria-label*='excluir' i], button[aria-label*='delete' i], " +
    "button[aria-label*='fechar' i], button[aria-label*='close' i], " +
    "button[title*='remove' i], button[title*='remover' i], button[title*='delete' i], " +
    "[role='button'][aria-label*='remove' i], [role='button'][aria-label*='remover' i], " +
    "[role='button'][aria-label*='excluir' i], [role='button'][aria-label*='delete' i]";
  // Confirmações antes de afirmar que uma representação sumiu. Duas leituras
  // só valem como duas confirmações se forem independentes no tempo: o mesmo
  // MutationObserver dispara várias sincronizações no mesmo quadro e, antes,
  // duas leituras separadas por ~1 ms removiam o anexo no meio da re-pintura.
  var LEITURAS_PARA_REMOVER = 2;
  // A remoção visual sem clique precisa de duas leituras independentes, mas
  // em intervalo curto: uma repintura transitória do cartão (Gemini troca a
  // miniatura quando a imagem termina de carregar) não pode apagar o
  // resultado, e uma remoção real oculta o aviso em menos de meio segundo.
  var INTERVALO_MINIMO_ENTRE_LEITURAS = 140;
  var JANELA_CONFIRMACAO_REMOCAO = 320;
  // Arquivo selecionado que a ferramenta nunca desenhou e com a faixa vazia:
  // não há como distinguir "não anexado" de "removido antes de aparecer". O
  // resultado é mantido por este prazo e depois retirado, para o alerta não
  // ficar preso a um anexo que não existe na tela.
  var PRAZO_ANEXO_NAO_DESENHADO = 6000;
  // Etiqueta do build de diagnóstico. Não altera comportamento: serve para
  // confirmar, no navegador, que o código em execução é o deste arquivo.
  var DIAG_BUILD = "5.0.9-fix10";
  var INTERVALO_NOVA_CAPTURA = 20000;
  // Leitura de bytes sem fim (FileReader travado, arquivo preso, aba suspensa).
  // O vigia de operações encerra em falha declarada, nunca em "lendo…".
  var PRAZO_LEITURA_BYTES = 20000;
  // Relógio próprio do vigia de operações: não depende do DOM nem do
  // sincronizador do compositor (que só roda com o campo reconhecido).
  var INTERVALO_VIGIA_OPERACOES = 2000;

  var composicao = {
    // Muda quando a composição inteira é substituída (nova conversa). Um
    // resultado de extração só vale para a geração em que foi pedido.
    geracao: 0,
    versao: 0,
    operacoes: 0,
    observacoes: [],
    // Quantos anexos a última leitura confiável desenhou. Uma queda nesse
    // número é a única prova visual de remoção; um re-render mantém a contagem.
    contagemAnterior: 0,
    // Identidade opaca de elementos (hash do caminho de tags + índice).
    idsVisuais: null,
    representacoesVistas: {},
    ajustesVistos: {},
    ultimaMarcaRegiao: "",
    ultimaAssinaturaDiagnostico: "",
    regiaoConfiavel: false,
    herdados: [],
    arquivosLidos: null,
    capturas: {},
    falhas: {},
    // Falhas definitivas de captura visual por representação (chave técnica,
    // nunca nome/URL). Explica por que uma pendência terminou não verificada.
    falhasVisuais: {},
    previaTentativas: {},
    // Arquivos removidos pelo usuário e cartões que não podem voltar como
    // anexo pela releitura do input ou por uma nova captura.
    arquivosRemovidos: {},
    cartoesRemovidos: null,
    agendada: false,
    sincronizando: false,
    ultimaLeitura: 0,
    mudouEstadoAnexo: false,
  };

  /** Retângulo do elemento, com reserva para ambientes sem layout (jsdom). */
  function medidas(elemento) {
    try {
      var retangulo = elemento.getBoundingClientRect();
      if (retangulo && (retangulo.width > 0 || retangulo.height > 0)) return retangulo;
    } catch (erro) {
      /* elemento sem layout */
    }
    var dados = elemento.dataset || {};
    return {
      width: Number(dados.largura) || 0,
      height: Number(dados.altura) || 0,
      top: Number(dados.topo) || 0,
      left: Number(dados.esquerda) || 0,
    };
  }

  function normalizarRotulo(valor) {
    return String(valor || "")
      .replace(/\s+/g, " ")
      .replace(/[.…]+$/, "")
      .trim()
      .toLowerCase();
  }

  /**
   * Nome de arquivo exibido pelo chip. Só vale o texto inteiro do elemento: um
   * nome citado no meio de uma frase não é um anexo, e um contêiner que
   * desenha dois nomes não é o rótulo de nenhum deles.
   */
  function rotuloDoAnexo(elemento) {
    if (!elemento || elemento.nodeType !== 1) return "";
    var direto = String(
      elemento.getAttribute("title") || elemento.getAttribute("aria-label") || "",
    ).trim();
    if (direto && NOME_DE_ARQUIVO.test(direto)) return direto;
    if (elemento.childElementCount > 3) return "";
    for (var filho = 0; filho < elemento.children.length; filho++) {
      var textoDoFilho = String(elemento.children[filho].textContent || "")
        .replace(/\s+/g, " ")
        .trim();
      if (NOME_DE_ARQUIVO.test(textoDoFilho)) return "";
    }
    var texto = String(elemento.textContent || "")
      .replace(/\s+/g, " ")
      .trim();
    if (!texto || texto.length > LIMITE_ROTULO) return "";
    if (NOME_DE_ARQUIVO.test(texto)) return texto;
    return "";
  }

  function tipoDoRotulo(rotulo) {
    var texto = String(rotulo || "");
    if (/\.pdf$/i.test(texto)) return "pdf";
    if (EXTENSOES_IMAGEM.test(texto)) return "imagem";
    return "arquivo";
  }

  /**
   * Miniatura de anexo: qualquer `img` visível no compositor, não apenas
   * `blob:`/`data:`. O Gemini serve a prévia por uma URL https do Google;
   * restringir o seletor deixava a imagem invisível para o Sentinela.
   * Ícones dentro de botões/abas continuam fora pelo tamanho mínimo.
   */
  function ehMiniaturaDeAnexo(imagem) {
    if (!imagem || imagem.nodeType !== 1) return false;
    if (String(imagem.tagName || "").toUpperCase() !== "IMG") return false;
    var fonte = "";
    try {
      fonte = String(imagem.currentSrc || imagem.src || imagem.getAttribute("src") || "");
    } catch (erro) {
      fonte = "";
    }
    if (!fonte) return false;
    var caixa = medidas(imagem);
    var minimo = 24;
    try {
      if (
        typeof imagem.closest === "function" &&
        imagem.closest("button, a, [role='button'], [role='menuitem'], [role='tab']")
      ) {
        minimo = 40;
      }
    } catch (erro) {
      /* sem closest: usa o limite de miniatura */
    }
    return caixa.width >= minimo && caixa.height >= minimo;
  }

  function origemDaImagem(imagem) {
    if (!imagem) return "";
    try {
      var direta = String(imagem.currentSrc || imagem.src || imagem.getAttribute("src") || "");
      if (direta) return direta;
    } catch (erro) {
      /* elemento sem src */
    }
    // Prévia pintada como FUNDO CSS (o Gemini faz isso em algumas telas): a
    // URL da miniatura está em `background-image`, não num `<img>`.
    try {
      var estilo = window.getComputedStyle(imagem);
      var fundo = estilo && estilo.backgroundImage ? String(estilo.backgroundImage) : "";
      var achado = /url\(["']?([^"')]+)["']?\)/i.exec(fundo);
      if (achado) return achado[1];
    } catch (erro) {
      /* sem estilo calculado */
    }
    return "";
  }

  function contemElemento(candidato, alvo) {
    if (!candidato || !alvo) return false;
    var no = alvo;
    for (var passos = 0; no && no.nodeType === 1 && passos < 60; passos++) {
      if (no === candidato) return true;
      no = paiNoDom(no);
    }
    return false;
  }

  function ehRegiaoDeComposicao(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    var tag = String(elemento.tagName || "").toUpperCase();
    if (tag === "FORM" || tag === "FIELDSET") return true;
    for (var i = 0; i < REGIOES_DE_COMPOSITOR.length; i++) {
      try {
        if (elemento.matches(REGIOES_DE_COMPOSITOR[i])) return true;
      } catch (erro) {
        /* seletor sem suporte */
      }
    }
    return false;
  }

  /**
   * Região onde o compositor desenha os anexos, com o grau de confiança da
   * leitura. Sobe pelo DOM — inclusive Shadow DOM — até o contêiner de
   * composição mais externo. `confiavel` só é verdadeiro quando a região é um
   * contêiner reconhecido que contém o editor: apenas uma leitura confiável
   * pode afirmar que um anexo deixou de existir.
   */
  function regiaoDoCompositorDetalhada() {
    var campo = estado.campo;
    if (!campo || !campo.isConnected) {
      return { regiao: null, confiavel: false, motivo: "sem campo" };
    }

    var cadeia = [];
    var no = campo;
    for (var passos = 0; no && no.nodeType === 1 && passos < 10; passos++) {
      cadeia.push(no);
      no = paiNoDom(no);
    }
    for (var i = cadeia.length - 1; i >= 0; i--) {
      if (ehRegiaoDeComposicao(cadeia[i]) && contemElemento(cadeia[i], campo)) {
        return { regiao: cadeia[i], confiavel: true, motivo: "contêiner de composição" };
      }
    }
    var formulario = null;
    try {
      formulario = typeof campo.closest === "function" ? campo.closest("form, fieldset") : null;
    } catch (erro) {
      formulario = null;
    }
    if (formulario && contemElemento(formulario, campo)) {
      return { regiao: formulario, confiavel: true, motivo: "formulário" };
    }
    var pai = paiNoDom(campo);
    if (pai && pai.nodeType === 1) {
      return { regiao: pai, confiavel: false, motivo: "pai do editor" };
    }
    return { regiao: null, confiavel: false, motivo: "sem região" };
  }

  /**
   * `querySelectorAll` que atravessa o Shadow DOM aberto da região: Copilot
   * desenha a faixa de anexos dentro de um Web Component.
   */
  function consultarNaRegiao(regiao, seletor) {
    var encontrados = [];
    if (!regiao) return encontrados;
    var fila = [regiao];
    var passos = 0;
    while (fila.length && passos < 60) {
      var raiz = fila.shift();
      passos++;
      if (raiz.shadowRoot && fila.indexOf(raiz.shadowRoot) < 0) fila.push(raiz.shadowRoot);
      var lista = [];
      try {
        lista = raiz.querySelectorAll(seletor);
      } catch (erro) {
        lista = [];
      }
      for (var i = 0; i < lista.length; i++) {
        if (encontrados.indexOf(lista[i]) < 0) encontrados.push(lista[i]);
      }
      var filhos = [];
      try {
        filhos = raiz.querySelectorAll("*");
      } catch (erro) {
        filhos = [];
      }
      for (var f = 0; f < filhos.length && f < 600; f++) {
        if (filhos[f].shadowRoot) fila.push(filhos[f].shadowRoot);
      }
    }
    return encontrados;
  }

  /**
   * Elemento que o adaptador pode considerar como parte da composição.
   * Chip herdado de uma navegação SPA e conteúdo de mensagem ficam de fora.
   */
  function elegivelNaComposicao(elemento, faixaDoAdaptador) {
    if (!elemento || elemento.nodeType !== 1) return false;
    if (elemento === estado.campo) return false;
    if (estado.campo && (contemElemento(elemento, estado.campo) || contemElemento(estado.campo, elemento))) {
      return false;
    }
    for (var i = 0; i < composicao.herdados.length; i++) {
      var herdado = composicao.herdados[i];
      if (herdado && herdado.isConnected && (herdado === elemento || contemElemento(herdado, elemento))) {
        return false;
      }
    }
    // Contêiner de composição reconhecido vence o veto de "região de
    // mensagem": no Gemini a faixa de anexos fica no bloco da conversa. Uma
    // faixa apontada pelo adaptador também: ela já foi reconhecida como área de
    // anexos, e o veto descartava a prévia antes da captura.
    if (!faixaDoAdaptador && !emCompositor(elemento) && emRegiaoDeMensagem(elemento)) return false;
    return true;
  }

  /** Nomes de arquivo desenhados dentro de um elemento, sem repetir o mesmo. */
  function nomesDentro(elemento) {
    var nomes = [];
    var nos = [];
    try {
      nos = elemento.querySelectorAll("span, div, p, a, b, strong, figcaption");
    } catch (erro) {
      return nomes;
    }
    for (var i = 0; i < nos.length && i < 80; i++) {
      if (nos[i] === elemento) continue;
      var rotulo = rotuloDoAnexo(nos[i]);
      if (!rotulo) continue;
      var repetido = false;
      for (var k = 0; k < nomes.length; k++) {
        if (!mesmoNome(normalizarRotulo(nomes[k].rotulo), normalizarRotulo(rotulo))) continue;
        if (contemElemento(nomes[k].elemento, nos[i]) || contemElemento(nos[i], nomes[k].elemento)) {
          repetido = true;
          break;
        }
      }
      if (!repetido) nomes.push({ elemento: nos[i], rotulo: rotulo });
    }
    return nomes;
  }

  /**
   * O nome pertence a ESTA miniatura quando os dois estão no mesmo item: o pai
   * imediato de um contém o outro. É a assinatura do cartão "miniatura + nome".
   * Um nome em outro chip da mesma faixa não entra.
   */
  function rotuloDaMesmaMiniatura(nome, imagem) {
    if (!nome || !imagem) return false;
    var paiDaImagem = paiNoDom(imagem);
    if (paiDaImagem && paiDaImagem.nodeType === 1 && paiDaImagem !== estado.campo && contemElemento(paiDaImagem, nome)) {
      return true;
    }
    var paiDoNome = paiNoDom(nome);
    if (paiDoNome && paiDoNome.nodeType === 1 && paiDoNome !== estado.campo && contemElemento(paiDoNome, imagem)) {
      return true;
    }
    return false;
  }

  /**
   * Contêiner do cartão de uma miniatura. Sobe pelo DOM enquanto o pai não
   * agrupar outro anexo (outra miniatura ou o nome de outro arquivo). Para no
   * próprio item: uma faixa com dois chips não absorve nenhum deles.
   */
  function grupoDaMiniatura(imagem, regiao) {
    var grupo = imagem;
    for (var passos = 0; passos < 4; passos++) {
      var pai = paiNoDom(grupo);
      if (!pai || pai === regiao || !contemElemento(regiao, pai)) break;
      if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) break;
      if (ehRegiaoDeComposicao(pai)) break;
      var caixa = medidas(pai);
      if (!(caixa.width > 0 && caixa.height > 0)) break;
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) break;

      var outrasMiniaturas = 0;
      try {
        var candidatas = pai.querySelectorAll("img");
        for (var i = 0; i < candidatas.length; i++) {
          if (candidatas[i] === imagem) continue;
          if (!ehMiniaturaDeAnexo(candidatas[i])) continue;
          if (elegivelNaComposicao(candidatas[i])) outrasMiniaturas++;
        }
      } catch (erro) {
        outrasMiniaturas = 0;
      }
      if (outrasMiniaturas) break;

      var nomesEstranhos = 0;
      var nomes = nomesDentro(pai);
      for (var n = 0; n < nomes.length; n++) {
        if (rotuloDaMesmaMiniatura(nomes[n].elemento, imagem)) continue;
        nomesEstranhos++;
      }
      if (nomesEstranhos) break;
      grupo = pai;
    }
    return grupo;
  }

  function rotuloDaMiniatura(imagem, grupo) {
    var nomes = nomesDentro(grupo);
    for (var i = 0; i < nomes.length; i++) {
      if (rotuloDaMesmaMiniatura(nomes[i].elemento, imagem)) return nomes[i].rotulo;
    }
    return "";
  }

  /** Posição visual grosseira: desempate quando o chip é redesenhado. */
  function assinaturaDaObservacao(elemento, chave) {
    var caixa = medidas(elemento);
    return (
      chave +
      "|" +
      Math.round((Number(caixa.top) || 0) / 8) +
      "|" +
      Math.round((Number(caixa.left) || 0) / 8)
    );
  }

  function chaveDaObservacao(observacao) {
    // Miniatura sem nome não tem identidade textual. A origem da imagem
    // distingue três miniaturas diferentes; a posição cobre o re-render que
    // troca a URL do blob.
    if (observacao.tipo === "imagem" && !observacao.rotulo) {
      return "imagem|#" + impressao(observacao.origem || "");
    }
    return observacao.tipo + "|" + normalizarRotulo(observacao.rotulo);
  }

  function mesmoNome(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    var menor = a.length <= b.length ? a : b;
    var maior = menor === a ? b : a;
    if (menor.length < 5) return false;
    // As ferramentas truncam o nome do meio ("sentinela_teste_docu…").
    return maior.indexOf(menor) === 0;
  }

  /**
   * ADAPTADOR: uma lista de anexos lógicos desenhados neste instante.
   *
   * Cada item tem `elemento` (a representação viva usada como âncora), `grupo`
   * (o cartão), `tipo`, `rotulo` e, para miniaturas, `imagem`/`origem`.
   */
  /**
   * Cartão de uma representação: o pai imediato quando ele ainda cabe num
   * cartão de anexo. É o que distingue "duas imagens do MESMO cartão"
   * (miniatura + prévia ampliada) de "dois chips vizinhos", que têm pais
   * diferentes. Não usa nome de arquivo como critério.
   */
  function cartaoDoElemento(elemento, regiao) {
    var pai = paiNoDom(elemento);
    if (!pai || pai.nodeType !== 1 || pai === regiao) return elemento;
    if (!contemElemento(regiao, pai)) return elemento;
    if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) {
      return elemento;
    }
    if (ehRegiaoDeComposicao(pai)) return elemento;
    var caixa = medidas(pai);
    if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) return elemento;
    return pai;
  }

  /**
   * A representação pertence ao cartão de uma âncora já associada?
   *
   * Compara apenas o cartão da própria representação com o das âncoras — nunca
   * sobe até a faixa que contém todos os chips, senão um chip legítimo seria
   * absorvido pelo vizinho. Também aceita o caso inverso: a âncora registrada é
   * o próprio cartão (vínculo de prévia de PDF) e contém a representação.
   */
  /**
   * Cartão de UM arquivo: contêiner pequeno que desenha um único nome de
   * arquivo e não envolve o editor. É o que une a miniatura ao nome em ramos
   * irmãos sem absorver dois chips vizinhos (que desenham dois nomes).
   */
  function cartaoDeUmArquivo(elemento) {
    if (!elemento || elemento.nodeType !== 1) return null;
    var no = elemento;
    for (var passos = 0; passos < 4; passos++) {
      var pai = paiNoDom(no);
      if (!pai || pai.nodeType !== 1) return null;
      if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) {
        return null;
      }
      if (ehRegiaoDeComposicao(pai)) return null;
      var caixa = medidas(pai);
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) return null;
      var nomes = nomesDentro(pai);
      if (nomes.length > 1) return null;
      if (nomes.length === 1) return pai;
      no = pai;
    }
    return null;
  }

  /** Faixa/portal que agrupa vários cartões: nunca é um cartão único. */
  function ehContenedorDeFaixa(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    var marca = "";
    try {
      marca =
        String(elemento.getAttribute("class") || "") +
        " " +
        String(elemento.getAttribute("id") || "") +
        " " +
        String(elemento.getAttribute("data-testid") || "") +
        " " +
        String(elemento.getAttribute("data-test-id") || "");
    } catch (erro) {
      marca = "";
    }
    return /(?:^|[\s_-])(?:[a-z0-9]+[-_])*(?:attachments|anexos|strip|tray)(?:$|[\s_-])/i.test(
      marca,
    );
  }

  /**
   * Maior contêiner pequeno que ainda representa UM único anexo. Sobe pelo DOM
   * enquanto não encontrar um segundo nome, uma segunda miniatura ou um segundo
   * controle de remover. Miniatura, nome e texto de estado do MESMO cartão
   * chegam ao mesmo elemento; dois chips distintos (mesmo com o mesmo nome)
   * param cada um no próprio cartão.
   */
  function cartaoLogicoDe(elemento, regiao) {
    if (!elemento || elemento.nodeType !== 1) return null;
    var no = elemento;
    var melhor = null;
    var melhorResumo = null;
    // Cartões de prévia podem ser maiores que um chip de texto; o limite aqui
    // é só uma trava de segurança. Quem separa dois anexos é a estrutura:
    // dois nomes, duas miniaturas, dois controles ou a faixa da ferramenta.
    var larguraMaximaCartao = Math.max(LARGURA_MAXIMA_CHIP, 680);
    var alturaMaximaCartao = Math.max(ALTURA_MAXIMA_CHIP, 460);
    for (var passos = 0; passos < 7; passos++) {
      var pai = paiNoDom(no);
      if (!pai || pai.nodeType !== 1) break;
      if (regiao && (pai === regiao || !contemElemento(regiao, pai))) break;
      if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) {
        break;
      }
      if (ehRegiaoDeComposicao(pai)) break;
      if (ehContenedorDeFaixa(pai)) break;
      var caixa = medidas(pai);
      if (caixa.width > larguraMaximaCartao || caixa.height > alturaMaximaCartao) break;
      var nomes = nomesDentro(pai);
      if (nomes.length > 1) break;
      var imagensDeAnexo = 0;
      try {
        var imagens = pai.querySelectorAll("img");
        for (var i = 0; i < imagens.length; i++) {
          if (imagens[i] === elemento || ehMiniaturaDeAnexo(imagens[i])) imagensDeAnexo++;
        }
      } catch (erro) {
        imagensDeAnexo = 0;
      }
      if (imagensDeAnexo > 1) break;
      var controles = 0;
      try {
        controles = pai.querySelectorAll(SELETOR_REMOVER).length;
      } catch (erro) {
        controles = 0;
      }
      if (controles > 1) break;
      // Envoltório de um único filho: se o cartão atual já tem nome e uma
      // representação visual/controle, o pai costuma ser a faixa/portal. Não
      // subir evita que um único anexo seja ancorado na faixa inteira.
      var envoltorioUnico = false;
      try {
        envoltorioUnico = pai.children.length === 1 && pai.children[0] === no;
      } catch (erro) {
        envoltorioUnico = false;
      }
      if (
        melhor &&
        melhorResumo &&
        envoltorioUnico &&
        melhorResumo.nomes >= 1 &&
        (melhorResumo.imagens >= 1 || melhorResumo.controles >= 1)
      ) {
        break;
      }
      melhor = pai;
      melhorResumo = { nomes: nomes.length, imagens: imagensDeAnexo, controles: controles };
      no = pai;
    }
    return melhor;
  }

  /**
   * Unifica as observações que são representações do MESMO cartão. É o que
   * impede que "miniatura sem nome" + "Processando arquivo.png" virem duas
   * pendências além do registro do arquivo. Dois cartões distintos nunca são
   * unidos, mesmo quando exibem nomes iguais.
   */
  function unificarObservacoesPorCartao(observacoes, regiao) {
    if (!observacoes || observacoes.length < 2) return observacoes;
    var grupos = [];
    for (var i = 0; i < observacoes.length; i++) {
      var observacao = observacoes[i];
      var cartao = cartaoLogicoDe(observacao.elemento, regiao);
      if (!cartao) {
        grupos.push({ cartao: null, itens: [observacao] });
        continue;
      }
      var grupo = null;
      for (var g = 0; g < grupos.length; g++) {
        var cartaoDoGrupo = grupos[g].cartao;
        if (
          cartaoDoGrupo &&
          (cartaoDoGrupo === cartao ||
            contemElemento(cartaoDoGrupo, cartao) ||
            contemElemento(cartao, cartaoDoGrupo))
        ) {
          grupo = grupos[g];
          // Mantém o cartão mais externo que ainda é de UM anexo (o mais
          // abrangente contém miniatura, nome e estado do mesmo arquivo).
          if (contemElemento(cartao, cartaoDoGrupo)) grupo.cartao = cartao;
          break;
        }
      }
      if (!grupo) {
        grupo = { cartao: cartao, itens: [] };
        grupos.push(grupo);
      }
      grupo.itens.push(observacao);
    }
    var houveUniao = false;
    var resultado = [];
    grupos.forEach(function (grupo) {
      if (grupo.itens.length === 1) {
        resultado.push(grupo.itens[0]);
        return;
      }
      houveUniao = true;
      var base = grupo.itens[0];
      for (var b = 0; b < grupo.itens.length; b++) {
        if (grupo.itens[b].imagem) {
          base = grupo.itens[b];
          break;
        }
      }
      var unificado = Object.assign({}, base);
      unificado.cartao = grupo.cartao;
      unificado.grupo = grupo.cartao;
      var rotuloEscolhido = "";
      var tipoEscolhido = "";
      var estadoEscolhido = "";
      grupo.itens.forEach(function (item) {
        if (item.rotulo) {
          var limpo = limparPrefixoDeEnvio(item.rotulo);
          if (!limpo || TEXTO_SO_ESTADO.test(limpo)) return;
          if (NOME_DE_ARQUIVO.test(limpo)) {
            if (!rotuloEscolhido || limpo.length > rotuloEscolhido.length) {
              rotuloEscolhido = limpo;
              tipoEscolhido = tipoDoRotulo(limpo);
            }
          }
        }
        if (item.estadoUpload === "falha") estadoEscolhido = "falha";
        else if (item.estadoUpload === "enviando" && estadoEscolhido !== "falha") {
          estadoEscolhido = "enviando";
        }
        if (!unificado.adaptador && item.adaptador) unificado.adaptador = item.adaptador;
      });
      if (rotuloEscolhido) unificado.rotulo = rotuloEscolhido;
      if (tipoEscolhido) unificado.tipo = tipoEscolhido;
      if (estadoEscolhido) unificado.estadoUpload = estadoEscolhido;
      unificado.chave = chaveDaObservacao(unificado);
      unificado.assinatura = assinaturaDaObservacao(
        unificado.elemento,
        unificado.tipo + "|" + normalizarRotulo(unificado.rotulo),
      );
      resultado.push(unificado);
      var marca = "unificado|" + identidadeDoElemento(grupo.cartao);
      if (!composicao.ajustesVistos[marca]) {
        if (Object.keys(composicao.ajustesVistos).length > 40) composicao.ajustesVistos = {};
        composicao.ajustesVistos[marca] = true;
        registrarDiagnostico("OBSERVACOES_UNIFICADAS", {
          cartao: identidadeDoElemento(grupo.cartao),
          tipo: unificado.tipo,
          quantidade: grupo.itens.length,
          motivo: "representações do mesmo cartão de anexo",
        });
      }
    });
    return houveUniao ? resultado : observacoes;
  }

  function cartaoCompartilhado(elemento, cartao, ancoras) {
    if (!elemento || !ancoras || !ancoras.length) return null;
    var proprio = cartao || cartaoDeUmArquivo(elemento);
    for (var i = 0; i < ancoras.length; i++) {
      var ancora = ancoras[i];
      if (!ancora || ancora === elemento) continue;
      if (cartao && contemElemento(cartao, ancora)) return cartao;
      if (contemElemento(ancora, elemento)) return ancora;
      // Miniatura e nome em ramos irmãos do MESMO cartão (o desenho do
      // ChatGPT): o cartão tem um único nome e contém as duas representações.
      if (proprio && (contemElemento(proprio, ancora) || contemElemento(ancora, proprio))) {
        return proprio;
      }
    }
    return null;
  }

  function lerComposicao(regiao, opcoes) {
    var observacoes = [];
    if (!regiao || typeof regiao.querySelectorAll !== "function") return observacoes;
    var faixaDoAdaptador = Boolean(opcoes && opcoes.faixa);

    var miniaturas = consultarNaRegiao(regiao, "img");
    for (var i = 0; i < miniaturas.length; i++) {
      var imagem = miniaturas[i];
      if (!elegivelNaComposicao(imagem, faixaDoAdaptador)) continue;
      if (!ehMiniaturaDeAnexo(imagem)) continue;
      var grupo = grupoDaMiniatura(imagem, regiao);
      var cartaoDaImagem = cartaoDoElemento(imagem, regiao);
      var rotuloDaImagem = rotuloDaMiniatura(imagem, grupo);
      // Uma imagem dentro do cartão de um PDF é a PRÉVIA desse PDF: o nome do
      // cartão manda no tipo. Sem isso, a prévia entrava como "imagem", o
      // registro do PDF não conseguia casar com ela e a prévia virava fantasma.
      var tipoDaImagem = rotuloDaImagem ? tipoDoRotulo(rotuloDaImagem) : "imagem";
      observacoes.push({
        tipo: tipoDaImagem,
        rotulo: rotuloDaImagem,
        imagem: imagem,
        elemento: imagem,
        grupo: grupo,
        cartao: cartaoDaImagem,
        origem: origemDaImagem(imagem),
        chave: "",
        assinatura: "",
      });
    }

    // Prévia pintada como FUNDO CSS: o elemento é a miniatura, não um `<img>`.
    // Sem esta leitura, a imagem anexada no Gemini ficava invisível para a
    // captura e nunca era analisada.
    var fundos = [];
    try {
      fundos = consultarNaRegiao(
        regiao,
        "[class*='preview' i], [class*='thumb' i], [class*='attachment' i], [class*='upload' i], [class*='anexo' i], [class*='file' i], [style*='background-image']",
      );
    } catch (erro) {
      fundos = [];
    }
    for (var fb = 0; fb < fundos.length && fb < 80; fb++) {
      var elementoFundo = fundos[fb];
      if (!elegivelNaComposicao(elementoFundo, faixaDoAdaptador) || !elementoVisivel(elementoFundo)) {
        continue;
      }
      var caixaFundo = medidas(elementoFundo);
      if (!(caixaFundo.width >= 48 && caixaFundo.height >= 48)) continue;
      var origemFundo = origemDaImagem(elementoFundo);
      if (!/^(https?:|blob:|data:)/i.test(origemFundo)) continue;
      var cobertoFundo = false;
      for (var cf = 0; cf < observacoes.length; cf++) {
        var noObservado = observacoes[cf].elemento;
        if (noObservado === elementoFundo || contemElemento(elementoFundo, noObservado)) {
          cobertoFundo = true;
          break;
        }
      }
      if (cobertoFundo) continue;
      observacoes.push({
        tipo: "imagem",
        rotulo: "",
        imagem: elementoFundo,
        elemento: elementoFundo,
        grupo: grupoDaMiniatura(elementoFundo, regiao),
        cartao: cartaoDoElemento(elementoFundo, regiao),
        origem: origemFundo,
        chave: "",
        assinatura: "",
      });
    }

    var candidatos = consultarNaRegiao(regiao, "span, div, p, a, b, strong, figcaption");
    for (var c = 0; c < candidatos.length && c < 400; c++) {
      var no = candidatos[c];
      if (!elegivelNaComposicao(no, faixaDoAdaptador)) continue;
      if (!elementoVisivel(no)) continue;
      var rotulo = rotuloDoAnexo(no);
      if (!rotulo) continue;
      var coberto = false;
      for (var k = 0; k < observacoes.length; k++) {
        var existente = observacoes[k];
        if (contemElemento(existente.elemento, no) || contemElemento(no, existente.elemento)) {
          coberto = true;
          break;
        }
        if (
          existente.rotulo &&
          normalizarRotulo(existente.rotulo) === normalizarRotulo(rotulo) &&
          (contemElemento(existente.grupo, no) || contemElemento(existente.cartao, no))
        ) {
          coberto = true;
          break;
        }
      }
      if (coberto) continue;
      observacoes.push({
        tipo: tipoDoRotulo(rotulo),
        rotulo: rotulo,
        imagem: null,
        elemento: no,
        grupo: paiNoDom(no) || no,
        cartao: cartaoDoElemento(no, regiao),
        origem: "",
        chave: "",
        assinatura: "",
      });
    }

    for (var o = 0; o < observacoes.length; o++) {
      observacoes[o].chave = chaveDaObservacao(observacoes[o]);
      // A posição é o desempate de um re-render que troca a URL da miniatura:
      // usa tipo + nome, nunca a origem (o blob muda a cada pintura).
      observacoes[o].assinatura = assinaturaDaObservacao(
        observacoes[o].elemento,
        observacoes[o].tipo + "|" + normalizarRotulo(observacoes[o].rotulo),
      );
    }

    // A integração pode corrigir tipo/rótulo quando o desenho da ferramenta
    // esconde o arquivo real (ChatGPT: nome em ramo irmão). É só correção da
    // REPRESENTAÇÃO: contagem, risco e remoção continuam no gerenciador.
    var adaptador = adaptadorAtual();
    if (adaptador && typeof adaptador.ajustarObservacao === "function") {
      for (var a = 0; a < observacoes.length; a++) {
        var ajuste = null;
        try {
          ajuste = adaptador.ajustarObservacao(observacoes[a], { regiao: regiao });
        } catch (erro) {
          ajuste = null;
        }
        if (!ajuste) continue;
        if (ajuste.tipo) observacoes[a].tipo = ajuste.tipo;
        if (ajuste.rotulo) observacoes[a].rotulo = ajuste.rotulo;
        observacoes[a].chave = chaveDaObservacao(observacoes[a]);
        observacoes[a].assinatura = assinaturaDaObservacao(
          observacoes[a].elemento,
          observacoes[a].tipo + "|" + normalizarRotulo(observacoes[a].rotulo),
        );
        observacoes[a].adaptador = ajuste.motivo || "";
        observacoes[a].estadoUpload = ajuste.estadoUpload || "";
        // Uma linha por cartão ajustado, não por leitura do compositor.
        var marcaAjuste =
          identidadeDoElemento(observacoes[a].cartao) + "|" + observacoes[a].tipo;
        if (!composicao.ajustesVistos[marcaAjuste]) {
          if (Object.keys(composicao.ajustesVistos).length > 40) composicao.ajustesVistos = {};
          composicao.ajustesVistos[marcaAjuste] = true;
          registrarDiagnostico("OBSERVACAO_AJUSTADA", {
            adaptador: adaptador.id,
            cartao: identidadeDoElemento(observacoes[a].cartao),
            tipo: observacoes[a].tipo,
            motivo: ajuste.motivo || "",
          });
        }
      }
    }
    observacoes = unificarObservacoesPorCartao(observacoes, regiao);
    return observacoes;
  }

  /**
   * Cartões de anexo sem representação reconhecida.
   *
   * Um cartão pequeno com UM controle de remover é um anexo, mesmo quando o
   * nome está truncado e a miniatura virou ícone (Gemini). Ele não vira
   * pendência nem registro: apenas conta como representação para a remoção
   * não confundir "não sei ler o cartão" com "o anexo não existe mais".
   */
  function cartoesDeAnexoSemRepresentacao(raiz, observacoes) {
    var cartoes = [];
    if (!raiz) return cartoes;
    var controles = [];
    try {
      controles = consultarNaRegiao(raiz, SELETOR_REMOVER);
    } catch (erro) {
      controles = [];
    }
    for (var i = 0; i < controles.length && i < 24; i++) {
      var controle = controles[i];
      if (!controle || !controle.isConnected) continue;
      if (estado.campo && contemElemento(estado.campo, controle)) continue;
      var cartao = null;
      var no = controle;
      for (var passos = 0; passos < 6; passos++) {
        var pai = paiNoDom(no);
        if (!pai || pai.nodeType !== 1) break;
        if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) break;
        if (ehRegiaoDeComposicao(pai)) break;
        if (ehContenedorDeFaixa(pai)) break;
        var caixa = medidas(pai);
        if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) break;
        var quantos = 0;
        try {
          quantos = pai.querySelectorAll(SELETOR_REMOVER).length;
        } catch (erro) {
          quantos = 0;
        }
        if (quantos > 1) break;
        if (quantos === 1) cartao = pai;
        no = pai;
      }
      if (!cartao || cartoes.indexOf(cartao) >= 0) continue;
      if (!elementoVisivel(cartao)) continue;
      var coberto = false;
      for (var o = 0; o < observacoes.length; o++) {
        var nucleo = observacoes[o].cartao || observacoes[o].grupo || observacoes[o].elemento;
        if (!nucleo) continue;
        if (
          nucleo === cartao ||
          contemElemento(cartao, nucleo) ||
          contemElemento(nucleo, cartao)
        ) {
          coberto = true;
          break;
        }
      }
      if (!coberto) cartoes.push(cartao);
    }
    return cartoes;
  }

  /**
   * Cartões pequenos com classe de anexo, mesmo sem miniatura e sem nome
   * legível (Gemini troca a prévia por um chip de arquivo). Não conta o
   * contêiner da faixa: se houver um cartão-filho candidato, só o filho conta.
   */
  function cartoesDeAnexoPorClasse(raiz, observacoes, existentes) {
    if (!raiz) return [];
    var candidatos = [];
    try {
      candidatos = consultarNaRegiao(
        raiz,
        "[class*='attachment' i], [class*='file-chip' i], [class*='file-preview' i], [class*='upload-preview' i], [data-testid*='attachment' i], [data-test-id*='attachment' i]",
      ).slice(0, 80);
    } catch (erro) {
      candidatos = [];
    }
    var filtrados = [];
    for (var i = 0; i < candidatos.length; i++) {
      var no = candidatos[i];
      if (!no || no.nodeType !== 1 || !no.isConnected) continue;
      if (no === raiz) continue;
      if (ehContenedorDeFaixa(no)) continue;
      if (estado.campo && (contemElemento(no, estado.campo) || contemElemento(estado.campo, no))) continue;
      if (!elementoVisivel(no)) continue;
      var caixa = medidas(no);
      if (!(Number(caixa.width) >= 24 && Number(caixa.height) >= 24)) continue;
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) continue;
      var contemOutro = false;
      for (var j = 0; j < candidatos.length; j++) {
        if (candidatos[j] !== no && contemElemento(no, candidatos[j])) {
          contemOutro = true;
          break;
        }
      }
      if (contemOutro) continue;
      filtrados.push(no);
    }
    var cartoes = [];
    filtrados.forEach(function (no) {
      var coberto = false;
      for (var o = 0; o < observacoes.length; o++) {
        var nucleo = observacoes[o].cartao || observacoes[o].grupo || observacoes[o].elemento;
        if (!nucleo) continue;
        if (nucleo === no || contemElemento(no, nucleo) || contemElemento(nucleo, no)) {
          coberto = true;
          break;
        }
      }
      if (coberto) return;
      for (var e = 0; e < existentes.length; e++) {
        if (
          existentes[e] === no ||
          contemElemento(no, existentes[e]) ||
          contemElemento(existentes[e], no)
        ) {
          coberto = true;
          break;
        }
      }
      if (!coberto) cartoes.push(no);
    });
    return cartoes;
  }

  /**
   * Composição completa: a região reconhecida MAIS as faixas que a integração
   * aponta (portal de prévia). Deduplica por elemento — o mesmo chip visto por
   * dois caminhos é um só.
   */
  function lerComposicaoDaFerramenta(detalhe) {
    var regiao = detalhe ? detalhe.regiao : null;
    var observacoes = regiao ? lerComposicao(regiao) : [];
    var adaptador = adaptadorAtual();
    composicao.faixasLidas = 0;
    composicao.cartoesSemRepresentacao = 0;
    composicao.cartoesSemLista = [];
    if (!adaptador || typeof adaptador.regioesDeAnexos !== "function") {
      return observacoes;
    }
    var extras = [];
    try {
      extras = adaptador.regioesDeAnexos(detalhe) || [];
    } catch (erro) {
      extras = [];
    }
    // A faixa em portal continua sendo lida mesmo quando o contêiner do
    // compositor não foi reconhecido nesta leitura: a prévia pode estar
    // desenhada e visível enquanto a região do editor está sendo recriada.
    for (var i = 0; i < extras.length; i++) {
      var raiz = extras[i];
      if (!raiz || raiz === regiao || !raiz.isConnected) continue;
      var adicionais = lerComposicao(raiz, { faixa: true });
      for (var j = 0; j < adicionais.length; j++) {
        var repetida = false;
        for (var k = 0; k < observacoes.length; k++) {
          if (observacoes[k].elemento === adicionais[j].elemento) {
            repetida = true;
            break;
          }
        }
        if (repetida) continue;
        // Marca a origem: a única prova visual deste anexo é a faixa do
        // adaptador. A remoção dele exige confirmação, nunca uma leitura só.
        adicionais[j].adaptador = adaptador.id;
        observacoes.push(adicionais[j]);
      }
    }
    composicao.faixasLidas = extras.length;
    // Cartões de anexo que não têm miniatura nem nome reconhecível (ícone de
    // PDF com nome truncado). Contam como UMA representação cada.
    var cartoes = [];
    var colecionarCartoes = function (raiz) {
      if (!raiz || !raiz.isConnected) return;
      var lista = cartoesDeAnexoSemRepresentacao(raiz, observacoes);
      var porClasse = cartoesDeAnexoPorClasse(raiz, observacoes, cartoes.concat(lista));
      lista = lista.concat(porClasse);
      for (var c = 0; c < lista.length; c++) {
        if (cartoes.indexOf(lista[c]) >= 0) continue;
        var aninhado = false;
        for (var d = 0; d < cartoes.length; d++) {
          if (
            contemElemento(cartoes[d], lista[c]) ||
            contemElemento(lista[c], cartoes[d])
          ) {
            aninhado = true;
            break;
          }
        }
        if (!aninhado) cartoes.push(lista[c]);
      }
    };
    if (regiao) colecionarCartoes(regiao);
    for (var cx = 0; cx < extras.length; cx++) colecionarCartoes(extras[cx]);
    composicao.cartoesSemLista = cartoes;
    composicao.cartoesSemRepresentacao = cartoes.length;
    if (extras.length) {
      var marcaRegiao = adaptador.id + "|" + extras.length + "|" + observacoes.length;
      if (composicao.ultimaMarcaRegiao !== marcaRegiao) {
        composicao.ultimaMarcaRegiao = marcaRegiao;
        registrarDiagnostico("REGIAO_ADAPTADOR", {
          adaptador: adaptador.id,
          faixas: extras.length,
          observacoes: observacoes.length,
          motivo: "faixa fora do contêiner do compositor",
        });
      }
    }
    return observacoes;
  }

  /** Compatibilidade: posicionamento e diagnóstico leem a mesma lista. */
  function levantarAnexosVisiveis(regiao) {
    return lerComposicao(regiao);
  }

  /** Classe curta de um elemento, apenas para o diagnóstico. */
  function classeCurta(elemento) {
    if (!elemento || elemento.nodeType !== 1) return "";
    var bruto = "";
    try {
      bruto = String(elemento.getAttribute("class") || "");
    } catch (erro) {
      bruto = "";
    }
    var primeira = bruto.trim().split(/\s+/)[0] || "";
    return primeira.slice(0, 40);
  }

  /**
   * CENSO DO COMPOSITOR — apenas metadados.
   *
   * Serve para responder "por que este anexo não foi visto?" no navegador do
   * usuário: mostra quantas `img` existem na região lida, o tamanho, o esquema
   * da URL (nunca a URL nem o nome do arquivo) e, principalmente, os elementos
   * com cara de prévia que ficaram FORA da região lida.
   */
  function censoDoCompositor(regiao) {
    var censo = {
      regiao: Boolean(regiao),
      confiavel: composicao.regiaoConfiavel,
      campo: Boolean(estado.campo && estado.campo.isConnected),
      imagens: [],
      nomes: 0,
      fora: [],
    };
    if (!regiao) return censo;

    var resumoDaImagem = function (imagem, dentro) {
      var caixa = medidas(imagem);
      var fonte = origemDaImagem(imagem);
      var esquema = "";
      if (fonte.indexOf("data:") === 0) esquema = "data";
      else if (fonte.indexOf("blob:") === 0) esquema = "blob";
      else if (/^https?:/i.test(fonte)) esquema = "http";
      return {
        t: String(imagem.tagName || "").toLowerCase(),
        w: Math.round(Number(caixa.width) || 0),
        h: Math.round(Number(caixa.height) || 0),
        esquema: esquema,
        completa: Boolean(imagem.complete),
        natural: Boolean(imagem.naturalWidth),
        elegivel: dentro ? elegivelNaComposicao(imagem) : false,
        miniatura: dentro ? ehMiniaturaDeAnexo(imagem) : false,
        cartao: dentro ? Boolean(cartaoDoElemento(imagem, regiao)) : false,
        pai: classeCurta(paiNoDom(imagem)),
      };
    };

    var miniaturas = consultarNaRegiao(regiao, "img");
    for (var i = 0; i < miniaturas.length && i < 12; i++) {
      censo.imagens.push(resumoDaImagem(miniaturas[i], true));
    }
    censo.nomes = consultarNaRegiao(regiao, "span, div, p, a, b, strong, figcaption").filter(
      function (no) {
        return Boolean(rotuloDoAnexo(no));
      },
    ).length;

    // Elementos com cara de prévia fora da região lida: se a imagem aparece
    // aqui, o adaptador está olhando para o lugar errado.
    var suspeitos = [];
    try {
      suspeitos = Array.prototype.slice.call(
        document.querySelectorAll(
          "img, [class*='preview' i], [class*='attachment' i], [class*='upload' i], [class*='file-chip' i], [class*='anexo' i]",
        ),
      );
    } catch (erro) {
      suspeitos = [];
    }
    for (var s = 0; s < suspeitos.length && censo.fora.length < 8; s++) {
      var no = suspeitos[s];
      if (!no || no.nodeType !== 1) continue;
      if (contemElemento(regiao, no)) continue;
      if (!elementoVisivel(no)) continue;
      var caixaNo = medidas(no);
      if (Number(caixaNo.width) < 24 || Number(caixaNo.height) < 24) continue;
      censo.fora.push({
        t: String(no.tagName || "").toLowerCase(),
        classe: classeCurta(no),
        w: Math.round(Number(caixaNo.width) || 0),
        h: Math.round(Number(caixaNo.height) || 0),
        imgs: no.querySelectorAll ? no.querySelectorAll("img").length : 0,
        pai: classeCurta(paiNoDom(no)),
      });
    }
    return censo;
  }

  function registroAtivo(registro) {
    return Boolean(registro && registro.ativo && estado.anexos.indexOf(registro) >= 0);
  }

  /**
   * DIAGNÓSTICO DO CICLO DE VIDA — metadados apenas.
   *
   * Cada anexo tem um identificador técnico (`registro.id`, opaco, nunca o
   * nome do arquivo). As transições usam nomes estáveis para que uma perda de
   * resultado possa ser reconstruída: ATTACH_DETECTED, FILE_CAPTURED,
   * ANALYSIS_STARTED, ANALYSIS_COMPLETED, RESULT_APPLIED, ATTACHMENT_REMOVED,
   * RESULT_DISCARDED e ANALYSIS_FAILED. Nunca registra texto extraído, nome de
   * arquivo, URL, prompt ou credencial.
   */
  function estadoDoRegistro(registro) {
    if (!registro) return "ausente";
    if (!registro.ativo) return "removido";
    if (registro.status === "aguardando" || registro.status === "lendo") return "aguardando";
    if (registro.status === "analisando") return "analisando";
    if (registro.status === "pronto") return "analisado";
    return "nao-verificado";
  }

  /**
   * Identidade opaca do cartão/elemento visual: hash do caminho de tags e
   * índices até oito ancestrais. Não inclui texto, nome de arquivo nem URL.
   */
  function identidadeDoElemento(elemento) {
    if (!elemento || elemento.nodeType !== 1) return "";
    if (!composicao.idsVisuais) {
      try {
        composicao.idsVisuais = new WeakMap();
      } catch (erro) {
        composicao.idsVisuais = null;
      }
    }
    if (composicao.idsVisuais) {
      var guardado = composicao.idsVisuais.get(elemento);
      if (guardado) return guardado;
    }
    var trilha = [];
    var no = elemento;
    for (var passos = 0; no && no.nodeType === 1 && passos < 8; passos++) {
      var pai = paiNoDom(no);
      var indice = 0;
      if (pai) {
        var irmaos = pai.children || [];
        for (var i = 0; i < irmaos.length; i++) {
          if (irmaos[i] === no) {
            indice = i;
            break;
          }
        }
      }
      trilha.push(String(no.tagName || "").toLowerCase() + indice);
      no = pai;
    }
    var identidade = "el-" + impressao(trilha.join(">"));
    if (composicao.idsVisuais) {
      try {
        composicao.idsVisuais.set(elemento, identidade);
      } catch (erro) {
        /* elemento fora do WeakMap */
      }
    }
    return identidade;
  }

  function sanitizarErroTecnico(valor) {
    var texto = String(valor || "").toLowerCase();
    if (!texto) return "";
    if (/tempo esgotado|timeout/.test(texto)) return "tempo_esgotado";
    if (/extensão indisponível|receiving end|message port/.test(texto)) {
      return "extensao_indisponivel";
    }
    if (/extensão recarregada|context invalidated/.test(texto)) return "extensao_recarregada";
    if (/arquivo grande/.test(texto)) return "arquivo_grande";
    if (/vazio|empty/.test(texto)) return "arquivo_vazio";
    if (/bytes|leitura|file read|cancel/.test(texto)) return "falha_leitura_bytes";
    if (/cors|origem recusou|tipo cruzado|tainted|cross-origin/.test(texto)) return "captura_bloqueada_origem";
    if (/sem permiss|indisponível|indisponivel|worker/.test(texto)) return "captura_sem_permissao";
    if (/ocr|tesseract|ler a imagem|imagem/.test(texto)) return "falha_ocr";
    if (/pdf/.test(texto)) return "falha_pdf";
    if (/offscreen|extração|extracao/.test(texto)) return "falha_extracao_local";
    return "erro_local";
  }

  /** Causa curta e técnica exibida no aviso, sem URL, nome ou conteúdo. */
  function causaCurtaDaFalha(erroTecnico) {
    var mapa = {
      tempo_esgotado: "tempo esgotado",
      arquivo_vazio: "arquivo vazio",
      arquivo_grande: "arquivo acima do limite",
      falha_leitura_bytes: "falha ao ler bytes",
      falha_ocr: "falha no OCR local",
      falha_pdf: "falha ao ler o PDF",
      extensao_indisponivel: "extensão indisponível",
      extensao_recarregada: "extensão recarregada",
      captura_bloqueada_origem: "origem bloqueou a leitura (CORS)",
      captura_sem_permissao: "extensão sem acesso à origem",
      miniatura_nao_carregou: "miniatura não carregou",
      miniatura_sem_dimensoes: "miniatura sem dimensões",
      canvas_contaminado: "miniatura protegida (CORS)",
      canvas_indisponivel: "canvas indisponível",
      http_status: "origem recusou a prévia",
      nao_imagem: "resposta não é imagem",
      bytes_indisponiveis: "sem fonte de bytes",
      sem_bytes_previa: "sem bytes acessíveis da prévia",
    };
    return mapa[erroTecnico] || "falha local identificada";
  }

  function eventoDeAnexo(registro, evento, dados) {
    var extra = dados || {};
    registrarDiagnostico(evento, {
      anexo: registro ? registro.id : extra.anexo || "",
      tipo: registro ? registro.tipo : extra.tipo || "",
      via: registro ? registro.via : extra.via || "",
      origemCaptura: registro ? registro.via : extra.via || "",
      arquivoOriginal: registro ? Boolean(registro.arquivoOriginal) : extra.arquivoOriginal,
      origemBytes: registro ? registro.origemBytes || "" : extra.origemBytes || "",
      cartao: registro
        ? identidadeDoElemento(registro.cartaoVisual)
        : extra.cartao || "",
      desdeCriacaoMs: registro ? Date.now() - registro.criadoEm : extra.desdeCriacaoMs || 0,
      estadoAnterior:
        extra.de !== undefined ? extra.de : registro ? estadoDoRegistro(registro) : "",
      estadoNovo:
        extra.para !== undefined ? extra.para : registro ? estadoDoRegistro(registro) : "",
      operacao: registro ? registro.operacao : extra.operacao || 0,
      geracao: composicao.geracao,
      etapa: extra.etapa || "",
      leituraInicioEm: registro ? registro.leituraInicioEm || 0 : extra.leituraInicioEm,
      leituraFimEm: registro ? registro.leituraFimEm || 0 : extra.leituraFimEm,
      ocrInicioEm: registro ? registro.ocrInicioEm || 0 : extra.ocrInicioEm,
      ocrFimEm: registro ? registro.ocrFimEm || 0 : extra.ocrFimEm,
      erroTecnico: extra.erroTecnico || "",
      ok: extra.ok,
      bytes: extra.bytes,
      bytesEsperados: extra.bytesEsperados,
      caracteres: extra.caracteres,
      motivo: extra.motivo || "",
      motivoTecnico: extra.motivoTecnico || "",
      ms: extra.ms || 0,
      deteccoes: extra.deteccoes,
      nomeDisponivel: extra.nomeDisponivel,
      nomeOrigem: extra.nomeOrigem,
      disponivel: extra.disponivel,
      origemNome: extra.origemNome,
      nomePreservado: extra.nomePreservado,
      estadoUpload: extra.estadoUpload,
      fonteBytes: extra.fonteBytes,
      estrategia: extra.estrategia,
      fontesTentadas: extra.fontesTentadas,
    });
  }

  /** Muda o estado do registro registrando a transição (de → para). */
  function mudarEstado(registro, status, evento, motivo, dados) {
    var antes = estadoDoRegistro(registro);
    registro.status = status;
    var extra = dados || {};
    if (extra.erroTecnico) registro.erroTecnico = extra.erroTecnico;
    if (extra.etapa) registro.etapaFalha = extra.etapa;
    if (extra.motivoTecnico) registro.motivoTecnico = extra.motivoTecnico;
    eventoDeAnexo(registro, evento, {
      de: antes,
      para: estadoDoRegistro(registro),
      etapa: extra.etapa || "",
      erroTecnico: extra.erroTecnico || "",
      motivo: motivo || "",
      ms: extra.ms || 0,
      deteccoes: extra.deteccoes,
    });
  }

  /**
   * Impressão estável de um `File` recebido. A ferramenta pode reentregar o
   * MESMO arquivo como outra instância (o objeto é reconstruído a cada
   * repintura do cartão), e a identidade do objeto não serve para reconhecer
   * isso: nome, tamanho e data são os mesmos em qualquer instância.
   */
  function impressaoDoArquivo(arquivo) {
    if (!arquivo) return "";
    return [
      String(arquivo.name || ""),
      Number(arquivo.size) || 0,
      Number(arquivo.lastModified) || 0,
      String(arquivo.type || "").toLowerCase(),
    ].join("|");
  }

  function classificarArquivo(arquivo) {
    if (!arquivo) return null;
    var tipo = String(arquivo.type || "").toLowerCase();
    var nome = String(arquivo.name || "");
    if (tipo.indexOf("image/") === 0) return "imagem";
    if (tipo === "application/pdf") return "pdf";
    // Algumas ferramentas entregam o File sem MIME: decide pelo nome.
    if (EXTENSOES_IMAGEM.test(nome)) return "imagem";
    if (/\.pdf$/i.test(nome)) return "pdf";
    return null;
  }

  /** A representação ainda não está ligada a nenhum registro ativo? */
  function representacaoEmUso(observacao) {
    if (!observacao) return false;
    for (var i = 0; i < estado.anexos.length; i++) {
      var registro = estado.anexos[i];
      if (!registro || !registro.ativo) continue;
      if (registro.ancora && registro.ancora === observacao.elemento) return true;
      if (registro.cartaoVisual && observacao.cartao && registro.cartaoVisual === observacao.cartao) {
        return true;
      }
    }
    return false;
  }

  /**
   * Cartão já desenhado para o File que acabou de chegar. Prefere o nome
   * normalizado (sem "Enviando"); se só existe uma representação livre do
   * mesmo tipo, usa essa. Devolve null quando não há sinal suficiente.
   */
  function observacaoLivreParaArquivo(tipo, nome) {
    var lista = composicao.observacoes || [];
    var alvo = rotuloDeComparacao(nome);
    var livresDoTipo = [];
    for (var i = 0; i < lista.length; i++) {
      var obs = lista[i];
      if (!obs || !obs.elemento || !obs.elemento.isConnected) continue;
      if (representacaoEmUso(obs)) continue;
      var mesmoTipo = obs.tipo === tipo || obs.tipo === "arquivo";
      if (!mesmoTipo) continue;
      if (obs.rotulo && alvo && nomesEquivalentes(obs.rotulo, nome)) return obs;
      livresDoTipo.push(obs);
    }
    if (livresDoTipo.length === 1 && !livresDoTipo[0].rotulo) return livresDoTipo[0];
    return null;
  }

  /**
   * Um File verdadeiro assume o registro que nasceu da prévia da miniatura.
   * O nome, o tipo e os bytes originais passam a valer no mesmo `id`: nada de
   * segundo anexo, nada de "imagem-anexada.png" no lugar do arquivo real.
   * A operação de extração iniciada com os bytes da miniatura é invalidada.
   */
  function absorverPrevia(registro, arquivo, via, tipo, impressaoArquivo, origem) {
    var antes = estadoDoRegistro(registro);
    registro.nome = arquivo.name || registro.nome;
    registro.nomeGenerico = !arquivo.name;
    registro.arquivoOriginal = arquivo;
    registro.estadoUpload = "";
    registro.impressaoArquivo = impressaoArquivo;
    registro.via = via || registro.via;
    registro.origemPreview = false;
    registro.mime = String(arquivo.type || registro.mime || "");
    registro.tamanho = Number(arquivo.size) || registro.tamanho;
    registro.rotuloVisual = registro.rotuloVisual || (origem && origem.rotulo) || "";
    registro.provisorio = false;
    registro.presenca = "confirmada";
    registro.operacao = ++composicao.operacoes;
    registro.base64 = "";
    registro.bytesLidos = false;
    registro.fonte = arquivo;
    registro.status = "lendo";
    registro.erro = null;
    registro.deteccoes = [];
    registro.regrasDesatualizadas = false;
    eventoDeAnexo(registro, "FILE_CAPTURED", {
      de: antes,
      para: estadoDoRegistro(registro),
      motivo: "File original assumiu a prévia da miniatura",
      tipo: tipo,
    });
    eventoDeAnexo(registro, "NOME_ORIGINAL", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      motivo: "nome original assumiu a prévia da miniatura",
      disponivel: Boolean(arquivo.name),
      origemNome: arquivo.name ? "arquivo_original" : "indisponivel",
    });
    analisar();
    lerBytes(registro);
    sincronizarComposicao("captura");
    agendarSincronizacaoDeAnexos();
  }

  /**
   * Cria o registro lógico de um anexo e começa a leitura dos bytes. A
   * identidade é o `id` do registro — nunca o nome exibido, a posição ou a
   * quantidade de elementos que representam o mesmo arquivo.
   */
  function tratarArquivo(arquivo, via, opcoes) {
    var tipo = classificarArquivo(arquivo);
    if (!tipo) return false;
    if (estado.anexos.length >= MAXIMO_ANEXOS) {
      registrarDiagnostico("limite", { limite: MAXIMO_ANEXOS });
      return false;
    }
    var origem = opcoes || {};
    var impressaoArquivo = impressaoDoArquivo(arquivo);
    var veioDePrevia = Boolean(origem.origemPreview) || via === "preview";
    // Regra A — o File original tem prioridade absoluta sobre a prévia da
    // miniatura. Se a miniatura já tinha criado um registro genérico
    // ("imagem-anexada.png"), o File verdadeiro assume esse registro em vez de
    // gerar um segundo anexo.
    if (!veioDePrevia) {
      var previasDoTipo = estado.anexos.filter(function (registro) {
        return registro.ativo && registro.origemPreview && registro.tipo === tipo;
      });
      var previaCompativel = function (daPrevia) {
        if (daPrevia.nomeGenerico || !daPrevia.rotuloVisual || !arquivo.name) return true;
        return nomesEquivalentes(arquivo.name, daPrevia.rotuloVisual);
      };
      var escolhida = null;
      if (previasDoTipo.length === 1 && previaCompativel(previasDoTipo[0])) {
        escolhida = previasDoTipo[0];
      } else {
        for (var prev = 0; prev < previasDoTipo.length; prev++) {
          var daPrevia = previasDoTipo[prev];
          // Com mais de uma prévia do mesmo tipo, só absorve com sinal forte:
          // mesmo nome exibido no cartão ou mesmo tamanho de bytes.
          if (
            (arquivo.name &&
              daPrevia.rotuloVisual &&
              mesmoNome(normalizarRotulo(arquivo.name), normalizarRotulo(daPrevia.rotuloVisual))) ||
            (Number(arquivo.size) > 0 && daPrevia.tamanho === Number(arquivo.size))
          ) {
            escolhida = daPrevia;
            break;
          }
        }
      }
      if (escolhida) {
        var arquivosLidosAntes = garantirArquivosLidos();
        if (arquivosLidosAntes) arquivosLidosAntes.add(arquivo);
        absorverPrevia(escolhida, arquivo, via, tipo, impressaoArquivo, origem);
        return true;
      }
    }
    // Reler o input NÃO é uma nova anexação: a ferramenta reconstrói o `File`
    // a cada repintura do cartão e a mesma seleção voltava como um segundo
    // registro (o identificador duplicado do ChatGPT). A checagem vem ANTES de
    // marcar o File como lido — senão a releitura roubava o segundo arquivo de
    // uma seleção simultânea de nomes iguais.
    if (origem.releituraDoInput && impressaoArquivo) {
      // Já foi removido pelo usuário com o arquivo ainda no input: a releitura
      // não anexa de novo. Uma nova ESCOLHA (change) continua valendo.
      if (composicao.arquivosRemovidos[impressaoArquivo]) {
        analisar();
        return false;
      }
      for (var igual = 0; igual < estado.anexos.length; igual++) {
        var repetidoAtivo = estado.anexos[igual];
        if (!repetidoAtivo.ativo || repetidoAtivo.provisorio) continue;
        if (repetidoAtivo.impressaoArquivo !== impressaoArquivo) continue;
        repetidoAtivo.via = repetidoAtivo.via || via;
        if (repetidoAtivo.bytesLidos) processarRegistro(repetidoAtivo);
        analisar();
        agendarSincronizacaoDeAnexos();
        return false;
      }
    }

    var arquivosLidos = garantirArquivosLidos();
    if (arquivosLidos) {
      if (arquivosLidos.has(arquivo)) return false;
      arquivosLidos.add(arquivo);
    }

    var provisorio = Boolean(origem.provisorio);
    var motivoDaCaptura =
      MOTIVOS_DE_CAPTURA[via] || String(via || "origem não informada");

    // A mesma anexação chega duas vezes: pelo evento de colagem/arraste e pelo
    // `change` do input da ferramenta. Reaproveita o registro provisório em
    // vez de analisar o mesmo arquivo duas vezes — e de depois remover um dos
    // dois, o que fazia o alerta oscilar.
    if (!provisorio) {
      for (var repetido = 0; repetido < estado.anexos.length; repetido++) {
        var anterior = estado.anexos[repetido];
        if (!anterior.ativo || !anterior.provisorio) continue;
        if (anterior.tipo !== tipo) continue;
        if (anterior.tamanho !== (Number(arquivo.size) || 0)) continue;
        if (arquivo.name && !nomesEquivalentes(anterior.nome, arquivo.name)) continue;
        var antesDaUniao = estadoDoRegistro(anterior);
        anterior.provisorio = false;
        anterior.presenca = "confirmada";
        anterior.via = anterior.via || via;
        // Os bytes do evento autorizado já bastam para analisar: não espera o
        // desenho do chip, que pode não ser reconhecível nesta ferramenta.
        if (anterior.bytesLidos) processarRegistro(anterior);
        eventoDeAnexo(anterior, "ATTACH_DETECTED", {
          de: antesDaUniao,
          para: estadoDoRegistro(anterior),
          motivo: "mesmo arquivo do evento nativo",
          via: anterior.via,
        });
        analisar();
        agendarSincronizacaoDeAnexos();
        return true;
      }
    }

    // Associa o File ao cartão que já representa este arquivo (mesmo nome
    // normalizado, sem o prefixo "Enviando"). O cartão vira a âncora estável
    // do registro; o nome deixa de ser a única identidade.
    var obsAncora = origem.ancora ? null : observacaoLivreParaArquivo(tipo, arquivo.name || "");
    var nomeDoArquivo = arquivo.name || "";
    var nomeDoRotulo = origem.rotulo ? limparPrefixoDeEnvio(origem.rotulo) : "";
    var nomeInicial = nomeDoArquivo || nomeDoRotulo;
    var registro = {
      id: criarId(),
      // Sem nome original não se inventa nome de arquivo: o registro fica
      // marcado como genérico e o aviso mostra "anexo sem nome".
      nome: nomeInicial,
      nomeGenerico: !nomeInicial,
      arquivoOriginal: arquivo,
      estadoUpload: "",
      impressaoArquivo: impressaoArquivo,
      tipo: tipo,
      via: via || "colar",
      mime: String(arquivo.type || ""),
      status: provisorio ? "aguardando" : "lendo",
      deteccoes: [],
      erro: null,
      caracteres: 0,
      criadoEm: Date.now(),
      // Representação viva do anexo no compositor (evidência de presença).
      ancora: origem.ancora || (obsAncora && obsAncora.elemento) || null,
      ancoraImagem: (obsAncora && obsAncora.origem) || "",
      chaveVisual: (obsAncora && obsAncora.chave) || "",
      assinaturaVisual: (obsAncora && obsAncora.assinatura) || "",
      cartaoVisual: (obsAncora && obsAncora.cartao) || null,
      rotuloVisual: origem.rotulo || (obsAncora && obsAncora.rotulo) || "",
      provisorio: provisorio,
      // Registro nascido da captura da miniatura (sem File do evento nativo).
      origemPreview: veioDePrevia,
      presenca: provisorio ? "pendente" : "confirmada",
      tamanho: Number(arquivo.size) || 0,
      representacaoNaFaixa: false,
      // Quando o gerenciador viu este anexo desenhado no compositor. Só um
      // anexo que já foi desenhado pode ser removido por ausência visual.
      vistoEm: 0,
      faltas: 0,
      primeiraFaltaEm: 0,
      ultimaFaltaEm: 0,
      fonte: arquivo,
      base64: "",
      bytesLidos: false,
      operacao: 0,
      ativo: true,
      geracao: composicao.geracao,
      regrasDesatualizadas: false,
    };
    estado.anexos.push(registro);
    composicao.versao++;
    estado.anexoNaoVerificado = false;
    estado.bannerOculto = false;
    eventoDeAnexo(registro, "ATTACH_DETECTED", {
      de: "ausente",
      para: estadoDoRegistro(registro),
      motivo: motivoDaCaptura,
      cartao: origem.ancora ? identidadeDoElemento(origem.ancora) : "",
    });
    eventoDeAnexo(registro, "REGISTRO_CRIADO", {
      de: "ausente",
      para: estadoDoRegistro(registro),
      motivo: motivoDaCaptura,
      bytesEsperados: Number(arquivo.size) || 0,
      nomeDisponivel: Boolean(nomeInicial),
      nomeOrigem: nomeDoArquivo
        ? "arquivo_original"
        : nomeDoRotulo
          ? "rotulo_visual"
          : "indisponivel",
    });
    eventoDeAnexo(registro, "NOME_ORIGINAL", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      motivo: nomeDoArquivo
        ? "nome do File original capturado"
        : nomeDoRotulo
          ? "nome do cartão capturado"
          : "nome indisponível",
      disponivel: Boolean(nomeInicial),
      origemNome: nomeDoArquivo
        ? "arquivo_original"
        : nomeDoRotulo
          ? "rotulo_visual"
          : "indisponivel",
    });
    eventoDeAnexo(registro, "FILE_CAPTURED", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      motivo: "File do evento nativo",
    });
    // O aviso precisa declarar "analisando" enquanto a extração não termina.
    analisar();
    // Os bytes são lidos ANTES de qualquer leitura do DOM. Uma exceção ao
    // inspecionar a página não pode impedir a leitura do arquivo e deixá-lo
    // preso em "lendo…" — era o sintoma observado.
    lerBytes(registro);
    // Leitura imediata do compositor: o registro nasce já ligado ao chip que a
    // ferramenta desenhou. Sem isso, uma remoção logo após a anexação podia
    // acontecer antes de o Sentinela ver o anexo como representado.
    sincronizarComposicao("captura");
    agendarSincronizacaoDeAnexos();
    return true;
  }

  function lerBytes(registro) {
    if (!registroAtivo(registro)) return;
    if (registro.estadoUpload === "falha") return;
    var arquivo = registro.fonte;
    registro.origemBytes = arquivo
      ? registro.via === "preview"
        ? "prévia visual"
        : registro.arquivoOriginal && arquivo === registro.arquivoOriginal
          ? "arquivo original"
          : "evento nativo"
      : "indisponivel";
    eventoDeAnexo(registro, "BYTES_SOURCE_SELECTED", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      etapa: "selecao_fonte",
      motivo: arquivo ? "fonte de bytes identificada" : "sem fonte de bytes",
      fonteBytes: registro.origemBytes,
      bytesEsperados: arquivo ? Number(arquivo.size) || 0 : 0,
    });
    if (!arquivo) {
      // Sem fonte não há o que ler: falha explícita, nunca "lendo…" eterno.
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_inicio",
        motivo: "arquivo sem fonte de bytes",
        erroTecnico: "bytes_indisponiveis",
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "arquivo sem fonte de bytes", {
        etapa: "leitura_bytes_inicio",
        erroTecnico: "bytes_indisponiveis",
      });
      registro.erro = "bytes indisponíveis";
      analisar();
      return;
    }
    if (arquivo.size > LIMITE_ARQUIVO) {
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_inicio",
        motivo: "arquivo acima do limite",
        erroTecnico: "arquivo_grande",
        bytesEsperados: Number(arquivo.size) || 0,
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "arquivo grande", {
        etapa: "leitura_bytes_inicio",
        erroTecnico: "arquivo_grande",
      });
      registro.erro = "arquivo grande";
      registro.fonte = null;
      analisar();
      return;
    }
    registro.leituraInicioEm = Date.now();
    registro.leituraFimEm = 0;
    var leitor = new FileReader();
    leitor.onerror = function () {
      if (!registroAtivo(registro)) return;
      registro.leituraFimEm = Date.now();
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_fim",
        motivo: "falha ao ler os bytes",
        erroTecnico: "falha_leitura_bytes",
        ms: registro.leituraFimEm - registro.leituraInicioEm,
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "falha ao ler os bytes", {
        etapa: "leitura_bytes_fim",
        erroTecnico: "falha_leitura_bytes",
        ms: registro.leituraFimEm - registro.leituraInicioEm,
      });
      registro.erro = "falha ao ler";
      registro.fonte = null;
      analisar();
    };
    leitor.onabort = function () {
      if (!registroAtivo(registro)) return;
      registro.leituraFimEm = Date.now();
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_fim",
        motivo: "leitura cancelada",
        erroTecnico: "leitura_cancelada",
        ms: registro.leituraFimEm - registro.leituraInicioEm,
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "leitura cancelada", {
        etapa: "leitura_bytes_fim",
        erroTecnico: "leitura_cancelada",
        ms: registro.leituraFimEm - registro.leituraInicioEm,
      });
      registro.erro = "leitura cancelada";
      registro.fonte = null;
      analisar();
    };
    leitor.onload = function () {
      if (!registroAtivo(registro) || registro.estadoUpload === "falha") return;
      var resultado = String(leitor.result || "");
      registro.base64 = resultado.indexOf(",") >= 0 ? resultado.split(",")[1] : resultado;
      registro.bytesLidos = true;
      registro.leituraFimEm = Date.now();
      eventoDeAnexo(registro, "BYTES_READY", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_fim",
        motivo: "FileReader concluiu",
        bytes: registro.base64 ? registro.base64.length : 0,
        ms: registro.leituraFimEm - registro.leituraInicioEm,
      });
      // Os bytes já estão na memória da aba: o File não é mais necessário.
      registro.fonte = null;
      if (registro.status === "aguardando" && registro.provisorio) {
        // Colagem/arraste: espera a ferramenta desenhar o anexo. Um arquivo
        // vindo do evento autorizado (input, restauração) não espera o chip.
        analisar();
        return;
      }
      iniciarExtracao(registro, registro.base64);
    };
    eventoDeAnexo(registro, "BYTES_READING", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      etapa: "leitura_bytes_inicio",
      motivo: "FileReader iniciado",
      bytesEsperados: Number(arquivo.size) || 0,
    });
    try {
      leitor.readAsDataURL(arquivo);
    } catch (erro) {
      var motivoLeitura = String((erro && erro.name) || "falha ao ler");
      registro.leituraFimEm = Date.now();
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_inicio",
        motivo: motivoLeitura,
        erroTecnico: sanitizarErroTecnico(motivoLeitura),
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", motivoLeitura, {
        etapa: "leitura_bytes_inicio",
        erroTecnico: sanitizarErroTecnico(motivoLeitura),
      });
      registro.erro = "bytes indisponíveis";
      registro.fonte = null;
      analisar();
    }
  }

  /**
   * Um anexo só é processado quando está na composição: para colagem/arraste,
   * isso significa ter sido desenhado pela ferramenta.
   */
  function processarRegistro(registro) {
    if (!registroAtivo(registro)) return;
    if (registro.status !== "aguardando" && registro.status !== "lendo") return;
    if (!registro.bytesLidos) return;
    if (!registro.base64) {
      eventoDeAnexo(registro, "BYTES_FAILED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        etapa: "leitura_bytes_fim",
        motivo: "arquivo vazio",
        erroTecnico: "arquivo_vazio",
      });
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "arquivo vazio", {
        etapa: "leitura_bytes_fim",
        erroTecnico: "arquivo_vazio",
      });
      registro.erro = "arquivo vazio";
      analisar();
      return;
    }
    iniciarExtracao(registro, registro.base64);
  }

  /**
   * Operação de extração. O resultado carrega a identidade do registro e o
   * número da operação: um callback atrasado de um arquivo removido (ou de uma
   * leitura substituída) é descartado, nunca aplicado ao aviso atual.
   */
  function iniciarExtracao(registro, base64) {
    if (!registroAtivo(registro)) return;
    if (registro.estadoUpload === "falha") return;
    var operacao = ++composicao.operacoes;
    var geracao = registro.geracao;
    registro.operacao = operacao;
    // Relógio independente do `setTimeout` acima: se a resposta nunca chegar
    // (worker ocupado, aba suspensa, operação substituída), a varredura marca o
    // anexo como não verificado em vez de deixá-lo "analisando" para sempre.
    registro.iniciadoEm = Date.now();
    registro.ocrInicioEm = registro.iniciadoEm;
    registro.ocrFimEm = 0;
    registro.prazoMs = registro.tipo === "pdf" ? 40000 : 25000;
    registro.base64 = null;
    registro.bytesLidos = false;
    registro.fonte = null;
    eventoDeAnexo(registro, "OCR_REQUESTED", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      etapa: "ocr_solicitacao",
      motivo: "solicitação ao processamento offscreen",
      estrategia: "offscreen",
    });
    mudarEstado(registro, "analisando", "ANALYSIS_STARTED", "extração local", {
      ms: 0,
      etapa: "ocr_inicio",
    });
    eventoDeAnexo(registro, "OCR_STARTED", {
      de: estadoDoRegistro(registro),
      para: estadoDoRegistro(registro),
      etapa: "ocr_inicio",
      motivo: registro.tipo === "pdf" ? "extração local de PDF" : "OCR local da imagem",
    });
    registro.erro = null;
    analisar();

    var inicio = Date.now();
    var concluido = false;
    // PDF de várias páginas demora mais que uma imagem; o prazo é um limite
    // real, nunca sucesso presumido.
    var prazo = setTimeout(
      function () {
        if (concluido) return;
        concluido = true;
        if (!resultadoValido(registro, operacao, geracao)) {
          eventoDeAnexo(registro, "RESULT_DISCARDED", {
            de: "analisando",
            para: estadoDoRegistro(registro),
            etapa: "ocr_fim",
            motivo: !registroAtivo(registro)
              ? "registro removido da composição"
              : "operação substituída",
            ms: Date.now() - inicio,
          });
          return;
        }
        registro.ocrFimEm = Date.now();
        mudarEstado(registro, "erro", "ANALYSIS_FAILED", "tempo esgotado", {
          ms: Date.now() - inicio,
          etapa: "ocr_fim",
          erroTecnico: "tempo_esgotado",
        });
        registro.erro = "tempo esgotado";
        analisar();
      },
      registro.tipo === "pdf" ? 40000 : 25000,
    );

    try {
      chrome.runtime.sendMessage(
        {
          tipo: "EXTRAIR_ANEXO",
          anexo: {
            nome: registro.nome,
            tipo: registro.tipo,
            mime: registro.mime || "",
            dados: base64,
          },
        },
        function (resposta) {
          if (concluido) return;
          concluido = true;
          clearTimeout(prazo);
          if (!resultadoValido(registro, operacao, geracao)) {
            eventoDeAnexo(registro, "RESULT_DISCARDED", {
              de: "analisando",
              para: estadoDoRegistro(registro),
              etapa: "ocr_fim",
              motivo: !registroAtivo(registro)
                ? "registro removido da composição"
                : "operação substituída",
              ms: Date.now() - inicio,
            });
            eventoDeAnexo(registro, "OCR_FINISHED", {
              de: estadoDoRegistro(registro),
              para: estadoDoRegistro(registro),
              etapa: "ocr_fim",
              motivo: "resultado descartado",
              ok: false,
              ms: Date.now() - inicio,
            });
            return;
          }
          var duracao = Date.now() - inicio;
          registro.ocrFimEm = Date.now();
          if (chrome.runtime.lastError) {
            eventoDeAnexo(registro, "OCR_FINISHED", {
              de: estadoDoRegistro(registro),
              para: estadoDoRegistro(registro),
              etapa: "ocr_fim",
              motivo: "extensão indisponível",
              ok: false,
              erroTecnico: "extensao_indisponivel",
              ms: duracao,
            });
            mudarEstado(registro, "erro", "ANALYSIS_FAILED", "extensão indisponível", {
              ms: duracao,
              etapa: "ocr_fim",
              erroTecnico: "extensao_indisponivel",
            });
            registro.erro = "extensão indisponível";
            analisar();
            return;
          }
          if (!resposta || resposta.ok === false) {
            var motivoFalha = (resposta && resposta.erro) || "falha ao ler";
            var erroTecnico = sanitizarErroTecnico(
              (resposta && resposta.codigo) || motivoFalha,
            );
            eventoDeAnexo(registro, "OCR_FINISHED", {
              de: estadoDoRegistro(registro),
              para: estadoDoRegistro(registro),
              etapa: "ocr_fim",
              motivo: motivoFalha,
              ok: false,
              erroTecnico: erroTecnico,
              ms: duracao,
            });
            mudarEstado(registro, "erro", "ANALYSIS_FAILED", motivoFalha, {
              ms: duracao,
              etapa: "ocr_fim",
              erroTecnico: erroTecnico,
            });
            registro.erro = motivoFalha;
            analisar();
            return;
          }

          var texto = String(resposta.texto || "");
          eventoDeAnexo(registro, "OCR_FINISHED", {
            de: estadoDoRegistro(registro),
            para: estadoDoRegistro(registro),
            etapa: "ocr_fim",
            motivo: "extração local concluída",
            ok: true,
            caracteres: texto.length,
            ms: duracao,
          });
          if (!texto.trim()) {
            // Sem texto legível não é o mesmo que "sem dados sensíveis".
            mudarEstado(registro, "vazio", "ANALYSIS_COMPLETED", "sem texto legível", {
              ms: duracao,
              etapa: "resultado_ocr",
            });
            analisar();
            return;
          }

          var engine = motor();
          registro.deteccoes = engine
            ? engine.analisarTexto(texto, estado.config.regras || []).deteccoes
            : [];
          registro.caracteres = texto.length;
          registro.regrasDesatualizadas = false;
          mudarEstado(registro, "pronto", "ANALYSIS_COMPLETED", "leitura concluída", {
            ms: duracao,
            etapa: "resultado_ocr",
            deteccoes: registro.deteccoes.length,
          });
          eventoDeAnexo(registro, "RESULT_APPLIED", {
            de: "analisando",
            para: "analisado",
            etapa: "resultado_ocr",
            motivo: "resultado associado à composição atual",
            ms: duracao,
            deteccoes: registro.deteccoes.length,
          });
          // O texto extraído é descartado aqui: só os metadados permanecem.
          analisar();
        },
      );
    } catch (erro) {
      if (!registroAtivo(registro)) return;
      registro.status = "erro";
      registro.erro = "extensão recarregada";
      registro.ocrFimEm = Date.now();
      eventoDeAnexo(registro, "OCR_FINISHED", {
        de: "analisando",
        para: estadoDoRegistro(registro),
        etapa: "ocr_inicio",
        motivo: "extensão recarregada",
        ok: false,
        erroTecnico: "extensao_recarregada",
      });
      registrarDiagnostico("falha", { tipo: registro.tipo, motivo: "envio" });
      analisar();
    }
  }

  /**
   * Um resultado só é aplicável ao registro que o pediu, enquanto ele ainda
   * estiver na composição. Uma nova geração (nova conversa) já desativou os
   * registros em `limparComposicao`; exigir `geracao === composicao.geracao`
   * descartava resultados válidos de anexos que não mudaram.
   */
  function resultadoValido(registro, operacao) {
    return registroAtivo(registro) && registro.operacao === operacao;
  }

  /**
   * Liga um registro à representação atual do mesmo arquivo. Primeiro âncora e
   * origem (mesma miniatura), depois chave visual (mesmo nome) e posição
   * (re-render que troca os nós). Nunca dois registros usam a mesma
   * representação.
   */
  function casar(registro, observacoes, usadas, etapa) {
    var i;
    function livre(indice) {
      return !usadas[indice];
    }
    if (etapa === 1) {
      if (registro.ancora) {
        for (i = 0; i < observacoes.length; i++) {
          if (!livre(i)) continue;
          if (observacoes[i].elemento === registro.ancora || observacoes[i].grupo === registro.ancora) {
            return i;
          }
        }
      }
      if (registro.ancoraImagem) {
        for (i = 0; i < observacoes.length; i++) {
          if (!livre(i)) continue;
          if (!observacoes[i].origem || observacoes[i].origem !== registro.ancoraImagem) continue;
          // A mesma origem visual só identifica o MESMO tipo de anexo. Uma
          // miniatura repetida (ou um preview genérico) no cartão de outro
          // arquivo não pode reivindicar o registro: era a prévia da imagem
          // que ressuscitava o anexo removido no cartão de um PDF.
          if (observacoes[i].tipo !== registro.tipo && observacoes[i].tipo !== "arquivo") {
            continue;
          }
          return i;
        }
      }
      // Mesmo cartão, outra representação (prévia de PDF, miniatura trocada):
      // o tipo diferente não pode impedir a associação.
      if (registro.cartaoVisual) {
        for (i = 0; i < observacoes.length; i++) {
          if (!livre(i)) continue;
          if (
            observacoes[i].cartao === registro.cartaoVisual ||
            observacoes[i].grupo === registro.cartaoVisual ||
            observacoes[i].elemento === registro.cartaoVisual ||
            contemElemento(registro.cartaoVisual, observacoes[i].elemento)
          ) {
            return i;
          }
        }
      }
      return -1;
    }

    var compativel = function (observacao) {
      return observacao.tipo === registro.tipo || observacao.tipo === "arquivo";
    };

    if (registro.chaveVisual) {
      for (i = 0; i < observacoes.length; i++) {
        if (!livre(i) || !compativel(observacoes[i])) continue;
        if (observacoes[i].chave === registro.chaveVisual && observacoes[i].tipo === registro.tipo) {
          return i;
        }
      }
    }
    var nomes = [registro.nome, registro.rotuloVisual]
      .map(rotuloDeComparacao)
      .filter(function (nome) {
        return Boolean(nome);
      });
    if (nomes.length) {
      for (i = 0; i < observacoes.length; i++) {
        if (!livre(i) || !observacoes[i].rotulo || !compativel(observacoes[i])) continue;
        var rotulo = rotuloDeComparacao(observacoes[i].rotulo);
        for (var n = 0; n < nomes.length; n++) {
          if (mesmoNome(rotulo, nomes[n])) return i;
        }
      }
    }
    if (registro.assinaturaVisual) {
      for (i = 0; i < observacoes.length; i++) {
        if (!livre(i) || !compativel(observacoes[i])) continue;
        if (observacoes[i].assinatura === registro.assinaturaVisual) return i;
      }
    }
    // Registro nascido da miniatura sem nome ("imagem-anexada.png"): quando a
    // ferramenta troca a prévia pela imagem definitiva (outro nó, outra URL),
    // o mesmo registro assume a representação nova em vez de ser descartado.
    if (registro.origemPreview && registro.nomeGenerico) {
      for (i = 0; i < observacoes.length; i++) {
        if (!livre(i)) continue;
        if (observacoes[i].tipo === registro.tipo) return i;
      }
    }
    if (!registro.ancora) {
      for (i = 0; i < observacoes.length; i++) {
        if (livre(i) && observacoes[i].tipo === registro.tipo) return i;
      }
      for (i = 0; i < observacoes.length; i++) {
        if (livre(i) && observacoes[i].tipo === "arquivo") return i;
      }
    }
    // Passada 3: o cartão antigo saiu do DOM (troca de miniatura/rótulo) e a
    // representação nova ainda não tem nome. O MESMO registro assume a nova
    // representação do mesmo tipo em vez de virar pendência/segundo anexo.
    if (etapa === 3 && (!registro.ancora || !registro.ancora.isConnected)) {
      for (i = 0; i < observacoes.length; i++) {
        if (!livre(i)) continue;
        if (observacoes[i].tipo === registro.tipo || observacoes[i].tipo === "arquivo") {
          return i;
        }
      }
    }
    return -1;
  }

  /**
   * A plataforma informou "Falha no upload" no cartão deste anexo. O resultado
   * ativo deixa de valer (não é um arquivo pronto para envio); a tentativa
   * continua visível como falha até a plataforma removê-la ou refazê-la.
   */
  function marcarFalhaDeUpload(registro) {
    if (!registroAtivo(registro)) return;
    registro.estadoUpload = "falha";
    registro.operacao = ++composicao.operacoes;
    registro.base64 = null;
    registro.bytesLidos = false;
    registro.fonte = null;
    var tinhaDeteccao = Boolean(registro.deteccoes && registro.deteccoes.length);
    registro.deteccoes = [];
    registro.caracteres = 0;
    if (registro.status !== "erro" || registro.erro !== "falha no upload") {
      mudarEstado(registro, "erro", "UPLOAD_FAILED", "plataforma informou falha no upload", {
        deteccoes: 0,
      });
      registro.erro = "falha no upload";
      composicao.mudouEstadoAnexo = true;
    }
    if (tinhaDeteccao) analisar();
  }

  /** O cartão saiu da falha (nova tentativa): relê o arquivo original. */
  function retomarAposFalhaDeUpload(registro) {
    if (!registroAtivo(registro) || registro.erro !== "falha no upload") return;
    registro.erro = null;
    registro.estadoUpload = "";
    registro.deteccoes = [];
    registro.base64 = "";
    registro.bytesLidos = false;
    registro.operacao = ++composicao.operacoes;
    composicao.mudouEstadoAnexo = true;
    if (registro.arquivoOriginal) {
      registro.status = "lendo";
      registro.fonte = registro.arquivoOriginal;
      lerBytes(registro);
      return;
    }
    registro.status = "erro";
    registro.erro = "bytes indisponíveis";
  }

  function aplicarPresenca(registro, observacao) {
    var primeiraConfirmacao = !registro.vistoEm;
    var ancoraAnterior = registro.ancora;
    registro.ancora = observacao.elemento;
    registro.ancoraImagem = observacao.origem || "";
    registro.representacaoNaFaixa = Boolean(observacao.adaptador);
    registro.chaveVisual = observacao.chave;
    registro.assinaturaVisual = observacao.assinatura;
    if (observacao.rotulo && !registro.nomeGenerico) {
      // O cartão pode exibir nome truncado; o nome do File original continua
      // sendo a identidade do registro. Só o rótulo visual é atualizado.
      registro.rotuloVisual = observacao.rotulo;
    } else if (observacao.rotulo) {
      registro.rotuloVisual = observacao.rotulo;
    }
    // O nome real do cartão substitui o genérico do registro nascido da prévia
    // (Gemini desenha a miniatura antes de o nome ficar legível).
    if (registro.nomeGenerico && observacao.rotulo) {
      registro.nome = limparPrefixoDeEnvio(observacao.rotulo) || observacao.rotulo;
      registro.rotuloVisual = registro.nome;
      registro.nomeGenerico = false;
    }
    registro.faltas = 0;
    registro.primeiraFaltaEm = 0;
    registro.ultimaFaltaEm = 0;
    registro.vistoEm = Date.now();
    registro.cartaoVisual = observacao.cartao || observacao.grupo || observacao.elemento;
    registro.provisorio = false;
    registro.presenca = "confirmada";
    if (primeiraConfirmacao || ancoraAnterior !== registro.ancora) {
      eventoDeAnexo(registro, "COMPOSER_CONFIRMED", {
        de: estadoDoRegistro(registro),
        para: estadoDoRegistro(registro),
        motivo: "anexo confirmado no compositor",
        cartao: identidadeDoElemento(registro.cartaoVisual),
        nomePreservado: Boolean(registro.nome && !registro.nomeGenerico),
        estadoUpload: observacao.estadoUpload || "",
      });
    }
    if (observacao.estadoUpload === "falha") {
      marcarFalhaDeUpload(registro);
      return;
    }
    if (registro.erro === "falha no upload") {
      retomarAposFalhaDeUpload(registro);
      return;
    }
    registro.estadoUpload = observacao.estadoUpload || "";
    // Desenhado no compositor: a análise local pode começar.
    processarRegistro(registro);
  }

  /**
   * Remove o registro da composição. Marca a operação como inválida: um
   * callback atrasado da extração não encontra mais o registro ativo.
   */
  function soltarRegistro(registro, motivo) {
    if (!registro) return false;
    var anterior = estadoDoRegistro(registro);
    // O arquivo removido não pode voltar pela releitura do input (a ferramenta
    // costuma manter o `File` no input depois de remover o cartão) nem pela
    // captura do mesmo cartão ainda montado.
    if (registro.impressaoArquivo) {
      composicao.arquivosRemovidos[registro.impressaoArquivo] = Date.now();
      var marcas = Object.keys(composicao.arquivosRemovidos);
      if (marcas.length > 24) delete composicao.arquivosRemovidos[marcas[0]];
    }
    if (registro.cartaoVisual || registro.ancora) marcarCartaoRemovido(registro);
    registro.ativo = false;
    registro.fonte = null;
    registro.base64 = null;
    estado.anexos = estado.anexos.filter(function (atual) {
      return atual !== registro;
    });
    composicao.versao++;
    eventoDeAnexo(registro, "ATTACHMENT_REMOVED", {
      de: anterior,
      para: "removido",
      motivo: motivo || "composição",
    });
    return true;
  }

  /** A composição inteira deixou de valer (nova conversa, monitoramento off). */
  function limparComposicao(motivo) {
    composicao.geracao++;
    estado.anexos.forEach(function (registro) {
      registro.ativo = false;
      registro.fonte = null;
      registro.base64 = null;
    });
    estado.anexos = [];
    estado.pendentesVisuais = [];
    estado.anexosPendentesDesde = 0;
    estado.anexoNaoVerificado = false;
    composicao.observacoes = [];
    composicao.representacoesVistas = {};
    registrarDiagnostico("composicao-limpa", { motivo: motivo || "nova conversa" });
  }

  function marcarCartaoRemovido(registro) {
    if (!composicao.cartoesRemovidos) {
      try {
        composicao.cartoesRemovidos = new WeakSet();
      } catch (erro) {
        composicao.cartoesRemovidos = null;
      }
    }
    if (!composicao.cartoesRemovidos) return;
    [registro.cartaoVisual, registro.ancora].forEach(function (elemento) {
      if (!elemento || elemento.nodeType !== 1) return;
      try {
        composicao.cartoesRemovidos.add(elemento);
      } catch (erro) {
        /* elemento fora do WeakSet */
      }
    });
  }

  /** Remove somente o que já foi enviado; anexos novos são preservados. */
  function limparAnexosAte(marcador) {
    estado.anexos.slice().forEach(function (registro) {
      if (registro.criadoEm <= marcador) soltarRegistro(registro, "enviado");
    });
    estado.pendentesVisuais = [];
    estado.anexosPendentesDesde = 0;
    estado.anexoNaoVerificado = false;
  }

  /**
   * Navegação SPA: o desenho da conversa anterior pode sobreviver alguns
   * instantes no DOM. Ele não pode voltar como anexo da conversa nova.
   */
  function reiniciarPorNavegacao() {
    var detalhe = regiaoDoCompositorDetalhada();
    if (detalhe.regiao) {
      composicao.herdados = lerComposicao(detalhe.regiao).map(function (observacao) {
        return observacao.grupo || observacao.elemento;
      });
    }
    limparComposicao("navegação");
  }

  /**
   * Clique no controle nativo de remover um anexo.
   *
   * O cartão do controle é comparado com a âncora/cartão do registro. O
   * registro é apenas MARCADO; ele só sai na próxima leitura que não o
   * reencontrar. Se a ferramenta cancelar a ação, nada é perdido. É a prova
   * que faltava no Copilot, cuja faixa continua montada depois da remoção.
   */
  function tratarCliqueDeRemocao(evento) {
    if (estado.encerrado || !evento) return;
    if (typeof evento.button === "number" && evento.button > 0) return;
    var alvo = evento.target;
    if (!alvo || alvo.nodeType !== 1) return;
    var controle = null;
    try {
      controle = alvo.closest ? alvo.closest(SELETOR_REMOVER) : null;
    } catch (erro) {
      controle = null;
    }
    if (!controle) return;
    try {
      if (controle.closest("#sentinela-governanca-host")) return;
    } catch (erro) {
      /* host fora da árvore do alvo */
    }
    // O registro mais próximo do controle é o dono do cartão clicado. A ação
    // do usuário é evidência suficiente: o resultado sai na hora, mesmo que a
    // ferramenta deixe o cartão montado (o Copilot mantém a faixa no DOM).
    // Se a ação for cancelada e o arquivo continuar anexado, a próxima leitura
    // volta a registrar/capturar o anexo.
    var alvoDoClique = null;
    var distancia = Infinity;
    estado.anexos.forEach(function (registro) {
      if (!registro || !registro.ativo) return;
      var ancora = registro.ancora;
      var referencia = registro.cartaoVisual || ancora;
      if (!referencia) return;
      var cartaoDoRegistro = cartaoDeUmArquivo(referencia) || referencia;
      var pertence =
        contemElemento(controle, referencia) ||
        contemElemento(referencia, controle) ||
        contemElemento(cartaoDoRegistro, controle) ||
        Boolean(ancora && cartaoDoRegistro && contemElemento(cartaoDoRegistro, ancora));
      if (!pertence) return;
      var passos = 0;
      var no = controle;
      while (no && no !== cartaoDoRegistro && passos < 60) {
        no = paiNoDom(no);
        passos++;
      }
      if (no !== cartaoDoRegistro) return;
      if (passos >= distancia) return;
      distancia = passos;
      alvoDoClique = registro;
    });
    if (!alvoDoClique) return;
    soltarRegistro(alvoDoClique, "controle de remover acionado");
    analisar();
    agendarSincronizacaoDeAnexos(true);
  }

  /**
   * A representação já pertence a um registro ativo? A própria âncora ou o
   * mesmo cartão de UM arquivo. Um arquivo diferente continua pendente.
   */
  function observacaoJaRepresentada(observacao) {
    if (!observacao) return false;
    if (composicao.cartoesRemovidos) {
      var removido = [observacao.cartao, observacao.elemento].some(function (elemento) {
        try {
          return Boolean(elemento && composicao.cartoesRemovidos.has(elemento));
        } catch (erro) {
          return false;
        }
      });
      if (removido) return true;
    }
    var cartaoDaObservacao = observacao.cartao || cartaoDeUmArquivo(observacao.elemento);
    for (var i = 0; i < estado.anexos.length; i++) {
      var registro = estado.anexos[i];
      if (!registro || !registro.ativo) continue;
      if (observacao.elemento === registro.ancora) return true;
      var referencia = registro.cartaoVisual || registro.ancora;
      if (!referencia) continue;
      if (contemElemento(referencia, observacao.elemento)) return true;
      // O MESMO CARTÃO já pertence ao registro: miniatura e nome da mesma peça
      // não podem aparecer como duas pendências. Dois arquivos distintos,
      // mesmo com nome igual, têm cartões distintos e continuam pendentes.
      var cartaoDoRegistro = cartaoDeUmArquivo(referencia) || referencia;
      if (!cartaoDaObservacao || !cartaoDoRegistro) continue;
      if (
        cartaoDaObservacao === cartaoDoRegistro ||
        contemElemento(cartaoDaObservacao, cartaoDoRegistro) ||
        contemElemento(cartaoDoRegistro, cartaoDaObservacao)
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Pendências visíveis: anexos desenhados que ainda não têm registro (bytes
   * em captura, PDF sem File ou captura que falhou). A contagem é por anexo
   * lógico, nunca por elemento do DOM.
   */
  function atualizarPendencias(observacoes, usadas, cartoesLivres) {
    var anteriores = estado.pendentesVisuais || [];
    var agora = Date.now();
    var proximas = [];
    var falhaDe = function (chave) {
      var f = composicao.falhasVisuais ? composicao.falhasVisuais[chave] : null;
      if (!f) return null;
      return {
        definitiva: Boolean(f.definitiva),
        etapa: f.etapa || "",
        motivo: f.motivo || "",
        erroTecnico: f.erroTecnico || "",
        fontesTentadas: f.fontesTentadas || "",
      };
    };
    for (var i = 0; i < observacoes.length; i++) {
      if (usadas[i]) continue;
      // O mesmo arquivo já tem registro: não é uma segunda pendência. Sem isso,
      // o aviso listava o anexo analisado e um clone "lendo…" (ChatGPT).
      if (observacaoJaRepresentada(observacoes[i])) continue;
      var chave = observacoes[i].chave;
      var desde = agora;
      for (var k = 0; k < anteriores.length; k++) {
        if (anteriores[k].chave === chave) {
          desde = anteriores[k].desde;
          break;
        }
      }
      // Estado de interface (Enviando/Processando/anexado no chat) nunca é
      // nome nem anexo independente. O nome exibido só usa o nome limpo real.
      var limpo = limparPrefixoDeEnvio(observacoes[i].rotulo || "");
      if (!limpo || TEXTO_SO_ESTADO.test(limpo)) limpo = "";
      proximas.push({
        chave: chave,
        tipo: observacoes[i].tipo,
        rotulo: limpo,
        desde: desde,
        falha: falhaDe(chave),
      });
    }
    // Cartão de anexo reconhecido sem miniatura/nome legível e sem registro:
    // uma pendência lógica (nunca "sem detecção" enquanto não houver bytes).
    (cartoesLivres || []).forEach(function (cartao) {
      var chaveCartao = "cartao|" + identidadeDoElemento(cartao);
      var desdeCartao = agora;
      for (var kc = 0; kc < anteriores.length; kc++) {
        if (anteriores[kc].chave === chaveCartao) {
          desdeCartao = anteriores[kc].desde;
          break;
        }
      }
      proximas.push({
        chave: chaveCartao,
        tipo: "arquivo",
        rotulo: "",
        desde: desdeCartao,
        falha: falhaDe(chaveCartao),
      });
    });

    var mudou = proximas.length !== anteriores.length;
    if (!mudou) {
      for (var p = 0; p < proximas.length; p++) {
        var achou = false;
        for (var a = 0; a < anteriores.length; a++) {
          if (anteriores[a].chave === proximas[p].chave) {
            achou = true;
            break;
          }
        }
        if (!achou) {
          mudou = true;
          break;
        }
      }
    }

    estado.pendentesVisuais = proximas;
    estado.anexosPendentesDesde = proximas.length
      ? Math.min.apply(
          null,
          proximas.map(function (pendente) {
            return pendente.desde;
          }),
        )
      : 0;

    var naoVerificadoAntes = estado.anexoNaoVerificado;
    if (!proximas.length) {
      estado.anexoNaoVerificado = false;
    } else if (agora - estado.anexosPendentesDesde >= PRAZO_CAPTURA_VISUAL) {
      if (!estado.anexoNaoVerificado) {
        estado.anexoNaoVerificado = true;
        var semFalha = proximas.filter(function (pendente) {
          return !(pendente.falha && pendente.falha.definitiva);
        });
        registrarDiagnostico("anexo-nao-verificado", {
          prazo: PRAZO_CAPTURA_VISUAL,
          etapa: "bytes da prévia (worker, URL da página e canvas)",
          motivo: "captura visual sem bytes confiáveis dentro do prazo",
          pendentes: semFalha.length,
        });
      }
    }
    return mudou || estado.anexoNaoVerificado !== naoVerificadoAntes;
  }

  function falhaDePreviewRecente(origem) {
    if (!origem) return false;
    var item = composicao.falhas[origem];
    if (!item) return false;
    // Falha definitiva (worker sem permissão + CORS + canvas bloqueado) não é
    // repetida para a mesma origem sem condição nova. O usuário vê a causa; a
    // captura só volta a tentar se a representação/origem mudar.
    if (item.definitiva) return true;
    // As primeiras tentativas acontecem antes de a prévia (ou de a página
    // permitir a leitura da URL) estar pronta. Só depois de três falhas a
    // captura fica bloqueada; antes disso a próxima leitura tenta de novo.
    if ((item.tentativas || 1) < 3) return false;
    if (Date.now() - item.em < INTERVALO_NOVA_CAPTURA) return true;
    delete composicao.falhas[origem];
    return false;
  }

  function registrarFalhaDePreview(origem, dados) {
    if (!origem) return;
    var anterior = composicao.falhas[origem];
    var extra = dados || {};
    composicao.falhas[origem] = {
      em: Date.now(),
      tentativas: (anterior && anterior.tentativas ? anterior.tentativas : 0) + 1,
      definitiva: Boolean(extra.definitiva || (anterior && anterior.definitiva)),
    };
    var chaves = Object.keys(composicao.falhas);
    if (chaves.length > 24) delete composicao.falhas[chaves[0]];
  }

  /** Registra a falha definitiva de uma representação e explica o motivo. */
  function registrarFalhaVisual(observacao, dados) {
    var extra = dados || {};
    var chave = observacao.chave || chaveDaObservacao(observacao);
    if (!composicao.falhasVisuais) composicao.falhasVisuais = {};
    var registroFalha = {
      em: Date.now(),
      definitiva: Boolean(extra.definitiva),
      etapa: extra.etapa || "",
      motivo: extra.motivo || "",
      erroTecnico: extra.erroTecnico || "erro_local",
      fontesTentadas: extra.fontesTentadas || "",
    };
    composicao.falhasVisuais[chave] = registroFalha;
    var chaves = Object.keys(composicao.falhasVisuais);
    if (chaves.length > 24) delete composicao.falhasVisuais[chaves[0]];
    // Atualiza a pendência viva na hora: a falha definitiva não pode ficar
    // exibida como "lendo…" até uma nova varredura do DOM.
    (estado.pendentesVisuais || []).forEach(function (pendente) {
      if (pendente.chave !== chave) return;
      pendente.falha = {
        definitiva: registroFalha.definitiva,
        etapa: registroFalha.etapa,
        motivo: registroFalha.motivo,
        erroTecnico: registroFalha.erroTecnico,
        fontesTentadas: registroFalha.fontesTentadas,
      };
    });
    registrarDiagnostico("ANEXO_NAO_VERIFICADO", {
      anexo: "pend-" + impressao(chave).slice(0, 12),
      tipo: observacao.tipo || "imagem",
      cartao: identidadeDoElemento(observacao.imagem || observacao.elemento),
      etapa: extra.etapa || "",
      motivo: extra.motivo || "",
      motivoTecnico: extra.motivo || "",
      erroTecnico: extra.erroTecnico || "erro_local",
      fontesTentadas: extra.fontesTentadas || "",
      definitiva: Boolean(extra.definitiva),
    });
    try {
      estado.forcarBanner = true;
      analisar();
    } catch (erro) {
      /* a próxima sincronização tenta de novo */
    }
  }

  /**
   * Captura da prévia pelo canvas com motivo técnico. Devolve
   * `{ blob }` em sucesso, `{ pendente: true, ... }` se a miniatura ainda
   * carrega, ou `{ blob: null, erroTecnico, motivo }` na falha.
   */
  function blobDaImagemDetalhado(imagem) {
    return new Promise(function (resolver) {
      var inicio = Date.now();
      var alvo = imagem;
      var ehImagemHtml = Boolean(imagem) && String(imagem.tagName || "").toUpperCase() === "IMG";
      var resolvido = false;
      function concluir(valor) {
        if (resolvido) return;
        resolvido = true;
        resolver(valor);
      }
      function converter() {
        try {
          var largura = alvo.naturalWidth || alvo.width;
          var altura = alvo.naturalHeight || alvo.height;
          if (!largura || !altura) {
            concluir({
              blob: null,
              erroTecnico: "miniatura_sem_dimensoes",
              motivo: "miniatura sem dimensões utilizáveis",
              ms: Date.now() - inicio,
            });
            return;
          }
          var canvas = document.createElement("canvas");
          canvas.width = largura;
          canvas.height = altura;
          var contexto = canvas.getContext("2d");
          if (!contexto) {
            concluir({
              blob: null,
              erroTecnico: "canvas_indisponivel",
              motivo: "contexto 2D indisponível",
              ms: Date.now() - inicio,
            });
            return;
          }
          contexto.drawImage(alvo, 0, 0);
          canvas.toBlob(function (blob) {
            if (blob && blob.size) {
              concluir({ blob: blob, erroTecnico: "", motivo: "", ms: Date.now() - inicio });
            } else {
              concluir({
                blob: null,
                erroTecnico: "canvas_contaminado",
                motivo: "canvas da miniatura bloqueado (CORS)",
                ms: Date.now() - inicio,
              });
            }
          }, "image/png");
        } catch (erro) {
          concluir({
            blob: null,
            erroTecnico: "canvas_contaminado",
            motivo: "canvas da miniatura bloqueado (CORS)",
            ms: Date.now() - inicio,
          });
        }
      }

      if (!ehImagemHtml) {
        var fonte = origemDaImagem(imagem);
        if (!/^(blob:|data:)/i.test(fonte)) {
          concluir({
            blob: null,
            erroTecnico: /^https?:/i.test(fonte) ? "captura_bloqueada_origem" : "bytes_indisponiveis",
            motivo: /^https?:/i.test(fonte)
              ? "prévia https não pode ser lida pelo canvas"
              : "prévia sem fonte de bytes",
            ms: Date.now() - inicio,
          });
          return;
        }
        try {
          alvo = new Image();
          alvo.addEventListener("load", converter, { once: true });
          alvo.addEventListener(
            "error",
            function () {
              concluir({
                blob: null,
                erroTecnico: "miniatura_nao_carregou",
                motivo: "imagem da prévia não carregou",
                ms: Date.now() - inicio,
              });
            },
            { once: true },
          );
          alvo.src = fonte;
        } catch (erro) {
          concluir({
            blob: null,
            erroTecnico: "miniatura_nao_carregou",
            motivo: "imagem da prévia não carregou",
            ms: Date.now() - inicio,
          });
        }
        return;
      }

      if (alvo.complete && alvo.naturalWidth) {
        converter();
        return;
      }
      alvo.addEventListener("load", converter, { once: true });
      alvo.addEventListener(
        "error",
        function () {
          concluir({
            blob: null,
            erroTecnico: "miniatura_nao_carregou",
            motivo: "imagem da prévia não carregou",
            ms: Date.now() - inicio,
          });
        },
        { once: true },
      );
      setTimeout(function () {
        if (resolvido) return;
        if (alvo.complete && alvo.naturalWidth) converter();
        else if (!alvo.complete) {
          concluir({
            blob: null,
            pendente: true,
            erroTecnico: "miniatura_nao_carregou",
            motivo: "miniatura ainda carregando",
            ms: Date.now() - inicio,
          });
        } else {
          concluir({
            blob: null,
            erroTecnico: alvo.naturalWidth ? "canvas_contaminado" : "miniatura_sem_dimensoes",
            motivo: alvo.naturalWidth ? "canvas da miniatura bloqueado (CORS)" : "miniatura sem dimensões utilizáveis",
            ms: Date.now() - inicio,
          });
        }
      }, PRAZO_PREVIA_MS);
    });
  }

  /** Agenda uma nova leitura quando a miniatura termina de carregar. */
  function observarCargaDaMiniatura(imagem) {
    if (!imagem || imagem.__sentinelaCarga) return;
    try {
      imagem.__sentinelaCarga = true;
    } catch (erro) {
      return;
    }
    var repetir = function () {
      if (estado.encerrado) return;
      agendarSincronizacaoDeAnexos(true);
    };
    imagem.addEventListener("load", repetir, { once: true });
    imagem.addEventListener("error", repetir, { once: true });
  }

  /**
   * Miniatura desenhada sem File (rascunho restaurado, Gemini): captura os
   * bytes do próprio quadro e cria o registro. Enquanto a captura corre, a
   * miniatura é uma pendência — nunca "sem detecção".
   */
  /** O cartão foi removido pelo controle nativo da ferramenta? */
  function cartaoFoiRemovido(observacao) {
    if (!observacao || !composicao.cartoesRemovidos) return false;
    return [observacao.cartao, observacao.elemento].some(function (elemento) {
      try {
        return Boolean(elemento && composicao.cartoesRemovidos.has(elemento));
      } catch (erro) {
        return false;
      }
    });
  }

  function iniciarCapturaDePreview(observacao) {
    if (!observacao || !observacao.imagem) return false;
    // A prévia de um PDF não é um arquivo novo. Capturá-la produziria um OCR de
    // imagem para o mesmo anexo — era uma das duplicações do ChatGPT quando o
    // PDF ainda não tinha registro. Ela fica como pendência até o vínculo.
    if (observacao.tipo !== "imagem") return false;
    var origem = observacao.origem || "";
    if (!origem) return false;
    // A miniatura pertence ao cartão de um anexo já registrado? Então é uma
    // representação dele (prévia ampliada, segunda imagem do mesmo cartão) e
    // não pode virar um segundo arquivo.
    var ancoras = [];
    estado.anexos.forEach(function (registro) {
      if (!registro.ativo) return;
      if (registro.ancora) ancoras.push(registro.ancora);
      if (registro.cartaoVisual) ancoras.push(registro.cartaoVisual);
    });
    if (cartaoCompartilhado(observacao.elemento, observacao.cartao, ancoras)) {
      registrarDiagnostico("CAPTURE_VISUAL_SKIPPED", {
        cartao: identidadeDoElemento(observacao.imagem),
        tipo: observacao.tipo,
        motivo: "miniatura de um cartão já registrado",
      });
      return false;
    }
    // O usuário acabou de remover este cartão: o desenho pode sobreviver por
    // alguns instantes, mas não é uma anexação nova.
    if (cartaoFoiRemovido(observacao)) {
      registrarDiagnostico("CAPTURE_VISUAL_SKIPPED", {
        cartao: identidadeDoElemento(observacao.imagem),
        tipo: observacao.tipo,
        motivo: "cartão removido pelo controle da ferramenta",
      });
      return false;
    }
    // Regra B — a miniatura de um arquivo cujo File já está registrado é uma
    // REPRESENTAÇÃO dele, não um anexo novo. Enquanto esse registro original
    // ainda não tem representação nesta leitura, a captura espera: o vínculo
    // (PASSO 4b) ou a próxima leitura resolvem sem criar "imagem-anexada.png".
    var originaisSemRepresentacao = 0;
    estado.anexos.forEach(function (registro) {
      if (!registro.ativo || registro.origemPreview) return;
      if (registro.tipo !== observacao.tipo) return;
      if (composicao.casadosNaLeitura && composicao.casadosNaLeitura[registro.id]) return;
      originaisSemRepresentacao++;
    });
    if (originaisSemRepresentacao > 0) {
      registrarDiagnostico("CAPTURE_VISUAL_DEFERRED", {
        tipo: observacao.tipo,
        motivo: "registro original sem representação",
      });
      return false;
    }
    var chave = impressao(origem);
    if (composicao.capturas[chave]) return false;
    if (falhaDePreviewRecente(origem)) return false;
    composicao.capturas[chave] = true;
    if (!composicao.previaTentativas) composicao.previaTentativas = {};
    delete composicao.previaTentativas[origem];
    registrarDiagnostico("CAPTURE_VISUAL", {
      cartao: identidadeDoElemento(observacao.imagem),
      chaveVisual: chave,
      tipo: observacao.tipo,
      motivo: "miniatura sem registro associado",
      rotuloPresente: Boolean(observacao.rotulo),
    });

    // Canvas e caminho de bytes da integração correm em paralelo: uma
    // estratégia bloqueada não soma espera à outra. Cada tentativa registra
    // seu próprio motivo técnico, sem URL nem nome de arquivo.
    var detalhado = null;
    var promessaCanvas = blobDaImagemDetalhado(observacao.imagem).then(function (resultado) {
      detalhado = resultado || null;
      registrarTentativaPrevia(
        origem,
        "canvas",
        Boolean(resultado && resultado.blob),
        resultado && resultado.erroTecnico,
        resultado && resultado.motivo,
        resultado && resultado.ms,
      );
      return resultado && resultado.blob ? resultado.blob : null;
    });
    var promessaBlob = promessaCanvas;
    var adaptador = adaptadorAtual();
    if (adaptador && typeof adaptador.bytesDaMiniatura === "function") {
      var direto = null;
      try {
        direto = adaptador.bytesDaMiniatura(observacao.imagem);
      } catch (erro) {
        direto = null;
      }
      if (direto && typeof direto.then === "function") {
        registrarDiagnostico("BYTES_ESTRATEGIA", {
          adaptador: adaptador.id,
          tipo: observacao.tipo,
          motivo: "caminho de bytes da integração",
        });
        var promessaAdaptador = Promise.resolve(direto)
          .catch(function () {
            return null;
          });
        promessaBlob = Promise.all([promessaAdaptador, promessaCanvas]).then(function (resultados) {
          return resultados[0] || resultados[1] || null;
        });
      }
    }

    promessaBlob.then(function (blob) {
      delete composicao.capturas[chave];
      // Ainda carregando: a próxima leitura tenta de novo pelo evento load.
      if (!blob && ((blob && blob.pendente) || (detalhado && detalhado.pendente))) {
        registrarDiagnostico("CAPTURE_VISUAL_DEFERRED", {
          cartao: identidadeDoElemento(observacao.imagem),
          tipo: observacao.tipo,
          etapa: "carregamento da miniatura",
          motivo: "miniatura ainda carregando; aguardando o evento load",
        });
        observarCargaDaMiniatura(observacao.imagem);
        return;
      }
      // O usuário removeu o cartão durante a captura: não recria o anexo.
      if (cartaoFoiRemovido(observacao)) return;
      // Já existe registro activo para este mesmo cartão: nada a duplicar.
      if (observacaoJaRepresentada(observacao)) return;
      if (!blob || !blob.size || blob.size > LIMITE_ARQUIVO) {
        // A prévia pode estar sendo carregada quando a captura começa. A falha
        // é do instante, não do arquivo: espera o `load` e tenta de novo.
        if (observacao.imagem && observacao.imagem.complete === false) {
          registrarDiagnostico("CAPTURE_VISUAL_FAILED", {
            cartao: identidadeDoElemento(observacao.imagem),
            tipo: observacao.tipo,
            etapa: "carregamento da miniatura",
            motivo: "imagem ainda carregando",
          });
          observarCargaDaMiniatura(observacao.imagem);
          return;
        }
        var tentativas = (composicao.previaTentativas && composicao.previaTentativas[origem]) || [];
        var resumoFontes = tentativas
          .map(function (tentativa) {
            return tentativa.estrategia + "=" + (tentativa.ok ? "ok" : tentativa.erroTecnico || "erro");
          })
          .join(";");
        var codigos = tentativas
          .filter(function (tentativa) {
            return !tentativa.ok;
          })
          .map(function (tentativa) {
            return tentativa.erroTecnico || "erro_local";
          });
        var prioridade = [
          "captura_sem_permissao",
          "captura_bloqueada_origem",
          "canvas_contaminado",
          "tempo_esgotado",
          "http_status",
          "miniatura_sem_dimensoes",
          "miniatura_nao_carregou",
        ];
        var erroTecnico = "sem_bytes_previa";
        for (var pr = 0; pr < prioridade.length; pr++) {
          if (codigos.indexOf(prioridade[pr]) >= 0) {
            erroTecnico = prioridade[pr];
            break;
          }
        }
        if (erroTecnico === "sem_bytes_previa" && codigos.length) erroTecnico = codigos[0];
        var motivoTecnico =
          "nenhuma estratégia obteve bytes da prévia" +
          (resumoFontes ? ": " + resumoFontes : "");
        registrarDiagnostico("CAPTURE_VISUAL_FAILED", {
          cartao: identidadeDoElemento(observacao.imagem),
          tipo: observacao.tipo,
          etapa: "bytes da prévia (worker, URL da página e canvas)",
          motivo: motivoTecnico,
          motivoTecnico: motivoTecnico,
          erroTecnico: erroTecnico,
          fontesTentadas: resumoFontes,
          esquema: /^https?:/i.test(origem) ? "http" : origem.indexOf("blob:") === 0 ? "blob" : origem.indexOf("data:") === 0 ? "data" : "outro",
        });
        registrarFalhaVisual(observacao, {
          definitiva: true,
          etapa: "bytes da prévia (worker, URL da página e canvas)",
          motivo: motivoTecnico,
          erroTecnico: erroTecnico,
          fontesTentadas: resumoFontes,
        });
        registrarFalhaDePreview(origem, { definitiva: true });
        agendarSincronizacaoDeAnexos(true);
        return;
      }
      if (estado.encerrado || !contextoAtivo()) return;
      try {
        if (composicao.falhas) delete composicao.falhas[origem];
        if (composicao.falhasVisuais) delete composicao.falhasVisuais[observacao.chave || chaveDaObservacao(observacao)];
        if (composicao.previaTentativas) delete composicao.previaTentativas[origem];
        var nomeDaPrevia = observacao.rotulo ? limparPrefixoDeEnvio(observacao.rotulo) : "";
        var arquivo = new File([blob], nomeDaPrevia, {
          type: blob.type || "image/png",
          lastModified: Date.now(),
        });
        tratarArquivo(arquivo, "preview", {
          ancora: observacao.elemento,
          rotulo: observacao.rotulo,
          origemPreview: true,
        });
      } catch (erro) {
        /* ambiente sem File: a próxima leitura tenta de novo */
      }
    });
    return true;
  }

  /**
   * O conjunto de `File` já tratados existe desde a primeira captura. Sem ele,
   * um arquivo ainda no input da página voltava como um segundo registro do
   * mesmo anexo.
   */
  function garantirArquivosLidos() {
    if (composicao.arquivosLidos) return composicao.arquivosLidos;
    try {
      composicao.arquivosLidos = new WeakSet();
    } catch (erro) {
      composicao.arquivosLidos = null;
    }
    return composicao.arquivosLidos;
  }

  /** Repõe anexos que a própria página restaurou em um input de arquivo. */
  function restaurarDoInput() {
    garantirArquivosLidos();
    var capturados = 0;
    var vistos = {};
    consultarCampo('input[type="file"]').forEach(function (entrada) {
      var arquivos = null;
      try {
        arquivos = entrada.files;
      } catch (erro) {
        arquivos = null;
      }
      if (!arquivos || !arquivos.length) return;
      for (var i = 0; i < arquivos.length && i < MAXIMO_ANEXOS; i++) {
        var impressaoEntrada = impressaoDoArquivo(arquivos[i]);
        if (impressaoEntrada) vistos[impressaoEntrada] = true;
        if (tratarArquivo(arquivos[i], "restaurado", { releituraDoInput: true })) {
          capturados++;
        }
      }
    });
    // O input não tem mais o arquivo: a marca de remoção pode sair (o usuário
    // pode anexar o mesmo arquivo de novo).
    Object.keys(composicao.arquivosRemovidos).forEach(function (marca) {
      if (!vistos[marca]) delete composicao.arquivosRemovidos[marca];
    });
    return capturados;
  }

  function agendarSincronizacaoDeAnexos(imediata) {
    if (estado.encerrado) return;
    var rodar = function () {
      composicao.agendada = false;
      sincronizarComposicao("dom");
    };
    if (typeof imediata === "number") {
      // Atraso curto para a leitura de confirmação (nunca laço de 0 ms).
      if (composicao.agendada) return;
      composicao.agendada = true;
      setTimeout(rodar, Math.max(20, imediata));
      return;
    }
    if (imediata) {
      setTimeout(rodar, 0);
      return;
    }
    if (composicao.agendada) return;
    composicao.agendada = true;
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(rodar);
      return;
    }
    setTimeout(rodar, 16);
  }

  /** Compatibilidade com o agendador antigo usado pelo localizador do campo. */
  function agendarReconciliacaoDeAnexos(imediata) {
    agendarSincronizacaoDeAnexos(imediata);
  }

  function sincronizarComposicao(motivo) {
    if (estado.encerrado || composicao.sincronizando) return;
    if (!estado.campo || !monitoramentoAtivo() || !estado.site) return;
    composicao.sincronizando = true;
    try {
      sincronizarAgora(motivo || "vigia");
    } catch (erro) {
      // Uma falha ao inspecionar o DOM de um site não pode interromper o
      // chamador (captura de arquivo, envio, navegação).
      registrarDiagnostico("ERRO_SINCRONIZACAO", {
        motivo: String((erro && erro.name) || "erro"),
      });
    } finally {
      composicao.sincronizando = false;
    }
  }

  /**
   * GERENTE: iguala `estado.anexos` ao desenho atual do compositor.
   *
   * Remoção exige prova visual: a faixa da ferramenta desenhou MENOS itens do
   * que o Sentinela tem registros. Quando a contagem cai em relação à leitura
   * anterior, a remoção é aplicada na hora. Sem queda, um anexo já visto desenhado
   * ainda precisa de duas confirmações espaçadas (≥300 ms entre leituras e
   * ≥900 ms de ausência) — nunca duas sincronizações do mesmo quadro. Um anexo
   * que o Sentinela jamais viu desenhado permanece: falta de reconhecimento
   * visual não é prova de remoção. Item provisório (colagem/arraste ainda não
   * desenhado) cai depois do descanso e de duas leituras, ou no teto.
   */
  /**
   * ANÁLISE SEM RESPOSTA. O `setTimeout` da extração cobre o caminho normal. Se
   * a operação foi substituída, se o quadro perdeu o retorno ou se o worker
   * ficou preso, este relógio garante que o anexo termine em estado explícito
   * (falha) em vez de "analisando…" para sempre.
   *
   * Roda também no vigia de operações (`vigiarOperacoesDeAnexo`), que tem
   * relógio próprio: o gerenciador do compositor pode nem ser executado quando
   * a página esconde o campo.
   */
  function expirarAnalisesVencidas() {
    var agora = Date.now();
    var mudou = false;
    estado.anexos.forEach(function (registro) {
      if (!registro.ativo || registro.status !== "analisando") return;
      if (!registro.iniciadoEm) return;
      var prazo = registro.prazoMs || (registro.tipo === "pdf" ? 40000 : 25000);
      if (agora - registro.iniciadoEm <= prazo + 5000) return;
      mudarEstado(registro, "erro", "ANALYSIS_FAILED", "tempo esgotado", {
        ms: agora - registro.iniciadoEm,
      });
      registro.erro = "tempo esgotado";
      mudou = true;
    });
    return mudou;
  }

  /**
   * VIGIA DE OPERAÇÕES — independente do DOM.
   *
   * O gerenciador central só roda quando o compositor é reconhecido. Se a
   * página esconde o campo, se a leitura do arquivo trava ou se o worker não
   * responde, nenhuma sincronização acontece e o anexo ficaria em "lendo…" ou
   * "analisando…" indefinidamente. Este vigia encerra TODA operação em um
   * estado válido: analisado, analisado sem detecções, não verificado ou
   * removido. Não aumenta prazo de sucesso: declara a falha.
   */
  function vigiarOperacoesDeAnexo() {
    if (estado.encerrado) return;
    var mudou = expirarAnalisesVencidas();
    var agora = Date.now();
    estado.anexos.slice().forEach(function (registro) {
      if (!registro.ativo) return;
      // Leitura de bytes que nunca termina (FileReader travado, aba suspensa).
      if (registro.status === "lendo" && !registro.bytesLidos) {
        if (agora - registro.criadoEm <= PRAZO_LEITURA_BYTES) return;
        mudarEstado(registro, "erro", "ANALYSIS_FAILED", "tempo esgotado na leitura", {
          ms: agora - registro.criadoEm,
        });
        registro.erro = "tempo esgotado";
        registro.fonte = null;
        mudou = true;
        return;
      }
      // Provisório que a ferramenta nunca desenhou não é composição: sai do
      // aviso em vez de segurar o risco de um arquivo que não foi anexado.
      if (registro.provisorio && agora - registro.criadoEm > PRAZO_CONFIRMACAO_ANEXO + 5000) {
        soltarRegistro(registro, "anexo não desenhado pela ferramenta");
        mudou = true;
      }
    });
    if (mudou) {
      analisar();
      agendarSincronizacaoDeAnexos();
    }
  }

  function sincronizarAgora(motivo) {
    composicao.mudouEstadoAnexo = false;
    var detalhe = regiaoDoCompositorDetalhada();
    var regiao = detalhe.regiao;
    var confiavel = detalhe.confiavel;
    var observacoes = lerComposicaoDaFerramenta(detalhe);
    composicao.observacoes = observacoes;
    composicao.regiaoConfiavel = confiavel;
    composicao.ultimaLeitura = Date.now();
    if (expirarAnalisesVencidas()) analisar();
    composicao.herdados = composicao.herdados.filter(function (elemento) {
      return elemento && elemento.isConnected;
    });

    var usadas = observacoes.map(function () {
      return false;
    });
    var casados = {};
    // Registro → índice da representação que o representa nesta leitura.
    var associacoes = {};

    // Passada 1: âncora/origem. Passada 2: nome/chave/posição/tipo. Fazer as
    // âncoras primeiro impede um registro sem chip de roubar o chip de outro.
    for (var etapa = 1; etapa <= 3; etapa++) {
      estado.anexos.forEach(function (registro) {
        if (casados[registro.id]) return;
        var indice = casar(registro, observacoes, usadas, etapa);
        if (indice < 0) return;
        usadas[indice] = true;
        casados[registro.id] = true;
        associacoes[registro.id] = indice;
        aplicarPresenca(registro, observacoes[indice]);
      });
    }

    // RECONCILIAÇÃO DE SOBRAS. Se restou a mesma quantidade de registros e de
    // representações não casadas, a ferramenta redesenhou o mesmo anexo (novo
    // nó, novo nome, nova URL de miniatura). Casar os dois lados preserva o
    // resultado e evita criar um segundo registro para o mesmo arquivo.
    var sobrasDeRegistro = estado.anexos.filter(function (registro) {
      return !casados[registro.id] && !registro.provisorio;
    });
    var sobrasVisuais = [];
    for (var v = 0; v < observacoes.length; v++) {
      if (!usadas[v]) sobrasVisuais.push(v);
    }
    if (sobrasDeRegistro.length && sobrasDeRegistro.length === sobrasVisuais.length) {
      sobrasDeRegistro.forEach(function (registro) {
        var alvo = -1;
        for (var w = 0; w < sobrasVisuais.length; w++) {
          if (usadas[sobrasVisuais[w]]) continue;
          var candidata = observacoes[sobrasVisuais[w]];
          if (candidata.tipo === registro.tipo || candidata.tipo === "arquivo") {
            alvo = sobrasVisuais[w];
            break;
          }
        }
        if (alvo < 0) return;
        usadas[alvo] = true;
        casados[registro.id] = true;
        aplicarPresenca(registro, observacoes[alvo]);
        registrarDiagnostico("vinculo-restaurado", {
          anexo: registro.id,
          tipo: registro.tipo,
          motivo: "representação redesenhada",
        });
      });
    }

    // PASSO 3 — representação visual de um anexo JÁ registrado.
    // Um cartão pode desenhar duas imagens (miniatura + prévia ampliada) ou a
    // prévia da primeira página de um PDF. Essas sobras pertencem ao cartão de
    // uma âncora já associada: não são arquivos novos e não podem virar
    // registro, pendência nem OCR.
    var ancorasUsadas = [];
    estado.anexos.forEach(function (registro) {
      if (!casados[registro.id]) return;
      if (registro.ancora) ancorasUsadas.push(registro.ancora);
      if (registro.cartaoVisual) ancorasUsadas.push(registro.cartaoVisual);
    });
    var registrosCasados = estado.anexos.filter(function (registro) {
      return casados[registro.id] && typeof associacoes[registro.id] === "number";
    });

    /**
     * Nome do cartão que contém esta representação, sem atravessar a faixa que
     * agrupa vários chips. Serve para reconhecer a miniatura de um anexo cujo
     * nome é desenhado num ramo irmão (ChatGPT: `div.thumb > img` ao lado de
     * `div.info > span`).
     */
    function cartaoComNomeDoRegistro(observacao) {
      var no = observacao.elemento;
      for (var passos = 0; passos < 3; passos++) {
        var pai = paiNoDom(no);
        if (!pai || pai.nodeType !== 1 || pai === regiao) return null;
        if (!contemElemento(regiao, pai)) return null;
        if (estado.campo && (contemElemento(pai, estado.campo) || contemElemento(estado.campo, pai))) {
          return null;
        }
        var caixa = medidas(pai);
        if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) return null;
        var nomes = nomesDentro(pai);
        if (nomes.length === 1) {
          for (var r = 0; r < registrosCasados.length; r++) {
            var registro = registrosCasados[r];
            if (registro.tipo !== observacao.tipo) continue;
            if (!nomesEquivalentes(nomes[0].rotulo, registro.nome)) {
              continue;
            }
            var doRegistro = observacoes[associacoes[registro.id]];
            if (!doRegistro || !contemElemento(pai, doRegistro.elemento)) continue;
            return pai;
          }
        }
        no = pai;
      }
      return null;
    }

    var representacoes = 0;
    for (var rep = 0; rep < observacoes.length; rep++) {
      if (usadas[rep]) continue;
      var cartaoDaAncora = cartaoCompartilhado(
        observacoes[rep].elemento,
        observacoes[rep].cartao,
        ancorasUsadas,
      );
      // O tipo tem de ser o mesmo: uma imagem ao lado do chip de um PDF é outro
      // anexo, não a representação do PDF.
      if (!cartaoDaAncora) cartaoDaAncora = cartaoComNomeDoRegistro(observacoes[rep]);
      if (!cartaoDaAncora) continue;
      usadas[rep] = true;
      representacoes++;
      var chaveRepresentacao =
        identidadeDoElemento(cartaoDaAncora) + "|" + observacoes[rep].tipo;
      if (!composicao.representacoesVistas[chaveRepresentacao]) {
        if (Object.keys(composicao.representacoesVistas).length > 40) {
          composicao.representacoesVistas = {};
        }
        composicao.representacoesVistas[chaveRepresentacao] = true;
        registrarDiagnostico("REPRESENTACAO", {
          cartao: identidadeDoElemento(cartaoDaAncora),
          tipo: observacoes[rep].tipo,
          motivo: "mesmo cartão de um anexo já registrado",
        });
      }
    }

    // PASSO 4 — prévia sem nome de um PDF cujo nome a interface truncou.
    // O PDF não pode ser reconhecido pelo texto (sem extensão), então a imagem
    // da página é a única representação dele. Vincular ao registro do PDF
    // evita a imagem fantasma; a contagem evita roubar uma imagem real.
    var pdfsSemRepresentacao = estado.anexos.filter(function (registro) {
      return !casados[registro.id] && !registro.provisorio && registro.tipo === "pdf";
    });
    var previasSemNome = [];
    for (var pv = 0; pv < observacoes.length; pv++) {
      if (usadas[pv]) continue;
      if (observacoes[pv].tipo !== "imagem" || observacoes[pv].rotulo) continue;
      previasSemNome.push(pv);
    }
    if (
      pdfsSemRepresentacao.length &&
      previasSemNome.length &&
      previasSemNome.length <= pdfsSemRepresentacao.length
    ) {
      previasSemNome.forEach(function (indice, ordem) {
        var registro = pdfsSemRepresentacao[ordem];
        if (!registro) return;
        usadas[indice] = true;
        casados[registro.id] = true;
        representacoes++;
        registro.ancora = observacoes[indice].cartao || observacoes[indice].elemento;
        registro.cartaoVisual = registro.ancora;
        registro.vistoEm = Date.now();
        registro.faltas = 0;
        registro.primeiraFaltaEm = 0;
        registro.ultimaFaltaEm = 0;
        registro.provisorio = false;
        registro.presenca = "confirmada";
        registro.representacaoNaFaixa = Boolean(observacoes[indice].adaptador);
        registrarDiagnostico("VINCULO_PREVIA", {
          anexo: registro.id,
          tipo: registro.tipo,
          cartao: identidadeDoElemento(registro.ancora),
          motivo: "prévia visual do PDF",
        });
        processarRegistro(registro);
      });
    }

    // PASSO 4b — representação sem nome/estado de um registro que já existe.
    // A ferramenta troca a miniatura por um ícone, trunca o nome ou mantém um
    // texto de estado ao lado; a representação some da leitura por nome, mas o
    // arquivo continua anexado. O registro ORIGINAL (nome, bytes, resultado)
    // assume a representação nova; nunca nasce "anexo sem nome" nem uma
    // segunda pendência. Vale mesmo depois de o registro já ter sido visto:
    // antes, `!vistoEm` fazia o cartão final sem nome derrubar o registro.
    function rotuloUtilizavelDaObservacao(observacao) {
      var bruto = observacao && observacao.rotulo ? String(observacao.rotulo) : "";
      if (!bruto) return "";
      var limpo = limparPrefixoDeEnvio(bruto);
      if (!limpo || TEXTO_SO_ESTADO.test(limpo)) return "";
      if (!NOME_DE_ARQUIVO.test(limpo)) return "";
      return limpo;
    }
    var registrosSemRepresentacao = estado.anexos.filter(function (registro) {
      return !casados[registro.id] && !registro.provisorio;
    });
    if (registrosSemRepresentacao.length) {
      var livresSemNome = [];
      for (var ml = 0; ml < observacoes.length; ml++) {
        if (usadas[ml]) continue;
        if (rotuloUtilizavelDaObservacao(observacoes[ml])) continue;
        livresSemNome.push(ml);
      }
      registrosSemRepresentacao.forEach(function (registro) {
        var indice = -1;
        for (var ml2 = 0; ml2 < livresSemNome.length; ml2++) {
          var candidato = livresSemNome[ml2];
          if (usadas[candidato]) continue;
          var obs = observacoes[candidato];
          if (obs.tipo === registro.tipo || obs.tipo === "arquivo") {
            indice = candidato;
            break;
          }
        }
        if (indice < 0) return;
        usadas[indice] = true;
        casados[registro.id] = true;
        aplicarPresenca(registro, observacoes[indice]);
        registrarDiagnostico("VINCULO_MINIATURA", {
          anexo: registro.id,
          tipo: registro.tipo,
          cartao: identidadeDoElemento(registro.ancora),
          motivo: observacoes[indice].imagem
            ? "prévia visual sem nome do arquivo original"
            : "representação de estado do arquivo original",
        });
      });
    }

    // PASSO 4c — cartão de anexo reconhecido sem miniatura/nome legível. Um
    // registro ainda sem representação assume esse cartão (mesmo tipo lógico,
    // mesma identidade) em vez de ser removido por falta de leitura visual.
    var cartoesLivres = (composicao.cartoesSemLista || []).slice();
    estado.anexos.forEach(function (registro) {
      if (casados[registro.id] || registro.provisorio) return;
      if (!cartoesLivres.length) return;
      var cartao = cartoesLivres.shift();
      registro.ancora = cartao;
      registro.cartaoVisual = cartao;
      registro.ancoraImagem = "";
      registro.chaveVisual = "";
      registro.assinaturaVisual = "";
      registro.provisorio = false;
      registro.presenca = "confirmada";
      registro.vistoEm = Date.now();
      registro.faltas = 0;
      registro.primeiraFaltaEm = 0;
      registro.ultimaFaltaEm = 0;
      casados[registro.id] = true;
      registrarDiagnostico("VINCULO_CARTAO", {
        anexo: registro.id,
        tipo: registro.tipo,
        cartao: identidadeDoElemento(cartao),
        motivo: "cartão reconhecido sem miniatura/nome legível",
      });
      processarRegistro(registro);
    });
    composicao.cartoesSemRepresentacao = cartoesLivres.length;

    // Quantos anexos a ferramenta deixou de desenhar. Só existe remoção quando
    // a faixa mostra MENOS itens do que o Sentinela tem registros: um re-render
    // mantém a contagem e não pode apagar resultado nenhum. `representacoes`
    // são cartões já contados — elemento HTML não é anexo.
    var contagemAnterior = composicao.contagemAnterior;
    var ativosNaComposicao = estado.anexos.filter(function (registro) {
      return !registro.provisorio;
    });
    // Cartão de anexo sem nome legível e sem miniatura (o Gemini troca a
    // prévia do PDF por um ícone e trunca o nome). Ele continua sendo UMA
    // representação: sem contá-lo, a contagem caía e o alerta de um PDF
    // presente sumia sozinho.
    var itensVisiveis =
      Math.max(0, observacoes.length - representacoes) +
      (Number(composicao.cartoesSemRepresentacao) || 0);
    var faltandoNaTela = ativosNaComposicao.length - itensVisiveis;
    // A contagem só é comparável na MESMA região: um re-render que troca o
    // contêiner não pode transformar a diferença de lugares em prova de
    // remoção (era o alerta que sumia sozinho no Gemini).
    var faixasAgora = Number(composicao.faixasLidas) || 0;
    var faixasAntes = Number(composicao.faixasAnteriores) || 0;
    var mesmaRegiao = Boolean(regiao) && composicao.regiaoAnterior === regiao;
    var faixaObservada = faixasAgora > 0 || faixasAntes > 0;
    composicao.regiaoAnterior = regiao;
    composicao.faixasAnteriores = faixasAgora;
    // A faixa perdeu itens desde a leitura anterior. Essa é a prova visual de
    // remoção usada pelo controle nativo da ferramenta. Sem ela, a falta de
    // casamento é falha de identificação (miniatura trocada, nome truncado,
    // chip ainda não pintado) e nenhum resultado é descartado.
    var perdeuItensNaTela = mesmaRegiao && contagemAnterior > itensVisiveis;
    composicao.contagemAnterior = itensVisiveis;

    var agora = Date.now();
    var removidos = 0;

    estado.anexos.slice().forEach(function (registro) {
      if (casados[registro.id]) {
        registro.faltas = 0;
        registro.primeiraFaltaEm = 0;
        return;
      }
      var idade = agora - registro.criadoEm;

      if (registro.provisorio) {
        registro.faltas = (registro.faltas || 0) + 1;
        var desistir =
          idade >= PRAZO_CONFIRMACAO_ANEXO ||
          (confiavel && idade >= DESCANSO_COLAGEM && registro.faltas >= 2);
        if (desistir) {
          soltarRegistro(registro, "colagem não anexada");
          registrarDiagnostico("anexo-nao-anexado", {
            tipo: registro.tipo,
            motivo: idade >= PRAZO_CONFIRMACAO_ANEXO ? "prazo" : "sem chip",
          });
          removidos++;
        } else if (confiavel && idade >= DESCANSO_COLAGEM) {
          // Leitura espaçada: prova que o chip não apareceu depois.
          agendarSincronizacaoDeAnexos(true);
        }
        return;
      }

      // Uma leitura só conta como confirmação se for independente no tempo.
      // Sincronizações disparadas pelo mesmo MutationObserver, no mesmo quadro,
      // não são confirmações separadas.
      var podeContar =
        !registro.ultimaFaltaEm ||
        agora - registro.ultimaFaltaEm >= INTERVALO_MINIMO_ENTRE_LEITURAS;
      if (podeContar) {
        registro.faltas = (registro.faltas || 0) + 1;
        registro.ultimaFaltaEm = agora;
      }
      if (!registro.primeiraFaltaEm) registro.primeiraFaltaEm = agora;
      // Anexo cuja única prova visual é a faixa em portal: a leitura da faixa
      // vale como região, mas a ausência exige confirmação espaçada. Antes, o
      // Copilot (compositor sem contêiner nomeado) nunca removia nada.
      // Um anexo que a ferramenta nunca desenhou não pode ser removido por
      // ausência visual: a falta de reconhecimento não é prova de remoção. A
      // exceção é a faixa inteiramente vazia por tempo demais (arquivo que a
      // ferramenta não anexou) — aí o registro sai para não prender o aviso.
      if (!registro.vistoEm) {
        if (itensVisiveis === 0 && idade >= PRAZO_ANEXO_NAO_DESENHADO) {
          soltarRegistro(registro, "anexo nunca representado");
          removidos++;
        }
        return;
      }

      var provadoPelaFaixa = Boolean(registro.representacaoNaFaixa) && faixaObservada;
      // Região não reconhecida só vale como prova com a MESMA região nas duas
      // leituras: a contagem não é comparável entre contêineres diferentes.
      if (!confiavel && !provadoPelaFaixa && !mesmaRegiao) return;

      // Só existe remoção quando a faixa mostra menos itens do que registros.
      if (faltandoNaTela <= 0) {
        if (registro.faltas === 1) agendarSincronizacaoDeAnexos(true);
        return;
      }

      // Queda na contagem é sinal forte, mas ainda passa por DUAS leituras
      // independentes e curtas: uma repintura transitória do cartão (a
      // ferramenta troca a miniatura quando a imagem termina de carregar) não
      // pode apagar o resultado. O clique no controle de remover continua
      // tirando o anexo na hora, sem esperar leitura.
      var provaDireta = confiavel && !provadoPelaFaixa && perdeuItensNaTela;
      if ((registro.faltas || 0) < LEITURAS_PARA_REMOVER) {
        var esperaLeitura = INTERVALO_MINIMO_ENTRE_LEITURAS;
        if (registro.ultimaFaltaEm) {
          esperaLeitura = Math.max(20, INTERVALO_MINIMO_ENTRE_LEITURAS - (agora - registro.ultimaFaltaEm) + 20);
        }
        agendarSincronizacaoDeAnexos(esperaLeitura);
        return;
      }
      var decorrido = agora - registro.primeiraFaltaEm;
      if (decorrido < JANELA_CONFIRMACAO_REMOCAO) {
        agendarSincronizacaoDeAnexos(JANELA_CONFIRMACAO_REMOCAO - decorrido + 20);
        return;
      }

      soltarRegistro(
        registro,
        provadoPelaFaixa
          ? "faixa do adaptador confirma a remoção"
          : provaDireta
            ? "faixa perdeu o item (confirmado em duas leituras)"
            : "representação ausente",
      );
      removidos++;
      return;
    });

    var capturados = restaurarDoInput();
    // Registros criados agora pela releitura do input (a seleção traz o lote
    // inteiro e o primeiro arquivo já sincroniza enquanto os demais ainda vão
    // ser lidos do input) já podem ser ligados às representações desta
    // leitura. Sem isto, por um quadro o cartão contava como anexo registrado
    // E como pendência visual ("Analisando 5 anexos" para três arquivos).
    if (capturados) {
      estado.anexos.forEach(function (registro) {
        if (casados[registro.id] || registro.provisorio) return;
        var indice = casar(registro, observacoes, usadas, 1);
        if (indice < 0) indice = casar(registro, observacoes, usadas, 2);
        if (indice < 0) return;
        usadas[indice] = true;
        casados[registro.id] = true;
        aplicarPresenca(registro, observacoes[indice]);
      });
    }
    var mudouPendencias = atualizarPendencias(observacoes, usadas, cartoesLivres);
    // Uma linha por MUDANÇA da composição, não por leitura: o anel precisa
    // guardar a sequência, não a repetição de cada quadro.
    var assinaturaDiagnostico =
      itensVisiveis +
      "|" +
      estado.anexos.length +
      "|" +
      (estado.pendentesVisuais || []).length +
      "|" +
      String(confiavel);
    if (assinaturaDiagnostico !== composicao.ultimaAssinaturaDiagnostico) {
      composicao.ultimaAssinaturaDiagnostico = assinaturaDiagnostico;
      registrarDiagnostico("COMPOSICAO", {
        motivo: motivo || "vigia",
        desenhados: itensVisiveis,
        representacoes: representacoes,
        registrados: estado.anexos.length,
        pendentes: (estado.pendentesVisuais || []).length,
        confiavel: confiavel,
      });
    }

    // Quais registros foram casados nesta leitura: a captura de miniatura
    // consulta esse mapa para não criar um anexo paralelo a um File original.
    composicao.casadosNaLeitura = casados;

    // Miniatura ainda sem registro (e sem captura em curso) é capturada. Um
    // PDF desenhado sem File permanece pendência visível até o prazo.
    for (var i = 0; i < observacoes.length; i++) {
      if (usadas[i]) continue;
      if (observacoes[i].imagem) iniciarCapturaDePreview(observacoes[i]);
    }

    if (removidos || capturados || mudouPendencias || composicao.mudouEstadoAnexo || motivo === "envio") {
      analisar();
    }
  }

  function capturarAnexosExistentes() {
    restaurarDoInput();
    sincronizarComposicao("varredura");
    return estado.anexos.length;
  }

  function avaliarAnexosVisiveis() {
    sincronizarComposicao("envio");
  }

  function vigiarTexto() {
    if (!estado.campo || !monitoramentoAtivo()) return;
    sincronizarComposicao("vigia");
    if (estado.timer) return; // já existe uma análise agendada
    // isConnected também vale para elementos dentro de Shadow DOM.
    if (!estado.campo.isConnected) {
      agendarLocalizacao();
      return;
    }
    if (lerTexto() !== estado.textoAnalisado) agendarAnalise(0);
  }

  function agendarLocalizacao() {
    if (estado.localizarTimer) return;
    estado.localizarTimer = setTimeout(function () {
      estado.localizarTimer = null;
      localizarCampo();
      // O compositor pode ter sido recriado junto com um input de arquivo novo.
      ligarCapturaDeArquivos();
      agendarReconciliacaoDeAnexos();
    }, 120);
  }

  /**
   * Mensagens da própria IA (e o código que elas mostram) não são a caixa de
   * entrada. No ChatGPT os blocos de código da resposta podem ser editáveis,
   * então `div[contenteditable]` sozinho apontava para a mensagem e o aviso
   * aparecia lendo o código devolvido pelo chat.
   */
  var REGIOES_DE_MENSAGEM = [
    "[data-message-author-role]",
    "[data-testid*='conversation-turn']",
    "[data-testid*='code-block']",
    // `article` sozinho é largo demais: algumas telas envolvem o compositor
    // em um article de layout e o campo deixava de ser reconhecido.
    "article[data-message-author-role]",
    "article[data-testid*='conversation' i]",
    "article[class*='message' i]",
    "article[class*='response' i]",
    "pre",
    "code",
    ".markdown",
    "[class*='markdown']",
    ".cm-content",
    ".cm-editor",
  ];

  /**
   * Documentos, artefatos e editores de código abertos na mesma aba também são
   * áreas editáveis. Eles não são o prompt do colaborador: o aviso não deve
   * ler esse conteúdo nem aparecer sobre um "entregável".
   */
  var REGIOES_DE_DOCUMENTO = [
    "[data-testid*='artifact' i]",
    "[data-testid*='canvas' i]",
    "[data-testid*='document' i]",
    "[class*='artifact' i]",
    "[class~='canvas']",
    "[aria-label*='artifact' i]",
    "[aria-label*='artefato' i]",
    ".monaco-editor",
    ".cm-editor",
    ".cm-content",
  ];

  function emRegiaoDeDocumento(elemento) {
    var no = elemento;
    var passos = 0;
    while (no && no.nodeType === 1 && passos < 40) {
      for (var i = 0; i < REGIOES_DE_DOCUMENTO.length; i++) {
        try {
          if (no.matches(REGIOES_DE_DOCUMENTO[i])) return true;
        } catch (erro) {
          /* seletor sem suporte: segue para o próximo */
        }
      }
      no = paiNoDom(no);
      passos++;
    }
    return false;
  }

  function paiNoDom(elemento) {
    if (elemento.parentElement) return elemento.parentElement;
    var raiz = elemento.getRootNode ? elemento.getRootNode() : null;
    return raiz && raiz.host ? raiz.host : null;
  }

  /**
   * Sobe a árvore (inclusive Shadow DOM) e devolve o seletor de "região de
   * mensagem" que casou, ou "". O seletor entra no diagnóstico do console:
   * é o que explica por que um candidato foi descartado.
   */
  function regiaoDeMensagemResponsavel(elemento) {
    var no = elemento;
    var passos = 0;
    while (no && no.nodeType === 1 && passos < 40) {
      for (var i = 0; i < REGIOES_DE_MENSAGEM.length; i++) {
        try {
          if (no.matches(REGIOES_DE_MENSAGEM[i])) return REGIOES_DE_MENSAGEM[i];
        } catch (erro) {
          /* seletor sem suporte: segue para o próximo */
        }
      }
      no = paiNoDom(no);
      passos++;
    }
    return "";
  }

  function emRegiaoDeMensagem(elemento) {
    return regiaoDeMensagemResponsavel(elemento) !== "";
  }

  /** A caixa de entrada precisa aceitar digitação agora. */
  function aceitaDigitacao(elemento) {
    if (!elemento) return false;
    if (elemento.tagName === "TEXTAREA" || elemento.tagName === "INPUT") {
      return !elemento.readOnly && !elemento.disabled;
    }
    // `contenteditable="plaintext-only"` (o compositor do Gemini usa esse
    // modo) não expõe isContentEditable em todas as versões do navegador.
    var atributo = elemento.getAttribute("contenteditable");
    if (atributo !== null && atributo !== "false") return true;
    return elemento.isContentEditable === true;
  }

  /**
   * Nós auxiliares do editor rico, que nunca são a caixa de digitação.
   * O Quill (Gemini) mantém um `.ql-clipboard` contenteditable fora da tela
   * (0×1) dentro do mesmo contêiner: ele herda a visibilidade do ancestral e
   * por isso passava por candidato, mas quem recebe texto é o `.ql-editor`.
   */
  var EDITORES_AUXILIARES = [
    ".ql-clipboard",
    ".ql-hidden",
    ".ProseMirror-gapcursor",
    "[aria-hidden='true'][contenteditable]",
    "[contenteditable][hidden]",
  ];

  function editorAuxiliar(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    for (var i = 0; i < EDITORES_AUXILIARES.length; i++) {
      try {
        if (elemento.matches(EDITORES_AUXILIARES[i])) return true;
        if (typeof elemento.closest === "function" && elemento.closest(EDITORES_AUXILIARES[i])) {
          return true;
        }
      } catch (erro) {
        /* seletor sem suporte */
      }
    }
    return false;
  }

  /**
   * Um campo válido é editável e não pertence a uma mensagem da IA nem a um
   * documento/artefato aberto ao lado do chat.
   *
   * Contêiner de composição reconhecido vence a exclusão de "região de
   * mensagem": no Gemini o editor fica dentro do bloco que envolve a conversa,
   * e o veto por ancestral descartava o `.ql-editor` real (causa do
   * "compositor não encontrado"). Nós auxiliares do editor continuam fora.
   */
  function campoValido(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    if (editorAuxiliar(elemento)) return false;
    if (!emCompositor(elemento) && emRegiaoDeMensagem(elemento)) return false;
    if (emRegiaoDeDocumento(elemento)) return false;
    return aceitaDigitacao(elemento);
  }

  var ROTULO_DE_PROMPT =
    /prompt|mensagem|message|pergunt|ask|digite|escreva|type your|reply|responda|enviar|chat|gemini/i;

  /**
   * Contêineres que identificam a área de composição mesmo quando o botão de
   * envio está desabilitado (prompt vazio) ou o rótulo fica no pai. O Gemini
   * monta o editor dentro de <rich-textarea>; outros chats usam "composer"
   * ou "input-area".
   */
  var REGIOES_DE_COMPOSITOR = [
    "rich-textarea",
    "[class*='composer' i]",
    "[class*='input-area' i]",
    "[class*='inputarea' i]",
    "[class*='input-container' i]",
    "[class*='text-input' i]",
    "[data-testid*='composer' i]",
    "[data-test-id*='composer' i]",
  ];

  function emCompositor(elemento) {
    var no = elemento;
    var passos = 0;
    while (no && no.nodeType === 1 && passos < 8) {
      // O formulário/fieldset que envolve o editor é a própria área de
      // composição (o Claude usa fieldset; outros chats usam form).
      var tag = String(no.tagName || "").toUpperCase();
      if (tag === "FORM" || tag === "FIELDSET") return true;
      for (var i = 0; i < REGIOES_DE_COMPOSITOR.length; i++) {
        try {
          if (no.matches(REGIOES_DE_COMPOSITOR[i])) return true;
        } catch (erro) {
          /* seletor sem suporte: segue para o próximo */
        }
      }
      no = paiNoDom(no);
      passos++;
    }
    return false;
  }

  function rotuloDoCampo(elemento) {
    return [
      elemento.getAttribute("placeholder"),
      elemento.getAttribute("aria-label"),
      elemento.getAttribute("data-placeholder"),
      elemento.getAttribute("title"),
    ]
      .filter(Boolean)
      .join(" ");
  }

  /**
   * O botão de envio continua sendo o sinal mesmo quando está desabilitado: no
   * Gemini (e em outros chats) ele fica desativado enquanto o prompt está
   * vazio, e era isso que fazia a caixa de entrada deixar de ser reconhecida.
   */
  function botaoDeEnvioVisivel(botao) {
    if (!botao) return false;
    var retangulo = botao.getBoundingClientRect();
    if (retangulo.width < 8 || retangulo.height < 8) return false;
    var estilo = window.getComputedStyle(botao);
    if (estilo.display === "none" || estilo.visibility === "hidden") return false;
    if (Number(estilo.opacity) === 0) return false;
    if (botao.getAttribute("aria-hidden") === "true") return false;
    return true;
  }

  /** O compositor do chat fica ao lado do botão que envia a mensagem. */
  function temBotaoDeEnvioPerto(elemento) {
    var no = elemento;
    var passos = 0;
    while (no && no.nodeType === 1 && no !== document.body && passos < 6) {
      var botoes = [];
      try {
        botoes = no.querySelectorAll(
          'button[type="submit"], button[aria-label*="send" i], ' +
            'button[aria-label*="enviar" i], button[data-testid*="send" i], ' +
            'button[title*="send" i], button[title*="enviar" i]',
        );
      } catch (erro) {
        botoes = [];
      }
      for (var i = 0; i < botoes.length; i++) {
        if (botaoDeEnvioVisivel(botoes[i])) return true;
      }
      no = paiNoDom(no);
      passos++;
    }
    return false;
  }

  /**
   * Confirma que a área editável é a caixa de prompt: fica em um formulário,
   * tem rótulo de mensagem ou convive com o botão de envio. Sem esse sinal, o
   * aviso não é montado — documentos, planilhas e editores de código abertos
   * na mesma página ficam de fora.
   */
  function parecePrompt(elemento) {
    if (!elemento) return false;
    if (editorAuxiliar(elemento)) return false;
    if (emRegiaoDeDocumento(elemento)) return false;
    // Campos de busca do menu lateral não são o prompt do chat.
    if (elemento.closest("nav, aside, header, [role='navigation'], [role='search']")) return false;
    if (elemento.closest("form")) return true;
    if (ROTULO_DE_PROMPT.test(rotuloDoCampo(elemento))) return true;
    if (emCompositor(elemento)) {
      // Confirma que é uma caixa larga na área visível da conversa, para não
      // confundir um campo pequeno de outra parte da página com o compositor.
      // A medida vem do contêiner quando o editor vazio está com 0×0.
      var medidas = medidasDoCampo(elemento);
      if (medidas.width >= 180 && medidas.top > 0 && medidas.top < window.innerHeight) {
        return true;
      }
    }
    return temBotaoDeEnvioPerto(elemento);
  }

  /**
   * Medidas do campo, com a caixa do contêiner como reserva. Editores ricos
   * vazios (o compositor do Gemini faz isso) podem medir 0×0 enquanto o
   * tamanho real vem de um ancestral. Sem essa reserva, a posição do aviso e a
   * escolha entre candidatos usariam um retângulo vazio e o campo perderia
   * para qualquer outra área editável da página.
   */
  function medidasDoCampo(elemento) {
    var retangulo = elemento.getBoundingClientRect();
    if (retangulo.width > 0 && retangulo.height > 0) return retangulo;
    var pai = paiNoDom(elemento);
    for (var passos = 0; pai && pai.nodeType === 1 && passos < 8; passos++) {
      var estilo = window.getComputedStyle(pai);
      if (
        estilo.display === "none" ||
        estilo.visibility === "hidden" ||
        Number(estilo.opacity) === 0
      ) {
        break;
      }
      var caixa = pai.getBoundingClientRect();
      if (caixa.width > 0 && caixa.height > 0) return caixa;
      pai = paiNoDom(pai);
    }
    return retangulo;
  }

  function elementoVisivel(elemento) {
    if (!elemento) return false;
    if (elemento.disabled || elemento.getAttribute("aria-hidden") === "true") return false;
    var estilo = window.getComputedStyle(elemento);
    if (estilo.display === "none" || estilo.visibility === "hidden") return false;
    if (Number(estilo.opacity) === 0) return false;
    var retangulo = elemento.getBoundingClientRect();
    if (retangulo.width >= 40 && retangulo.height >= 12) return true;
    // Editores ricos vazios podem ter altura zero enquanto o placeholder é
    // desenhado pelo contêiner (o compositor do Gemini faz isso). Sobe até 8
    // níveis, mas para no primeiro ancestral escondido: um painel fechado não
    // pode fazer um campo invisível passar por visível.
    var pai = paiNoDom(elemento);
    for (var passos = 0; pai && pai.nodeType === 1 && passos < 8; passos++) {
      var estiloPai = window.getComputedStyle(pai);
      if (
        estiloPai.display === "none" ||
        estiloPai.visibility === "hidden" ||
        Number(estiloPai.opacity) === 0
      ) {
        return false;
      }
      var caixa = pai.getBoundingClientRect();
      if (caixa.width >= 40 && caixa.height >= 12) return true;
      pai = paiNoDom(pai);
    }
    return false;
  }

  /**
   * Procura o campo no documento e nas raízes de Shadow DOM abertas já
   * conhecidas. Copilot monta o compositor dentro de web components.
   */
  function consultarCampo(seletor) {
    var encontrados = [];
    var raizes = [document].concat(estado.raizesSombra);
    for (var r = 0; r < raizes.length; r++) {
      var lista;
      try {
        lista = raizes[r].querySelectorAll(seletor);
      } catch (erro) {
        continue;
      }
      for (var i = 0; i < lista.length; i++) encontrados.push(lista[i]);
    }
    return encontrados;
  }

  /**
   * Consulta cada seletor separadamente. O catálogo do painel pode receber um
   * seletor que este navegador não entende; em uma lista única
   * (`a, b, c`) o `querySelectorAll` lança erro e nenhum candidato sobrava,
   * mesmo com os outros seletores corretos.
   */
  function consultarCampos(seletores) {
    var encontrados = [];
    (Array.isArray(seletores) ? seletores : []).forEach(function (seletor) {
      if (!seletor) return;
      consultarCampo(seletor).forEach(function (elemento) {
        if (encontrados.indexOf(elemento) < 0) encontrados.push(elemento);
      });
    });
    return encontrados;
  }

  function coletarRaizesSombra() {
    var raizes = [];
    var fila = [document];
    var passos = 0;
    while (fila.length && passos < 1500) {
      var raiz = fila.shift();
      passos++;
      var elementos;
      try {
        elementos = raiz.querySelectorAll("*");
      } catch (erro) {
        continue;
      }
      for (var i = 0; i < elementos.length; i++) {
        var sombra = elementos[i].shadowRoot;
        if (sombra && raizes.indexOf(sombra) === -1) {
          raizes.push(sombra);
          fila.push(sombra);
        }
      }
    }
    return raizes;
  }

  /**
   * Último recurso quando os seletores do site mudam: usa o elemento que já
   * está com o foco (é onde o colaborador está digitando).
   */
  function campoAtivo() {
    var alvo = document.activeElement;
    var passos = 0;
    while (alvo && alvo.shadowRoot && alvo.shadowRoot.activeElement && passos < 10) {
      alvo = alvo.shadowRoot.activeElement;
      passos++;
    }
    if (!alvo || alvo === document.body || !alvo.matches) return null;
    if (
      alvo.matches('textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"]') &&
      !editorAuxiliar(alvo) &&
      elementoVisivel(alvo) &&
      campoValido(alvo) &&
      parecePrompt(alvo)
    ) {
      return alvo;
    }
    var pai = alvo.closest('[contenteditable]:not([contenteditable="false"]), [role="textbox"]');
    if (pai && elementoVisivel(pai) && campoValido(pai) && parecePrompt(pai)) return pai;
    return null;
  }

  /**
   * Em todo chat o compositor fica no mesmo bloco do botão que envia a
   * mensagem. Localizar esse botão e subir alguns níveis encontra o editor
   * mesmo quando o site troca tags, classes e rótulos — e mesmo quando o editor
   * vazio mede 0×0. É a reserva estrutural para quando o Gemini muda o DOM.
   */
  function campoPertoDoEnvio() {
    var seletores = ((estado.site && estado.site.enviar) || []).concat(ENVIAR_GENERICOS);
    var botoes = consultarCampos(seletores).filter(botaoDeEnvioVisivel);
    for (var b = 0; b < botoes.length; b++) {
      var no = botoes[b];
      for (var passos = 0; no && no.nodeType === 1 && passos < 8; passos++) {
        // No body a busca acharia qualquer campo da página, não o compositor.
        if (no === document.body || no === document.documentElement) break;
        if (emRegiaoDeDocumento(no)) break;
        // Copilot e outros chats montam o compositor dentro de Shadow DOM.
        var raizes = [no];
        if (no.shadowRoot) raizes.push(no.shadowRoot);
        for (var r = 0; r < raizes.length; r++) {
          var editaveis = [];
          try {
            editaveis = raizes[r].querySelectorAll(
              "textarea, [contenteditable]:not([contenteditable='false']), [role='textbox']",
            );
          } catch (erro) {
            editaveis = [];
          }
          for (var i = 0; i < editaveis.length; i++) {
            var candidato = editaveis[i];
            if (!aceitaDigitacao(candidato)) continue;
            // O .ql-clipboard do Quill também é contenteditable e fica no
            // mesmo bloco do botão de envio: nunca é a caixa de digitação.
            if (editorAuxiliar(candidato)) continue;
            if (emRegiaoDeDocumento(candidato)) continue;
            // Quem está no bloco do botão de envio só pode ser o compositor:
            // aceita mesmo quando o editor ainda está com 0×0 e a região em
            // volta o classificaria como mensagem.
            if (!elementoVisivel(candidato) && !elementoVisivel(no)) continue;
            return candidato;
          }
        }
        no = paiNoDom(no);
      }
    }
    return null;
  }

  function textoDoElemento(elemento) {
    if (!elemento) return "";
    if (elemento.tagName === "TEXTAREA" || elemento.tagName === "INPUT") {
      return elemento.value || "";
    }
    // Em editores ricos, innerText pode vir vazio enquanto o nó ainda não foi
    // pintado. textContent preserva o rascunho restaurado pela página.
    var texto = elemento.innerText || "";
    if (texto.trim()) return texto;
    var conteudo = elemento.textContent || "";
    return conteudo.trim() ? conteudo : texto;
  }

  function escolherCampo(candidatos, exigirPrompt) {
    var escolhido = null;
    var melhor = -Infinity;
    for (var i = 0; i < candidatos.length; i++) {
      var elemento = candidatos[i];
      if (!elementoVisivel(elemento)) continue;
      if (!campoValido(elemento)) continue;
      // Em uma varredura genérica só entra quem se comporta como prompt.
      var ehPrompt = parecePrompt(elemento);
      if (exigirPrompt && !ehPrompt) continue;
      // Ao anexar imagem, alguns sites criam um campo de legenda no rodapé.
      // Se escolhêssemos só o candidato mais abaixo, o texto do prompt seria
      // ignorado. Preferimos quem já tem texto e, depois, a maior área visível.
      var retangulo = medidasDoCampo(elemento);
      var area = Math.max(0, retangulo.width) * Math.max(0, retangulo.height);
      var temTexto = textoDoElemento(elemento).trim().length > 0;
      // Um campo fora da janela (oculto em outra área da página) não pode
      // vencer o compositor visível: era o que fazia o aviso aparecer solto
      // no rodapé, longe da caixa de prompt.
      var naJanela = retangulo.bottom > 0 && retangulo.top < window.innerHeight;
      var pontuacao =
        (ehPrompt ? 1e14 : 0) +
        (naJanela ? 1e13 : 0) +
        (temTexto ? 1e12 : 0) +
        // Contêiner de composição reconhecido vence um campo maior em outra
        // área da página (o Gemini desenha o editor dentro de rich-textarea).
        (emCompositor(elemento) ? 1e10 : 0) +
        Math.min(area, 1e9) +
        retangulo.top;
      if (pontuacao > melhor) {
        melhor = pontuacao;
        escolhido = elemento;
      }
    }
    return escolhido;
  }

  // O popup mostra "Campo de entrada não identificado nesta página" quando a
  // IA está autorizada mas o compositor não foi encontrado. A mensagem só é
  // enviada em páginas monitoradas e só quando o estado muda, para não inundar
  // o service worker a cada varredura.
  var ultimoEstadoCampo = null;
  var ultimoEnvioCampo = 0;

  function informarEstadoCampo(encontrado) {
    var site = estado.site;
    if (!site) return;
    // `null` significa "esta IA não está sendo monitorada agora": o popup não
    // pode continuar exibindo um aviso antigo de campo não encontrado.
    var situacao = encontrado === true ? "ok" : encontrado === false ? "sem-campo" : "inativo";
    var chave = String(site.id || site.nome || "") + "|" + situacao;
    var agora = Date.now();
    // Reenvia a mesma situação de tempos em tempos: se uma mensagem se perder
    // (service worker reiniciado, extensão recarregada), o popup não fica
    // preso a um aviso antigo de "campo não identificado".
    if (chave === ultimoEstadoCampo && agora - ultimoEnvioCampo < 10000) return;
    ultimoEstadoCampo = chave;
    ultimoEnvioCampo = agora;
    try {
      chrome.runtime.sendMessage(
        {
          tipo: "ESTADO_CAMPO",
          encontrado: encontrado === true ? true : encontrado === false ? false : null,
          site: site.nome || "",
        },
        function () {
          // Sem destinatário (worker acordando ou extensão recarregada): libera
          // a próxima varredura para tentar de novo.
          if (chrome.runtime.lastError) {
            ultimoEstadoCampo = null;
            ultimoEnvioCampo = 0;
          }
        },
      );
    } catch (erro) {
      ultimoEstadoCampo = null;
      ultimoEnvioCampo = 0;
    }
  }

  /**
   * Deixa no console da página o que a varredura viu quando o compositor não
   * foi encontrado. Sem isso, um site que muda o DOM de novo fica sem pista.
   */
  var diagnosticoCampoEm = 0;

  function diagnosticarCampoAusente() {
    var agora = Date.now();
    if (agora - diagnosticoCampoEm < 30000) return;
    diagnosticoCampoEm = agora;
    try {
      var editaveis = consultarCampo(
        "textarea, [contenteditable]:not([contenteditable='false']), [role='textbox']",
      );
      // Cada área editável entra no log com o motivo exato da recusa: é o que
      // permite corrigir o seletor quando o site muda o DOM de novo.
      var detalhes = editaveis.slice(0, 5).map(function (elemento) {
        var medidas = elemento.getBoundingClientRect();
        var motivos = [];
        if (!aceitaDigitacao(elemento)) motivos.push("não aceita digitação");
        if (editorAuxiliar(elemento)) motivos.push("nó auxiliar do editor");
        if (!elementoVisivel(elemento)) motivos.push("invisível");
        // O seletor que casou vai no log: sem ele, só restava adivinhar qual
        // ancestral derrubou o candidato.
        var regiaoMensagem = regiaoDeMensagemResponsavel(elemento);
        if (regiaoMensagem && !emCompositor(elemento)) {
          motivos.push("região de mensagem: " + regiaoMensagem);
        }
        if (emRegiaoDeDocumento(elemento)) motivos.push("região de documento");
        if (!parecePrompt(elemento)) motivos.push("sem sinal de prompt");
        var classes =
          typeof elemento.className === "string"
            ? elemento.className.trim().split(/\s+/).filter(Boolean).slice(0, 3)
            : [];
        return (
          "<" +
          String(elemento.tagName || "").toLowerCase() +
          (elemento.id ? "#" + elemento.id : "") +
          (classes.length ? "." + classes.join(".") : "") +
          " " +
          Math.round(medidas.width) +
          "×" +
          Math.round(medidas.height) +
          "@" +
          Math.round(medidas.top) +
          (motivos.length ? " [" + motivos.join(", ") + "]" : " [ok]")
        );
      });
      console.info(
        "[Sentinela] compositor não encontrado em " +
          hostNormalizado() +
          " (" +
          editaveis.length +
          " áreas editáveis: " +
          (detalhes.join(" | ") || "nenhuma") +
          ").",
      );
    } catch (erro) {
      /* console indisponível */
    }
  }

  function localizarCampo() {
    if (!estado.site || !monitoramentoAtivo()) {
      // IA desativada pela política do painel: limpa a última leitura para o
      // popup não exibir "campo não identificado" em uma página sem aviso.
      estado.campo = null;
      informarEstadoCampo(null);
      esconderInterface();
      return;
    }

    // Nova conversa (SPA muda a URL sem recarregar): o texto e os anexos da
    // conversa anterior não valem mais. A troca de nó do compositor, sozinha,
    // não limpa os anexos — é o que permite analisar texto + imagem juntos.
    if (estado.urlAtual !== location.href) {
      estado.urlAtual = location.href;
      reiniciarPorNavegacao();
      estado.colagem = null;
      estado.colagemEm = null;
      estado.snapshotPendente = null;
      estado.textoAnalisado = "";
      estado.pendentesVisuais = [];
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      estado.bannerOculto = false;
      if (estado.modalAberto) fecharModal();
      renderizarBanner();
    }

    // Novos inputs de arquivo (inclusive em Shadow DOM) podem nascer depois do
    // carregamento; a varredura leve roda junto com o localizador.
    ligarCapturaDeArquivos();

    var escolhido = escolherCampo(consultarCampos(estado.site.campos));

    if (!escolhido) {
      // Nada no documento: varre as raízes de Shadow DOM (no máximo a cada 2 s).
      var agora = Date.now();
      if (agora - estado.varreduraEm > 2000) {
        estado.varreduraEm = agora;
        var raizes = coletarRaizesSombra();
        if (raizes.length !== estado.raizesSombra.length) {
          estado.raizesSombra = raizes;
          escolhido = escolherCampo(consultarCampos(estado.site.campos));
        }
      }
    }

    // Reserva estrutural: o editor fica ao lado do botão que envia. Funciona
    // com qualquer classe/tag e com editor vazio de altura zero.
    var porBotaoDeEnvio = false;
    if (!escolhido) {
      escolhido = campoPertoDoEnvio();
      porBotaoDeEnvio = Boolean(escolhido);
    }

    // Se o site mudou os seletores, ainda encontra o editor visível pelo
    // próprio papel do elemento — inclusive um rascunho que não está focado.
    if (!escolhido) {
      var genericos = consultarCampo(
        "textarea, [contenteditable]:not([contenteditable='false']), [role='textbox']",
      );
      escolhido = escolherCampo(genericos, true);
      if (!escolhido) {
        // Sem nenhum sinal de compositor, aceita apenas quando existe uma
        // única área editável na página: aí ela só pode ser o prompt.
        // Gemini às vezes deixa mais de uma área editável (por exemplo um
        // rascunho oculto em um menu). Entre os válidos, prefere quem está na
        // região do compositor e mais abaixo na janela, onde fica o prompt da
        // conversa.
        var validos = genericos.filter(function (elemento) {
          return elementoVisivel(elemento) && campoValido(elemento);
        });
        var melhorPeso = -Infinity;
        validos.forEach(function (elemento) {
          var medidas = medidasDoCampo(elemento);
          var peso =
            (emCompositor(elemento) ? 1e6 : 0) +
            (medidas.top > window.innerHeight * 0.4 ? 1e5 : 0) +
            Math.max(0, medidas.width) * Math.max(0, medidas.height) +
            medidas.top;
          if (peso > melhorPeso) {
            melhorPeso = peso;
            escolhido = elemento;
          }
        });
      }
    }
    if (!escolhido) escolhido = campoAtivo();

    // O candidato do botão de envio já foi validado por posição no compositor:
    // não passa de novo pelo filtro que exige o rótulo/perto do envio.
    if (!porBotaoDeEnvio && escolhido && !campoValido(escolhido)) escolhido = null;

    if (!escolhido) {
      // ChatGPT, Gemini e Claude recriam o compositor ao anexar um arquivo.
      // Durante essa troca o campo some por alguns quadros: declarar ausência
      // na primeira leitura escondia o aviso e o fazia reaparecer com o mesmo
      // arquivo ainda anexado. Só perde o campo depois de leituras seguidas
      // (o vigia de 1,5 s garante o espaçamento).
      if (!estado.campo) {
        informarEstadoCampo(false);
        diagnosticarCampoAusente();
        agendarPosicao();
        return;
      }
      if (!estado.campoAusenteDesde) estado.campoAusenteDesde = Date.now();
      if (Date.now() - estado.campoAusenteDesde < PRAZO_CAMPO_AUSENTE) {
        agendarPosicao();
        return;
      }
      estado.campo = null;
      estado.campoAusenteDesde = 0;
      informarEstadoCampo(false);
      diagnosticarCampoAusente();
      agendarPosicao();
      return;
    }
    estado.campoAusenteDesde = 0;
    // O compositor muda de altura sozinho (chips, quebras de linha, anexos).
    observarTamanhoDoCompositor();

    if (escolhido !== estado.campo) {
      var trocou = estado.campo !== null;
      estado.campo = escolhido;
      informarEstadoCampo(true);
      // O compositor pode já conter um print/PDF restaurado pela própria IA.
      capturarAnexosExistentes();
      if (trocou) {
        // O compositor troca de nó quando uma imagem é anexada. Os anexos já
        // analisados continuam valendo; antes, esta linha os apagava e o texto
        // ficava sem a imagem (ou a imagem sem o texto).
        estado.colagem = null;
        estado.snapshotPendente = null;
        estado.bannerOculto = false;
      }
      var texto = lerTexto();
      if (texto.trim() || estado.anexos.length) {
        agendarAnalise(0);
      } else {
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
        estado.textoAnalisado = "";
        estado.bannerOculto = false;
        renderizarBanner();
      }
    }
    agendarPosicao();
  }

  function ehCampo(alvo) {
    if (!alvo || !estado.campo) return false;
    return alvo === estado.campo || estado.campo.contains(alvo);
  }

  /** Usa composedPath: eventos de dentro de Shadow DOM são retargetizados. */
  function caminhoTemCampo(evento) {
    if (!estado.campo) return false;
    var caminho =
      evento && typeof evento.composedPath === "function" ? evento.composedPath() : null;
    if (!caminho || caminho.length === 0) return ehCampo(evento ? evento.target : null);
    for (var i = 0; i < caminho.length; i++) {
      var no = caminho[i];
      if (no === estado.campo) return true;
      // Alvo dentro do campo (um <span> do contenteditable, por exemplo).
      // Não use o inverso: body/document também "contêm" o campo.
      if (no && no.nodeType === 1 && estado.campo.contains(no)) return true;
    }
    return false;
  }

  function caminhoNaRegiaoDoCampo(evento) {
    if (ehCampo(evento ? evento.target : null)) return true;
    if (!estado.campo) return false;
    // Aceita qualquer alvo dentro da região de composição que contém o campo
    // (não só o editor ou o pai imediato). Gemini cola/solta sobre o bloco
    // `.text-input-field`, que é avô do editor; o arquivo era ignorado e só a
    // miniatura sobrava como "anexo sem nome".
    var detalhe = regiaoDoCompositorDetalhada();
    var regiao = detalhe && detalhe.regiao ? detalhe.regiao : null;
    var alvo = evento ? evento.target : null;
    if (regiao && alvo && alvo.nodeType === 1 && contemElemento(regiao, alvo)) return true;
    var caminho =
      evento && typeof evento.composedPath === "function"
        ? evento.composedPath()
        : [alvo];
    for (var i = 0; i < caminho.length; i++) {
      if (caminho[i] === estado.campo || (regiao && caminho[i] === regiao)) return true;
    }
    return false;
  }

  function lerTexto() {
    // Sem campo (ou com o campo fora do documento durante uma re-criação do
    // compositor) o texto conhecido é o último lido da composição. Devolver
    // "" aqui apagava os riscos do texto e pintava "sem detecção" por um
    // instante, sem que o colaborador tivesse apagado nada.
    if (!estado.campo || !estado.campo.isConnected) return estado.textoAnalisado || "";
    return textoDoElemento(estado.campo);
  }

  // -------------------------------------------------------------------------
  // Análise local
  // -------------------------------------------------------------------------

  function agendarAnalise(atraso) {
    estado.bannerOculto = false;
    estado.analisando = true;
    var agora = Date.now();
    if (!estado.analisePedidaEm) estado.analisePedidaEm = agora;
    var demora = typeof atraso === "number" ? atraso : DEBOUNCE;
    // Eventos sucessivos não podem adiar a análise para sempre: depois de
    // 1,2 s com pedidos pendentes, a análise roda na próxima oportunidade.
    if (demora > 0 && agora - estado.analisePedidaEm >= 1200) demora = 0;
    clearTimeout(estado.timer);
    estado.timer = setTimeout(function () {
      estado.timer = null;
      analisar();
    }, demora);
  }

  /**
   * Se o campo ficou vazio, os riscos do prompt anterior não podem continuar
   * no aviso. Anexos novos (criados depois do esvaziamento) são preservados.
   * O pequeno atraso evita apagar um anexo no instante em que o site move o
   * foco entre o compositor e o seletor de arquivo.
   */
  /**
   * O campo ficou vazio: o site pode não disparar evento nenhum ao limpar o
   * editor depois do envio. Reavalia sem tocar nos anexos — quem decide se um
   * anexo continua no aviso é a presença dele no compositor.
   */
  function agendarLimpezaDePromptVazio() {
    clearTimeout(estado.limpandoPrompt);
    estado.limpandoPrompt = null;
    // Compositor recriado: não há como afirmar que o prompt foi esvaziado.
    if (!estado.campo || !estado.campo.isConnected) return;
    if (lerTexto().trim()) return;
    estado.limpandoPrompt = setTimeout(function () {
      estado.limpandoPrompt = null;
      if (estado.encerrado || lerTexto().trim()) return;
      estado.colagem = null;
      estado.colagemEm = null;
      estado.textoAnalisado = "";
      analisar();
    }, 700);
  }

  var ultimaMetricaTexto = "";

  /**
   * Métricas técnicas da análise de texto, sem registrar o conteúdo.
   * A análise é feita em passada única sobre o texto integral extraído do
   * compositor: não há corte, então nenhuma correspondência se perde entre
   * blocos e nenhuma ocorrência é contada duas vezes.
   */
  function registrarMetricaDeTexto(texto, inicio, motivoFalha) {
    var recebidos = texto ? texto.length : 0;
    var analisados = recebidos;
    var chave = [
      recebidos,
      estado.analise ? estado.analise.nivel : "",
      estado.analise ? estado.analise.deteccoes.length : 0,
      motivoFalha || "",
    ].join("|");
    if (chave === ultimaMetricaTexto) return;
    ultimaMetricaTexto = chave;
    registrarDiagnostico("TEXTO_ANALISE", {
      caracteresRecebidos: recebidos,
      caracteresAnalisados: analisados,
      blocos: 1,
      duracaoMs: Math.max(0, Date.now() - inicio),
      estado: motivoFalha ? "falha" : "concluida",
      motivo: motivoFalha || "passada única sobre o texto integral",
    });
  }

  function analisar() {
    if (estado.encerrado) return;
    clearTimeout(estado.timer);
    estado.timer = null;
    estado.analisePedidaEm = 0;
    estado.analisando = false;
    var inicioAnalise = Date.now();

    if (!monitoramentoAtivo()) {
      esconderInterface();
      return;
    }

    var texto = lerTexto();
    // Depois de um envio aceito, o site pode demorar alguns instantes para
    // limpar o editor. O mesmo texto não deve gerar um segundo aviso.
    if (
      estado.textoIgnorado &&
      texto === estado.textoIgnorado &&
      Date.now() < estado.ignorarTextoAte
    ) {
      return;
    }
    if (texto !== estado.textoIgnorado) {
      estado.textoIgnorado = "";
      estado.ignorarTextoAte = 0;
    }
    if (texto.trim()) {
      clearTimeout(estado.limpandoPrompt);
      estado.limpandoPrompt = null;
    } else {
      agendarLimpezaDePromptVazio();
    }
    estado.textoAnalisado = texto;
    var engine = motor();

    // Colagem: a marca vale por 2 s depois do evento paste e serve apenas para
    // a ORIGEM do alerta (auditoria). Ela não gera risco por si só: o texto
    // colado passa pelas mesmas regras do texto digitado, sem classificação
    // própria por tamanho.
    if (estado.colagemEm && Date.now() - estado.colagemEm > 2000) estado.colagemEm = null;
    if (estado.colagemEm) {
      estado.colagem = {
        preview: texto.slice(0, 60),
        tamanho: texto.length,
        em: Date.now(),
      };
      estado.colagemEm = null;
      estado.bannerOculto = false;
      estado.assinaturaBanner = "";
    }

    if (estado.colagem && texto.indexOf(estado.colagem.preview) === -1) {
      estado.colagem = null;
    }

    // Item provisório (colagem/arraste) ainda não é composição: enquanto a
    // ferramenta não o desenhar, ele não entra no risco nem na contagem.
    var anexosNaComposicao = estado.anexos.filter(function (anexo) {
      return !anexo.provisorio;
    });
    // Colagem/arraste ainda não é composição, mas é uma operação pendente de
    // verdade: enquanto a ferramenta não desenha o chip, o aviso precisa dizer
    // "analisando", nunca "nenhuma detecção".
    var provisorios = estado.anexos.filter(function (anexo) {
      return anexo.provisorio && anexo.status !== "erro";
    });

    if (
      !texto.trim() &&
      anexosNaComposicao.length === 0 &&
      provisorios.length === 0 &&
      !estado.anexoNaoVerificado &&
      !estado.anexosPendentesDesde
    ) {
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      estado.colagem = null;
      estado.snapshotPendente = null;
      if (estado.modalAberto) fecharModal();
      renderizarBanner();
      agendarPosicao();
      return;
    }

    // Texto + imagem/PDF em uma única análise. A função mescla as detecções,
    // então nunca há um caminho que analise só a imagem.
    var falhaNoTexto = "";
    if (engine && typeof engine.analisarConteudo === "function") {
      try {
        estado.analise = engine.analisarConteudo(
          texto,
          anexosNaComposicao,
          estado.config.regras || []
        );
      } catch (erro) {
        console.warn("[Sentinela] falha ao analisar conteúdo:", erro);
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
        falhaNoTexto = "falha no motor local";
      }
    } else {
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      if (texto.trim()) falhaNoTexto = "motor local indisponível";
    }

    // Separa "analisado sem detecções" de "não foi possível analisar": o
    // aviso não pode tratar as duas coisas como o mesmo resultado.
    var naoVerificados = 0;
    var pendentes = provisorios.length;
    var regrasAntigas = 0;
    anexosNaComposicao.forEach(function (anexo) {
      if (anexo.regrasDesatualizadas) regrasAntigas++;
      if (anexo.status === "erro" || anexo.status === "vazio" || anexo.regrasDesatualizadas) {
        naoVerificados++;
      } else if (anexo.status === "lendo" || anexo.status === "analisando") {
        pendentes++;
      }
    });
    // Anexo desenhado no compositor sem bytes capturados: pendência enquanto
    // se espera a leitura; falha definitiva (com causa) ou prazo esgotado vira
    // não verificado — um por arquivo, com o motivo técnico no diagnóstico.
    var pendentesVisuais = estado.pendentesVisuais || [];
    var pendentesComFalha = pendentesVisuais.filter(function (pendente) {
      return Boolean(pendente.falha && pendente.falha.definitiva);
    }).length;
    var pendentesSemFalha = pendentesVisuais.length - pendentesComFalha;
    naoVerificados += pendentesComFalha;
    if (estado.anexoNaoVerificado) {
      naoVerificados += pendentesSemFalha;
    } else {
      pendentes += pendentesSemFalha;
    }
    estado.analise.naoVerificados = naoVerificados;
    estado.analise.pendentes = pendentes;
    estado.analise.regrasAntigas = regrasAntigas;
    if (falhaNoTexto) estado.analise.textoNaoVerificado = true;
    registrarMetricaDeTexto(texto, inicioAnalise, falhaNoTexto);

    // Se o conteúdo mudou com o modal aberto, o aviso antigo não serve mais:
    // fecha e volta a avaliar no próximo envio.
    if (estado.modalAberto && estado.snapshotPendente) {
      var atual = criarSnapshot(estado.analise);
      if (atual.assinatura !== estado.snapshotPendente.assinatura) {
        estado.snapshotPendente = null;
        fecharModal();
      }
    }

    renderizarBanner();
    agendarPosicao();
  }

  function analisarAgora() {
    clearTimeout(estado.timer);
    analisar();
    return estado.analise;
  }

  // -------------------------------------------------------------------------
  // Interface em Shadow DOM
  // -------------------------------------------------------------------------

  var ESTILOS = [
    ":host{all:initial;position:fixed;z-index:2147483647;display:none;pointer-events:none;",
    "font-size:13px;line-height:1.5;color:#1b1b1a;text-align:left;}",
    "*,*::before,*::after{box-sizing:border-box;font-family:Inter,-apple-system,'Segoe UI',Roboto,sans-serif;}",
    ".painel{position:relative;pointer-events:auto;background:rgba(253,253,251,.82);",
    "backdrop-filter:blur(20px) saturate(1.35);-webkit-backdrop-filter:blur(20px) saturate(1.35);",
    "border:1px solid rgba(27,27,26,.14);border-radius:14px;color:#1b1b1a;",
    "box-shadow:0 18px 44px rgba(16,16,15,.16),0 2px 8px rgba(16,16,15,.06);",
    "overflow:hidden;animation:sentinela-entra .24s cubic-bezier(.22,1,.36,1);}",
    ".painel.saindo{animation:sentinela-sai .16s ease forwards;pointer-events:none;}",
    ".painel::before{content:'';position:absolute;left:0;top:0;bottom:0;width:3px;background:#8a8a84;}",
    ".painel.risco-baixo::before{background:#16a34a;}",
    ".painel.risco-medio::before{background:#f59e0b;}",
    ".painel.risco-alto::before{background:#dc2626;}",
    ".painel.risco-baixo{background:color-mix(in srgb,#16a34a 6%,rgba(253,253,251,.82));}",
    ".painel.risco-medio{background:color-mix(in srgb,#f59e0b 6%,rgba(253,253,251,.82));}",
    ".painel.risco-alto{background:color-mix(in srgb,#dc2626 6%,rgba(253,253,251,.82));}",
    ".conteudo{padding:12px 15px 11px 17px;display:flex;flex-direction:column;gap:8px;}",
    ".cabecalho{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-right:14px;}",
    ".nivel{font-size:10px;letter-spacing:.16em;text-transform:uppercase;font-weight:600;",
    "display:flex;align-items:center;gap:6px;}",
    ".risco-baixo .nivel{color:#16a34a;}.risco-medio .nivel{color:#f59e0b;}.risco-alto .nivel{color:#dc2626;}",
    ".marca-aviso{width:16px;height:16px;display:block;flex:0 0 auto;}",
    ".contagem{font-size:10px;color:#8a8a84;letter-spacing:.04em;}",
    ".tipos{display:flex;flex-wrap:wrap;gap:5px;list-style:none;margin:0;padding:0;}",
    ".tipos li{display:inline-flex;align-items:center;gap:5px;border:1px solid rgba(27,27,26,.12);",
    "border-radius:5px;padding:2px 6px;font-size:10px;line-height:16px;color:#2a2a28;",
    "background:rgba(255,255,255,.6);}",
    ".tipos .area{color:#8a8a84;}",
    ".tipos .valor{width:5px;height:5px;border-radius:50%;background:#8a8a84;}",
    ".tipos .valor.medio{background:#f59e0b;}.tipos .valor.alto{background:#dc2626;}",
    ".mensagem{margin:0;font-size:11px;line-height:17px;color:#55554f;}",
    ".anexos{display:flex;flex-wrap:wrap;gap:5px;list-style:none;margin:0;padding:0;}",
    ".anexo{display:inline-flex;align-items:center;gap:5px;border:1px dashed rgba(27,27,26,.2);",
    "border-radius:5px;padding:2px 5px 2px 6px;font-size:10px;line-height:16px;color:#55554f;",
    "background:rgba(255,255,255,.42);max-width:100%;}",
    ".anexo b{font-weight:600;color:#2a2a28;}.anexo .estado{color:#8a8a84;}",
    ".anexo.erro{border-color:rgba(220,38,38,.35);color:#dc2626;}",
    ".anexo button{appearance:none;border:0;background:transparent;color:#a09f98;font-size:12px;",
    "line-height:1;padding:0 1px;cursor:pointer;}.anexo button:hover{color:#1b1b1a;}",
    ".fechar{position:absolute;top:6px;right:6px;border:0;background:transparent;color:#a09f98;",
    "font-size:14px;line-height:1;padding:5px;cursor:pointer;border-radius:6px;",
    "transition:background .15s ease,color .15s ease;}",
    ".fechar:hover{color:#1b1b1a;background:rgba(27,27,26,.06);}",
    ".overlay{position:fixed;inset:0;background:rgba(16,16,15,.3);",
    "backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);display:flex;",
    "align-items:center;justify-content:center;padding:20px;z-index:2;pointer-events:auto;",
    "animation:sentinela-overlay .2s ease;}",
    ".overlay[hidden]{display:none;}",
    ".modal{width:440px;max-width:100%;max-height:86vh;overflow-y:auto;",
    "background:rgba(253,253,251,.95);backdrop-filter:blur(24px);",
    "-webkit-backdrop-filter:blur(24px);border:1px solid rgba(27,27,26,.14);",
    "border-radius:16px;padding:24px;box-shadow:0 30px 80px rgba(10,10,10,.26);",
    "animation:sentinela-modal .28s cubic-bezier(.22,1,.36,1);}",
    ".modal .rotulo{font-size:9px;letter-spacing:.2em;text-transform:uppercase;color:#8a8a84;margin:0 0 8px;}",
    ".modal h2{font-family:Georgia,'Times New Roman',serif;font-weight:400;font-size:25px;",
    "line-height:1.12;margin:0 0 8px;color:#141413;letter-spacing:-.01em;}",
    ".modal p{font-size:12px;line-height:19px;color:#55554f;margin:0 0 12px;}",
    ".modal ul{list-style:none;margin:0 0 12px;padding:0;border-top:1px solid rgba(27,27,26,.1);}",
    ".modal li{display:flex;justify-content:space-between;gap:10px;padding:7px 0;",
    "border-bottom:1px solid rgba(27,27,26,.1);font-size:12px;color:#262624;}",
    ".modal li span{color:#8a8a84;font-size:10px;letter-spacing:.04em;}",
    ".acoes{display:flex;justify-content:flex-end;gap:8px;border-top:1px solid rgba(27,27,26,.1);",
    "padding-top:14px;}",
    "button.acao{appearance:none;border:1px solid rgba(27,27,26,.2);background:rgba(255,255,255,.8);",
    "color:#1b1b1a;font-size:11px;padding:8px 12px;border-radius:8px;cursor:pointer;",
    "letter-spacing:.02em;transition:border-color .15s ease,background .15s ease,transform .15s ease;}",
    "button.acao:hover{border-color:rgba(27,27,26,.45);background:#fff;}",
    "button.acao:active{transform:translateY(1px);}",
    "button.acao.primario{background:#171716;border-color:#171716;color:#fdfdfb;}",
    "button.acao.primario:hover{background:#2a2823;border-color:#2a2823;color:#fdfdfb;}",
    ":host([data-tema=\"escuro\"]){color:#ece9e2;}",
    ":host([data-tema=\"escuro\"]) .painel{background:rgba(32,31,29,.88);color:#ece9e2;",
    "border-color:rgba(236,233,226,.14);box-shadow:0 18px 44px rgba(0,0,0,.42),0 2px 8px rgba(0,0,0,.2);}",
    ":host([data-tema=\"escuro\"]) .painel.risco-baixo{background:color-mix(in srgb,#16a34a 10%,rgba(32,31,29,.88));}",
    ":host([data-tema=\"escuro\"]) .painel.risco-medio{background:color-mix(in srgb,#f59e0b 10%,rgba(32,31,29,.88));}",
    ":host([data-tema=\"escuro\"]) .painel.risco-alto{background:color-mix(in srgb,#dc2626 10%,rgba(32,31,29,.88));}",
    ":host([data-tema=\"escuro\"]) .contagem{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .tipos li{border-color:rgba(236,233,226,.14);color:#dedad2;",
    "background:rgba(255,255,255,.05);}",
    ":host([data-tema=\"escuro\"]) .tipos .area{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .mensagem{color:#b9b4a9;}",
    ":host([data-tema=\"escuro\"]) .anexo{border-color:rgba(236,233,226,.2);color:#b9b4a9;",
    "background:rgba(255,255,255,.04);}",
    ":host([data-tema=\"escuro\"]) .anexo b{color:#ece9e2;}",
    ":host([data-tema=\"escuro\"]) .anexo .estado{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .anexo button{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .anexo button:hover{color:#fff;}",
    ":host([data-tema=\"escuro\"]) .anexo.erro{border-color:rgba(248,113,113,.5);color:#f87171;}",
    ":host([data-tema=\"escuro\"]) .fechar{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .fechar:hover{color:#ece9e2;background:rgba(255,255,255,.08);}",
    ":host([data-tema=\"escuro\"]) .overlay{background:rgba(0,0,0,.55);}",
    ":host([data-tema=\"escuro\"]) .modal{background:rgba(32,31,29,.97);",
    "border-color:rgba(236,233,226,.14);box-shadow:0 30px 80px rgba(0,0,0,.55);}",
    ":host([data-tema=\"escuro\"]) .modal .rotulo{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .modal h2{color:#f4f1e9;}",
    ":host([data-tema=\"escuro\"]) .modal p{color:#b9b4a9;}",
    ":host([data-tema=\"escuro\"]) .modal ul{border-top-color:rgba(236,233,226,.12);}",
    ":host([data-tema=\"escuro\"]) .modal li{border-bottom-color:rgba(236,233,226,.12);color:#ece9e2;}",
    ":host([data-tema=\"escuro\"]) .modal li span{color:#9a958a;}",
    ":host([data-tema=\"escuro\"]) .acoes{border-top-color:rgba(236,233,226,.12);}",
    ":host([data-tema=\"escuro\"]) button.acao{background:rgba(255,255,255,.06);",
    "border-color:rgba(236,233,226,.2);color:#ece9e2;}",
    ":host([data-tema=\"escuro\"]) button.acao:hover{background:rgba(255,255,255,.1);",
    "border-color:rgba(236,233,226,.45);}",
    ":host([data-tema=\"escuro\"]) button.acao.primario{background:#ece9e2;",
    "border-color:#ece9e2;color:#1a1917;}",
    ":host([data-tema=\"escuro\"]) button.acao.primario:hover{background:#f5f2ea;color:#1a1917;}",
    "@keyframes sentinela-entra{from{opacity:0;transform:translateY(8px) scale(.985);}",
    "to{opacity:1;transform:none;}}",
    "@keyframes sentinela-sai{from{opacity:1;transform:none;}",
    "to{opacity:0;transform:translateY(6px) scale(.99);}}",
    "@keyframes sentinela-overlay{from{opacity:0;}to{opacity:1;}}",
    "@keyframes sentinela-modal{from{opacity:0;transform:translateY(10px) scale(.975);}",
    "to{opacity:1;transform:none;}}",
    // 5.0 — superfícies, semântica de risco e acessibilidade.
    ".painel{background:rgba(255,255,252,.90);border-color:#dce4e0;border-radius:12px;",
    "backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);",
    "box-shadow:0 14px 36px rgba(10,25,20,.14),0 2px 8px rgba(10,25,20,.05);}",
    ".painel::before{width:4px;background:#8a9691;}",
    ".painel.sem-deteccao{background:color-mix(in srgb,#01986d 5%,rgba(255,255,255,.90));border-color:#cfe6dd;}",
    ".painel.sem-deteccao::before{background:#01986d;}",
    ".painel.risco-baixo{background:color-mix(in srgb,#01986d 6%,rgba(255,255,255,.90));border-color:#cfe6dd;}",
    ".painel.risco-baixo::before{background:#01986d;}",
    ".painel.risco-medio{background:color-mix(in srgb,#e5a13d 7%,rgba(255,255,255,.90));border-color:#ead7b7;}",
    ".painel.risco-medio::before{background:#e5a13d;}",
    ".painel.risco-alto{background:color-mix(in srgb,#d94b58 6%,rgba(255,255,255,.90));border-color:#eccbd0;}",
    ".painel.risco-alto::before{background:#d94b58;}",
    ".conteudo{padding:13px 44px 12px 17px;gap:9px;}",
    ".nivel{font-size:10px;letter-spacing:.13em;gap:7px;}",
    ".risco-baixo .nivel,.sem-deteccao .nivel{color:#086b55;}",
    ".risco-medio .nivel{color:#8a5a12;}",
    ".risco-alto .nivel{color:#c33d4b;}",
    ".marca-aviso{width:18px;height:18px;}",
    ".contagem{font-size:10px;color:#6e7b76;}",
    ".tipos{gap:6px;}",
    ".tipos li{border-color:#dce4e0;border-radius:6px;background:rgba(255,255,255,.72);color:#16201d;}",
    ".tipos .area{color:#6e7b76;}",
    ".mais-deteccoes{align-self:flex-start;appearance:none;border:0;background:transparent;",
    "color:#086b55;font:inherit;font-size:10.5px;font-weight:600;padding:2px 0;cursor:pointer;",
    "text-decoration:underline;text-underline-offset:2px;}",
    ".mais-deteccoes:focus-visible{outline:2px solid #01986d;outline-offset:2px;border-radius:3px;}",
    ".tipos .valor{width:6px;height:6px;background:#01986d;}",
    ".tipos .valor.medio{background:#e5a13d;}",
    ".tipos .valor.alto{background:#d94b58;}",
    ".mensagem{font-size:11.5px;line-height:1.55;color:#4d5a55;}",
    ".fechar{top:5px;right:5px;width:30px;height:30px;display:inline-flex;align-items:center;",
    "justify-content:center;padding:0;color:#6e7b76;}",
    ".fechar:hover,.fechar:focus-visible{color:#16201d;background:rgba(1,152,109,.1);outline:2px solid #01986d;outline-offset:1px;}",
    "button.acao{border-radius:7px;min-height:34px;}",
    "button.acao.primario{background:#017f5b;border-color:#017f5b;color:#fff;}",
    "button.acao.primario:hover{background:#016a4c;border-color:#016a4c;}",
    ":host([data-tema=\"escuro\"]) .painel{background:rgba(14,18,17,.98);border-color:#1c2321;",
    "box-shadow:0 18px 44px rgba(0,0,0,.5),0 2px 8px rgba(0,0,0,.24);}",
    ":host([data-tema=\"escuro\"]) .painel.sem-deteccao{background:color-mix(in srgb,#20c99d 8%,#0e1211);border-color:#1f4437;}",
    ":host([data-tema=\"escuro\"]) .painel.risco-baixo{background:color-mix(in srgb,#20c99d 8%,#0e1211);border-color:#1f4437;}",
    ":host([data-tema=\"escuro\"]) .painel.risco-medio{background:color-mix(in srgb,#e5a13d 9%,#0e1211);border-color:#40331f;}",
    ":host([data-tema=\"escuro\"]) .painel.risco-alto{background:color-mix(in srgb,#d94b58 9%,#0e1211);border-color:#4a2429;}",
    ":host([data-tema=\"escuro\"]) .nivel{filter:none;}",
    ":host([data-tema=\"escuro\"]) .risco-baixo .nivel,",
    ":host([data-tema=\"escuro\"]) .sem-deteccao .nivel{color:#20c99d;}",
    ":host([data-tema=\"escuro\"]) .risco-medio .nivel{color:#f0c07a;}",
    ":host([data-tema=\"escuro\"]) .risco-alto .nivel{color:#f4646f;}",
    ":host([data-tema=\"escuro\"]) .contagem{color:#b4afa6;}",
    ":host([data-tema=\"escuro\"]) .mensagem{color:#cfd8d3;}",
    ":host([data-tema=\"escuro\"]) .tipos li{background:rgba(255,255,255,.055);border-color:#1c2321;color:#f0f5f2;}",
    ":host([data-tema=\"escuro\"]) .tipos .area{color:#b4afa6;}",
    ":host([data-tema=\"escuro\"]) .mais-deteccoes{color:#20c99d;}",
    ":host([data-tema=\"escuro\"]) .fechar{color:#b4afa6;}",
    ":host([data-tema=\"escuro\"]) button.acao.primario{background:#20c99d;border-color:#20c99d;color:#10201b;}",
    ":host([data-tema=\"escuro\"]) button.acao.primario:hover{background:#4bd6b2;border-color:#4bd6b2;color:#10201b;}",
    ".modal{background:rgba(255,255,252,.98);border-color:#dce4e0;border-radius:12px;}",
    ".modal h2{color:#16201d;}",
    ".modal p{color:#4d5a55;}",
    ":host([data-tema=\"escuro\"]) .modal{background:#0e1211;border-color:#1c2321;color:#f0f5f2;}",
    ":host([data-tema=\"escuro\"]) .modal h2{color:#f0f5f2;}",
    ":host([data-tema=\"escuro\"]) .modal p,",
    ":host([data-tema=\"escuro\"]) .modal li{color:#cfd8d3;}",
    // Aviso discreto de orientação (envio manual) — fora do fluxo do banner.
    ".aviso-envio{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);",
    "z-index:2147483647;pointer-events:auto;display:flex;align-items:flex-start;gap:10px;",
    "max-width:min(420px,calc(100vw - 24px));padding:11px 12px 11px 14px;",
    "background:rgba(253,253,251,.97);border:1px solid rgba(27,27,26,.14);",
    "border-left:3px solid #f59e0b;border-radius:12px;",
    "box-shadow:0 18px 44px rgba(16,16,15,.18);font-size:11.5px;line-height:17px;color:#2a2a28;}",
    ".aviso-envio p{margin:0;}",
    ".aviso-envio button{appearance:none;border:0;background:transparent;color:#8a8a84;",
    "font-size:14px;line-height:1;padding:0 2px;cursor:pointer;}",
    ".aviso-envio button:hover{color:#1b1b1a;}",
    ":host([data-tema=\"escuro\"]) .aviso-envio{background:rgba(24,26,25,.96);",
    "border-color:rgba(255,255,255,.14);color:#eef2ef;}",
    "@media (prefers-reduced-motion: reduce){.painel,.painel.saindo,.overlay,.modal{",
    "animation:none!important;}}",
  ].join("");


  function criarInterface() {
    if (estado.host) return;
    // Uma injeção anterior (por exemplo, antes de a extensão ser atualizada)
    // pode ter deixado o aviso no DOM. Remove antes de montar a interface nova.
    var antigo = document.getElementById("sentinela-governanca-host");
    if (antigo) antigo.remove();

    var host = document.createElement("div");
    host.id = "sentinela-governanca-host";
    host.setAttribute("data-sentinela", "interface");
    host.dataset.tema = estado.tema;
    var shadow = host.attachShadow({ mode: "open" });

    var estilo = document.createElement("style");
    estilo.textContent = ESTILOS;

    var raizBanner = document.createElement("div");
    raizBanner.className = "sentinela-banner";

    var raizModal = document.createElement("div");
    raizModal.className = "sentinela-modal";

    shadow.appendChild(estilo);
    shadow.appendChild(raizBanner);
    shadow.appendChild(raizModal);

    (document.body || document.documentElement).appendChild(host);

    estado.host = host;
    estado.shadow = shadow;
    estado.raizBanner = raizBanner;
    estado.raizModal = raizModal;
  }

  function deveMostrarBanner() {
    if (estado.bannerOculto) return false;
    // Um campo momentaneamente fora do documento (re-criação do compositor)
    // não é composição vazia: o aviso continua valendo até a ausência ser
    // confirmada por leituras seguidas em `localizarCampo`.
    if (!estado.campo) return false;
    if (!monitoramentoAtivo()) return false;
    var temAnexo =
      estado.anexos.length > 0 ||
      estado.anexoNaoVerificado ||
      Boolean(estado.anexosPendentesDesde);
    // Qualquer detecção mostra o aviso, inclusive as de risco baixo (e-mail,
    // nome de fornecedor). O envio de risco baixo continua liberado: o aviso
    // serve para o colaborador revisar antes de enviar.
    var temRelevante = estado.analise.deteccoes.length > 0;
    // Texto digitado também recebe o aviso de risco baixo, como já acontecia
    // com imagens e PDFs. Um prompt de verdade (a partir de 12 caracteres)
    // mostra “Risco Baixo · sem detecções”, sem piscar a cada tecla.
    var textoAnalisado = estado.textoAnalisado.trim();
    var temPrompt = textoAnalisado.length >= 12;
    if (!temAnexo && !temRelevante && !temPrompt) return false;
    if (!temAnexo && !textoAnalisado) return false;
    return true;
  }

  function ocultarHost(animar, motivo) {
    if (!estado.host) return;
    var painel = estado.raizBanner ? estado.raizBanner.firstElementChild : null;
    var estavaVisivel = estado.bannerVisivel || Boolean(painel);
    estado.bannerVisivel = false;
    estado.assinaturaBanner = "";
    var movimentoReduzido = false;
    try {
      movimentoReduzido = Boolean(
        typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
    } catch (erro) {
      movimentoReduzido = false;
    }
    if (estavaVisivel && painel) {
      registrarDiagnostico("BANNER_OCULTADO", {
        motivo: motivo || (movimentoReduzido ? "transição imediata (movimento reduzido)" : "aviso sem conteúdo relevante"),
        animacaoMs: movimentoReduzido ? 0 : 160,
      });
    }
    clearTimeout(estado.ocultacaoTimer);
    estado.ocultacaoTimer = null;
    if (!animar || !painel || movimentoReduzido) {
      estado.host.style.display = "none";
      if (estado.raizBanner) estado.raizBanner.replaceChildren();
      return;
    }
    if (!painel.classList.contains("saindo")) painel.classList.add("saindo");
    estado.ocultacaoTimer = setTimeout(function () {
      estado.ocultacaoTimer = null;
      // Um risco novo pode ter aparecido durante a transição: só esconde se o
      // aviso continua sem conteúdo.
      if (!estado.bannerVisivel && estado.host) {
        estado.host.style.display = "none";
        if (estado.raizBanner) estado.raizBanner.replaceChildren();
      }
    }, 165);
  }

  function esconderInterface() {
    estado.bannerVisivel = false;
    estado.assinaturaBanner = "";
    if (estado.host) estado.host.style.display = "none";
    if (estado.raizBanner) estado.raizBanner.replaceChildren();
    if (estado.raizModal) estado.raizModal.replaceChildren();
    estado.modalAberto = false;
  }

  /**
   * Remove a interface do DOM quando a IA deixa de ser monitorada. Apenas
   * esconder o host pode falhar se o CSS do site usar `display` com
   * `!important`; remover garante que nenhum aviso antigo permaneça na aba.
   * Se a IA for reativada, `garantirMonitoramento` cria a interface de novo.
   */
  function removerInterface() {
    esconderInterface();
    if (estado.host) estado.host.remove();
    // Também limpa um host órfão de uma injeção/versão anterior, mesmo que
    // esta instância ainda não tenha montado a própria interface.
    var orfao = document.getElementById("sentinela-governanca-host");
    if (orfao) orfao.remove();
    estado.host = null;
    estado.shadow = null;
    estado.raizBanner = null;
    estado.raizModal = null;
  }

  function assinaturaAtual() {
    var deteccoes = estado.analise.deteccoes
      .map(function (item) {
        return item.tipo + ":" + item.risco;
      })
      .join(",");
    var anexos =
      (estado.anexoNaoVerificado ? "nv|" : "") +
      (estado.anexosPendentesDesde ? "pd|" : "") +
      estado.anexos
        .map(function (item) {
          return (
            item.id +
            ":" +
            item.tipo +
            ":" +
            item.nome +
            ":" +
            item.estadoUpload +
            ":" +
            item.status +
            ":" +
            (item.erro || "") +
            ":" +
            (item.deteccoes ? item.deteccoes.length : 0) +
            // Uma troca de regras muda o rótulo do anexo sem mudar o número de
            // detecções: sem isso, o aviso antigo ficava na tela.
            ":" +
            (item.regrasDesatualizadas ? "antigas" : "")
          );
        })
        .join(",");
    // A mensagem do nível também faz parte da assinatura: uma atualização de
    // política com o mesmo risco precisa redesenhar o aviso.
    var mensagens = impressao(JSON.stringify(estado.config.mensagens || {}));
    return (
      estado.analise.nivel +
      "|" +
      deteccoes +
      "|" +
      anexos +
      "|" +
      (estado.analise.textoNaoVerificado ? "texto-nao-verificado" : "") +
      "|" +
      mensagens
    );
  }

  function renderizarBanner() {
    if (estado.encerrado) return;
    if (!estado.raizBanner) return;

    if (!deveMostrarBanner()) {
      ocultarHost(true, estado.bannerOculto ? "ocultado pelo usuário" : "composição sem risco relevante");
      return;
    }
    clearTimeout(estado.ocultacaoTimer);
    estado.ocultacaoTimer = null;

    var assinatura = assinaturaAtual();
    if (
      assinatura === estado.assinaturaBanner &&
      estado.raizBanner.firstElementChild &&
      !estado.forcarBanner
    ) {
      agendarPosicao();
      return;
    }
    if (assinatura !== estado.assinaturaBanner && !estado.forcarBanner) {
      estado.expandirDeteccoes = false;
    }
    estado.forcarBanner = false;
    estado.assinaturaBanner = assinatura;

    var jaVisivel = estado.bannerVisivel;
    estado.raizBanner.replaceChildren();

    var analise = estado.analise;
    var semDeteccao = analise.deteccoes.length === 0;
    var naoVerificados = Number(analise.naoVerificados) || 0;
    var pendentes = Number(analise.pendentes) || 0;
    var regrasAntigas = Number(analise.regrasAntigas) || 0;
    var textoNaoVerificado = Boolean(analise.textoNaoVerificado);
    // "Não verificado" não é "sem risco": usa a superfície neutra do painel em
    // vez do verde de ausência de detecções.
    var naoVerificadoSemRisco =
      semDeteccao && (naoVerificados > 0 || textoNaoVerificado) && pendentes === 0;
    var rotuloPainel = pendentes
      ? "Analisando " + plural(pendentes, "anexo", "anexos")
      : naoVerificadoSemRisco
        ? textoNaoVerificado && naoVerificados === 0
          ? "Conteúdo não verificado"
          : "Anexo não verificado"
        : semDeteccao
          ? "Nenhuma detecção"
          : "Risco " + ROTULOS[analise.nivel];
    var painel = document.createElement("section");
    painel.className = naoVerificadoSemRisco
      ? "painel"
      : "painel " + (semDeteccao ? "sem-deteccao" : "risco-" + analise.nivel);
    if (jaVisivel) painel.style.animation = "none";
    painel.setAttribute("role", "status");
    painel.setAttribute("aria-live", "polite");
    painel.setAttribute(
      "aria-label",
      naoVerificadoSemRisco
        ? textoNaoVerificado && naoVerificados === 0
          ? "Conteúdo não verificado"
          : "Anexo não verificado"
        : semDeteccao
          ? "Nenhuma detecção"
          : "Alerta de risco " + ROTULOS[analise.nivel],
    );

    var conteudo = document.createElement("div");
    conteudo.className = "conteudo";

    var cabecalho = document.createElement("div");
    cabecalho.className = "cabecalho";
    var nivel = document.createElement("span");
    nivel.className = "nivel";
    var marca = document.createElement("img");
    marca.className = "marca-aviso";
    marca.src = chrome.runtime.getURL("sentinela-logo.svg");
    marca.alt = "";
    marca.setAttribute("aria-hidden", "true");
    nivel.appendChild(marca);
    nivel.appendChild(document.createTextNode(rotuloPainel));

    cabecalho.appendChild(nivel);
    if (!semDeteccao) {
      var contagem = document.createElement("span");
      contagem.className = "contagem";
      contagem.textContent =
        plural(analise.deteccoes.length, "tipo", "tipos") +
        " · " +
        plural(analise.totalOcorrencias, "ocorrência", "ocorrências");
      cabecalho.appendChild(contagem);
    }
    conteudo.appendChild(cabecalho);

    if (analise.deteccoes.length > 0) {
      var lista = document.createElement("ul");
      lista.className = "tipos";
      var limiteTipos = 6;
      var visiveis = estado.expandirDeteccoes
        ? analise.deteccoes
        : analise.deteccoes.slice(0, limiteTipos);
      visiveis.forEach(function (deteccao) {
        var item = document.createElement("li");
        var valor = document.createElement("span");
        valor.className = "valor " + deteccao.risco;
        var tipo = document.createElement("b");
        tipo.textContent = deteccao.tipo;
        tipo.style.fontWeight = "600";
        item.appendChild(valor);
        item.appendChild(tipo);
        lista.appendChild(item);
      });
      conteudo.appendChild(lista);
      if (analise.deteccoes.length > limiteTipos) {
        var mais = document.createElement("button");
        mais.type = "button";
        mais.className = "mais-deteccoes";
        mais.textContent = estado.expandirDeteccoes
          ? "Mostrar menos"
          : "Ver mais " +
            (analise.deteccoes.length - limiteTipos) +
            (analise.deteccoes.length - limiteTipos === 1 ? " tipo" : " tipos");
        mais.setAttribute("aria-expanded", String(estado.expandirDeteccoes));
        mais.addEventListener("click", function () {
          estado.expandirDeteccoes = !estado.expandirDeteccoes;
          estado.forcarBanner = true;
          renderizarBanner();
        });
        conteudo.appendChild(mais);
      }
    }

    var anexosDaComposicao = estado.anexos.filter(function (anexo) {
      return !anexo.provisorio;
    });
    if (anexosDaComposicao.length > 0 || (estado.pendentesVisuais || []).length > 0) {
      var anexos = document.createElement("ul");
      anexos.className = "anexos";
      anexosDaComposicao.forEach(function (anexo) {
        var item = document.createElement("li");
        item.className = "anexo" + (anexo.status === "erro" ? " erro" : "");
        var tipo = document.createElement("b");
        tipo.textContent = ROTULOS_ANEXO[anexo.tipo] || "Anexo";
        var nome = document.createElement("span");
        var nomeExibido = anexo.nome || "anexo sem nome";
        nome.textContent = nomeExibido.length > 22 ? nomeExibido.slice(0, 20) + "…" : nomeExibido;
        nome.style.maxWidth = "7rem";
        nome.style.overflow = "hidden";
        nome.style.textOverflow = "ellipsis";
        nome.style.whiteSpace = "nowrap";
        var situacao = document.createElement("span");
        situacao.className = "estado";
        situacao.textContent = textoDoAnexo(anexo);
        item.appendChild(tipo);
        item.appendChild(nome);
        item.appendChild(situacao);
        anexos.appendChild(item);
      });
      // Anexo desenhado no compositor sem bytes capturados: aparece na lista
      // como não verificado, nunca como "nada sensível".
      // Anexo desenhado no compositor sem bytes capturados: aparece na lista
      // como pendência real (ou não verificado), nunca como "nada sensível".
      (estado.pendentesVisuais || []).slice(0, 3).forEach(function (pendente) {
        var falhou = Boolean(pendente.falha && pendente.falha.definitiva);
        var retido = document.createElement("li");
        retido.className = "anexo" + (estado.anexoNaoVerificado || falhou ? " erro" : "");
        var tipoRetido = document.createElement("b");
        tipoRetido.textContent = ROTULOS_ANEXO[pendente.tipo] || "Anexo";
        var nomeRetido = document.createElement("span");
        var etiqueta = pendente.rotulo || "anexo sem nome";
        nomeRetido.textContent = etiqueta.length > 22 ? etiqueta.slice(0, 20) + "…" : etiqueta;
        var estadoRetido = document.createElement("span");
        estadoRetido.className = "estado";
        if (falhou) {
          var causa = causaCurtaDaFalha(pendente.falha.erroTecnico);
          estadoRetido.textContent = causa ? "não verificado — " + causa : "não verificado";
        } else {
          estadoRetido.textContent = estado.anexoNaoVerificado ? "não verificado" : "lendo…";
        }
        retido.appendChild(tipoRetido);
        retido.appendChild(nomeRetido);
        retido.appendChild(estadoRetido);
        anexos.appendChild(retido);
      });
      conteudo.appendChild(anexos);
    }

    var mensagem = document.createElement("p");
    mensagem.className = "mensagem";
    if (pendentes > 0 && analise.deteccoes.length === 0) {
      mensagem.textContent = "Aguardando a análise do anexo antes de enviar.";
    } else if (textoNaoVerificado && naoVerificados === 0 && semDeteccao) {
      mensagem.textContent =
        "Não foi possível analisar o texto completo. A ausência de detecção aqui não confirma que o conteúdo esteja livre de dados sensíveis.";
    } else if (naoVerificados > 0 && semDeteccao) {
      mensagem.textContent =
        "Não foi possível verificar " +
        plural(naoVerificados, "anexo", "anexos") +
        ". A ausência de detecção aqui não confirma que o conteúdo esteja livre de dados sensíveis.";
    } else if (regrasAntigas > 0) {
      // O risco identificado é mantido, mas não se apresenta como validado
      // pelas regras em vigor: o texto reextraído foi descartado por política.
      mensagem.textContent =
        plural(regrasAntigas, "anexo foi analisado", "anexos foram analisados") +
        " com as regras anteriores. Anexe o arquivo novamente para reclassificá-lo com as regras atuais.";
    } else {
      mensagem.textContent = mensagemDoNivel(semDeteccao ? "sem_deteccao" : analise.nivel);
    }
    conteudo.appendChild(mensagem);

    var fechar = document.createElement("button");
    fechar.className = "fechar";
    fechar.type = "button";
    fechar.setAttribute("aria-label", "Ocultar aviso até a próxima edição");
    fechar.textContent = "×";
    fechar.addEventListener("click", function () {
      estado.bannerOculto = true;
      renderizarBanner();
    });

    painel.appendChild(conteudo);
    painel.appendChild(fechar);
    estado.raizBanner.appendChild(painel);
    estado.bannerVisivel = true;
    agendarPosicao();
  }

  function textoDoAnexo(anexo) {
    if (anexo.estadoUpload === "falha" || anexo.erro === "falha no upload") return "falha no upload";
    if (anexo.estadoUpload === "enviando") return "enviando…";
    if (anexo.status === "pendente") return "aguardando arquivo…";
    if (anexo.status === "aguardando") return "aguardando anexação…";
    if (anexo.status === "lendo") return "lendo…";
    if (anexo.status === "analisando") return "analisando…";
    if (anexo.status === "erro") return anexo.erro || "falha";
    if (anexo.status === "vazio") return "sem texto legível";
    // O conteúdo extraído é descartado após a análise: quando as regras mudam,
    // o resultado anterior não pode se apresentar como classificação atual.
    if (anexo.regrasDesatualizadas) return "regras anteriores";
    if (!anexo.deteccoes || anexo.deteccoes.length === 0) return "nada sensível";
    return plural(anexo.deteccoes.length, "tipo", "tipos");
  }

  function agendarPosicao() {
    if (estado.posicaoTimer) return;
    estado.posicaoTimer = window.requestAnimationFrame(function () {
      estado.posicaoTimer = null;
      posicionar();
    });
  }

  /**
   * Área interativa real do compositor: editor + contêiner de composição +
   * chips desenhados. É o que o aviso não pode cobrir — dentro dela ficam o
   * campo de digitação, as miniaturas, os botões de remover e o envio.
   */
  function areaInterativaDoCompositor() {
    var campo = estado.campo;
    if (!campo || !campo.isConnected) return null;
    var base = campo.getBoundingClientRect();
    var caixa = {
      top: base.top,
      bottom: base.bottom,
      left: base.left,
      right: base.right,
      width: base.width,
      height: base.height,
    };

    function unir(retangulo) {
      if (!retangulo) return;
      if (!(retangulo.width > 0 && retangulo.height > 0)) return;
      // Um contêiner da altura da janela é a página, não o compositor.
      if (retangulo.height > window.innerHeight * 0.75) return;
      caixa.top = Math.min(caixa.top, retangulo.top);
      caixa.bottom = Math.max(caixa.bottom, retangulo.bottom);
      caixa.left = Math.min(caixa.left, retangulo.left);
      caixa.right = Math.max(caixa.right, retangulo.right);
      caixa.width = caixa.right - caixa.left;
      caixa.height = caixa.bottom - caixa.top;
    }

    var detalhe = regiaoDoCompositorDetalhada();
    if (detalhe.regiao && typeof detalhe.regiao.getBoundingClientRect === "function") {
      unir(detalhe.regiao.getBoundingClientRect());
    }
    // Chips acima do editor (ChatGPT, Claude e Gemini desenham a faixa de
    // anexos no topo do compositor) entram na área protegida.
    var entradas = detalhe.regiao ? levantarAnexosVisiveis(detalhe.regiao) : [];
    for (var i = 0; i < entradas.length; i++) {
      // O cartão inteiro (miniatura + nome) e o botão nativo de remover
      // ficam protegidos: o aviso nunca cobre a composição.
      unir(medidas(entradas[i].grupo || entradas[i].elemento));
      unir(medidas(entradas[i].elemento));
      // Cartão e faixa: um portal pode desenhar a prévia acima do retângulo do
      // compositor, e o aviso não pode cobrir o que o usuário vai remover.
      if (entradas[i].cartao) unir(medidas(entradas[i].cartao));
    }
    // Botão de envio da própria ferramenta (inclusive no Shadow DOM).
    var seletoresEnvio = (estado.site && estado.site.enviar) || [];
    for (var s = 0; s < seletoresEnvio.length; s++) {
      var botoes = detalhe.regiao ? consultarNaRegiao(detalhe.regiao, seletoresEnvio[s]) : [];
      for (var b = 0; b < botoes.length; b++) {
        if (elementoVisivel(botoes[b])) unir(medidas(botoes[b]));
      }
    }
    // Representações já registradas: mesmo desenhadas fora do contêiner
    // reconhecido (portal de prévia), o aviso não cobre o chip que o
    // colaborador usa para remover o arquivo.
    estado.anexos.forEach(function (registro) {
      if (!registro.ativo) return;
      if (registro.cartaoVisual) unir(medidas(registro.cartaoVisual));
      if (registro.ancora) unir(medidas(registro.ancora));
    });
    // Faixa que a integração aponta (Gemini/Copilot: portal acima do editor).
    var adaptador = adaptadorAtual();
    if (adaptador && typeof adaptador.protegerAlemDaRegiao === "function") {
      try {
        adaptador.protegerAlemDaRegiao(unir, detalhe);
      } catch (erro) {
        /* adaptador não altera o posicionamento em caso de falha */
      }
    }
    return caixa;
  }

  /**
   * O compositor cresce ao ganhar chips ou linhas: o aviso precisa se reposicionar
   * sem esperar scroll/resize da janela.
   */
  function observarTamanhoDoCompositor() {
    if (typeof window.ResizeObserver !== "function") return;
    if (!estado.observadorTamanho) {
      estado.observadorTamanho = new window.ResizeObserver(function () {
        agendarPosicao();
      });
    }
    var alvos = [];
    if (estado.campo) alvos.push(estado.campo);
    var detalhe = regiaoDoCompositorDetalhada();
    if (detalhe.regiao) alvos.push(detalhe.regiao);
    var anteriores = estado.alvosTamanho || [];
    var mudou =
      anteriores.length !== alvos.length ||
      alvos.some(function (alvo, indice) {
        return anteriores[indice] !== alvo;
      });
    if (!mudou) return;
    anteriores.forEach(function (alvo) {
      try {
        estado.observadorTamanho.unobserve(alvo);
      } catch (erro) {
        /* alvo já descartado */
      }
    });
    alvos.forEach(function (alvo) {
      try {
        estado.observadorTamanho.observe(alvo);
      } catch (erro) {
        /* elemento sem caixa observável */
      }
    });
    estado.alvosTamanho = alvos;
  }

  function posicionar() {
    if (!estado.host) return;

    if (estado.modalAberto) {
      estado.host.style.display = "block";
      return;
    }

    if (!deveMostrarBanner()) {
      ocultarHost(true);
      return;
    }

    // A área do compositor precisa estar na janela. Sem esta checagem, um campo
    // oculto ou fora da tela fazia o aviso ser empurrado para o rodapé.
    var area = areaInterativaDoCompositor();
    if (
      !area ||
      area.width < 40 ||
      area.height < 12 ||
      area.bottom <= 8 ||
      area.top >= window.innerHeight - 8
    ) {
      // O campo existe mas está sendo redesenhado: mantém a última posição
      // conhecida em vez de sumir e voltar com o arquivo ainda anexado.
      if (estado.campo && estado.ultimaArea && deveMostrarBanner()) {
        area = estado.ultimaArea;
      } else {
        ocultarHost(true);
        return;
      }
    }
    estado.ultimaArea = area;

    estado.host.style.display = "block";

    // Define a largura antes de medir: o aviso acompanha a caixa de prompt de
    // cada IA, sem o limite fixo que fazia campos largos receberem um painel
    // estreito.
    var largura = Math.min(Math.max(area.width, 240), window.innerWidth - 16);
    var esquerda = Math.min(
      Math.max(area.left, 8),
      Math.max(window.innerWidth - largura - 8, 8),
    );
    estado.host.style.width = largura + "px";
    estado.host.style.left = esquerda + "px";

    // Posicionamento adaptativo: o aviso fica inteiramente acima ou abaixo do
    // bloco do compositor, nunca sobre ele. Prefere o lado com espaço útil; se
    // os dois forem pequenos (janela baixa), usa o maior e o painel rola por
    // dentro, sem sair da janela.
    // Afastamento discreto de 8 px entre o aviso e o contêiner do compositor.
    var folga = 8;
    var acima = Math.max(0, area.top - folga - 8);
    var abaixo = Math.max(0, window.innerHeight - area.bottom - folga - 8);
    var paraCima = acima >= ALTURA_MINIMA_AVISO || acima >= abaixo;
    var espaco = paraCima ? acima : abaixo;
    var semEspacoLivre = acima < 48 && abaixo < 48;
    var teto = Math.min(Math.max(espaco, 48), window.innerHeight - 16);
    if (semEspacoLivre) teto = Math.min(Math.max(teto, 120), window.innerHeight - 16);

    var painel = estado.raizBanner.firstElementChild;
    if (painel) {
      painel.style.maxHeight = teto + "px";
      painel.style.overflowY = "auto";
    }
    estado.host.style.maxHeight = teto + "px";
    if (semEspacoLivre) {
      // O compositor ocupa a janela inteira (prompt muito extenso). Sem
      // espaço livre acima ou abaixo, o aviso fica dentro dos limites da
      // janela, no topo, com altura limitada e rolagem interna.
      estado.host.style.bottom = "";
      estado.host.style.top = "8px";
      return;
    }
    if (paraCima) {
      // Ancorado pela base: o aviso cresce para cima e não desliza a cada
      // análise. A borda de baixo fica `folga` px acima do compositor.
      estado.host.style.top = "";
      estado.host.style.bottom = Math.max(8, window.innerHeight - (area.top - folga)) + "px";
    } else {
      estado.host.style.bottom = "";
      estado.host.style.top = Math.min(area.bottom + folga, window.innerHeight - 8) + "px";
    }
  }

  // -------------------------------------------------------------------------
  // Modal de confirmação
  // -------------------------------------------------------------------------

  function abrirModal(botao) {
    if (!monitoramentoAtivo()) return;
    var analise = estado.analise;
    if (analise.nivel !== "alto" && analise.nivel !== "medio") return;

    estado.ultimoBotao = botao || null;
    estado.snapshotPendente = criarSnapshot(analise);
    estado.modalAberto = true;
    renderizarModal();
    posicionar();

    var primeiro = estado.raizModal.querySelector("button.acao");
    if (primeiro) primeiro.focus();
  }

  function fecharModal() {
    estado.modalAberto = false;
    if (estado.raizModal) estado.raizModal.replaceChildren();
    agendarPosicao();
  }

  function renderizarModal() {
    if (!estado.raizModal) return;
    estado.raizModal.replaceChildren();

    var analise = estado.analise;
    var overlay = document.createElement("div");
    overlay.className = "overlay";

    var modal = document.createElement("div");
    modal.className = "modal";
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-label", "Confirmação de envio");

    var rotulo = document.createElement("p");
    rotulo.className = "rotulo";
    rotulo.textContent = "Confirmação de envio";

    var titulo = document.createElement("h2");
    titulo.textContent = "Enviar mesmo assim?";

    var descricao = document.createElement("p");
    descricao.textContent =
      "Esta mensagem contém dados classificados como risco " +
      ROTULOS[analise.nivel].toLowerCase() +
      ". O alerta será registrado no painel.";

    var lista = document.createElement("ul");
    analise.deteccoes.forEach(function (deteccao) {
      var item = document.createElement("li");
      item.appendChild(document.createTextNode(deteccao.tipo));
      var meta = document.createElement("span");
      // A regra é global: o aviso mostra apenas o nível de risco.
      meta.textContent = ROTULOS[deteccao.risco];
      item.appendChild(meta);
      lista.appendChild(item);
    });

    if (estado.anexos.length > 0) {
      estado.anexos.forEach(function (anexo) {
        var item = document.createElement("li");
        item.appendChild(
          document.createTextNode(
            (ROTULOS_ANEXO[anexo.tipo] || "Anexo") + " · " + (anexo.nome || "anexo sem nome"),
          ),
        );
        var meta = document.createElement("span");
        meta.textContent =
          anexo.deteccoes && anexo.deteccoes.length
            ? plural(anexo.deteccoes.length, "tipo", "tipos")
            : "sem dados sensíveis";
        item.appendChild(meta);
        lista.appendChild(item);
      });
    }

    var acoes = document.createElement("div");
    acoes.className = "acoes";

    var cancelar = document.createElement("button");
    cancelar.type = "button";
    cancelar.className = "acao";
    cancelar.textContent = "Cancelar e revisar";
    cancelar.addEventListener("click", function () {
      registrar("cancelou", estado.snapshotPendente || criarSnapshot(estado.analise));
      fecharModal();
      estado.bannerOculto = false;
      renderizarBanner();
      if (estado.campo) estado.campo.focus();
    });

    var enviar = document.createElement("button");
    enviar.type = "button";
    enviar.className = "acao primario";
    enviar.textContent = "Enviar mesmo assim";
    enviar.addEventListener("click", function () {
      // Registra a decisão antes de liberar o envio: a página pode navegar em
      // seguida. A decisão ("enviou") e a execução da ação são coisas distintas:
      // se o envio automático não concluir, o colaborador é orientado a enviar
      // manualmente, sem que o registro mude de significado.
      registrar("enviou", estado.snapshotPendente || criarSnapshot(estado.analise));
      estado.snapshotPendente = null;
      fecharModal();
      estado.permitirEnvio = true;
      agendarLimpezaPosEnvio();
      setTimeout(reenviarAcaoOriginal, 30);
      setTimeout(function () {
        estado.permitirEnvio = false;
        estado.bannerOculto = true;
        renderizarBanner();
      }, 6000);
    });

    acoes.appendChild(cancelar);
    acoes.appendChild(enviar);

    modal.appendChild(rotulo);
    modal.appendChild(titulo);
    modal.appendChild(descricao);
    if (analise.deteccoes.length > 0 || estado.anexos.length > 0) modal.appendChild(lista);
    modal.appendChild(acoes);
    overlay.appendChild(modal);
    estado.raizModal.appendChild(overlay);

    overlay.addEventListener("click", function (evento) {
      if (evento.target === overlay) fecharModal();
    });
  }

  /**
   * Aviso discreto com a orientação de envio manual. Aparece só quando o envio
   * automático não pôde ser concluído; não substitui o alerta nem registra
   * nada além do que já foi registrado na decisão.
   */
  function mostrarAjudaEnvio() {
    if (!estado.shadow) return;
    var anterior = estado.shadow.querySelector(".aviso-envio");
    if (anterior) anterior.remove();

    var aviso = document.createElement("div");
    aviso.className = "aviso-envio";
    aviso.setAttribute("role", "status");
    aviso.setAttribute("aria-live", "polite");

    var texto = document.createElement("p");
    texto.textContent =
      "Não foi possível enviar automaticamente. Sua mensagem continua no campo: " +
      "pressione Enter ou clique no botão de enviar para concluir.";

    var fechar = document.createElement("button");
    fechar.type = "button";
    fechar.textContent = "×";
    fechar.setAttribute("aria-label", "Fechar aviso");
    fechar.addEventListener("click", function () {
      aviso.remove();
    });

    aviso.appendChild(texto);
    aviso.appendChild(fechar);
    estado.shadow.appendChild(aviso);
    estado.host.style.display = "block";

    clearTimeout(estado.timerAjudaEnvio);
    estado.timerAjudaEnvio = setTimeout(function () {
      if (aviso.isConnected) aviso.remove();
    }, 14000);
  }

  /** Botão de envio visível agora, mesmo que o nó original tenha sido trocado. */
  function botaoDeEnvioAtual() {
    if (!estado.site) return null;
    var seletores = estado.site.enviar || [];
    for (var i = 0; i < seletores.length; i++) {
      var encontrados = consultarCampo(seletores[i]);
      for (var n = 0; n < encontrados.length; n++) {
        if (elementoVisivel(encontrados[n])) return encontrados[n];
      }
    }
    return null;
  }

  function botaoApto(botao) {
    if (!botao) return false;
    if (botao.disabled) return false;
    if (botao.getAttribute("aria-disabled") === "true") return false;
    return elementoVisivel(botao);
  }

  /**
   * Aciona o envio uma única vez. Prefere requestSubmit (dispara o evento de
   * formulário como um clique real no botão de submit) e, fora de formulário,
   * usa click(). Não há repetição em sequência: se a ação não concluir, o
   * colaborador recebe a orientação de enviar manualmente.
   */
  function acionarEnvio(botao) {
    if (!botao) return false;
    try {
      var formulario = botao.form || (botao.closest ? botao.closest("form") : null);
      if (formulario && typeof formulario.requestSubmit === "function") {
        formulario.requestSubmit(botao);
        return true;
      }
      botao.click();
      return true;
    } catch (erro) {
      console.warn("[Sentinela] não foi possível acionar o envio:", erro);
      return false;
    }
  }

  function reenviarAcaoOriginal() {
    if (!estado.permitirEnvio) return;
    var textoAntes = lerTexto();

    // O botão pode ter sido renderizado de novo enquanto o modal estava
    // aberto: resolve o nó atual em vez de confiar só na referência antiga.
    var botao =
      estado.ultimoBotao && estado.ultimoBotao.isConnected
        ? estado.ultimoBotao
        : botaoDeEnvioAtual();

    if (!botaoApto(botao)) {
      // Um botão desabilitado costuma ficar apto em poucos instantes (o site
      // habilita depois de processar o texto). Espera uma vez, sem repetir.
      setTimeout(function () {
        if (!estado.permitirEnvio) return;
        var tentativa = botaoApto(botao) ? botao : botaoDeEnvioAtual();
        if (!acionarEnvio(tentativa)) {
          mostrarAjudaEnvio();
          return;
        }
        verificarEnvio(textoAntes);
      }, 320);
      return;
    }

    if (!acionarEnvio(botao)) {
      mostrarAjudaEnvio();
      return;
    }
    verificarEnvio(textoAntes);
  }

  /**
   * Confirma que o envio saiu: o compositor é limpo pelo próprio site. Se o
   * texto continuar no campo, a orientação manual aparece em vez de uma nova
   * tentativa (evita envio duplicado).
   */
  function verificarEnvio(textoAntes) {
    if (!textoAntes.trim()) return;
    setTimeout(function () {
      if (!estado.permitirEnvio) return;
      if (!estado.campo || !estado.campo.isConnected) return;
      if (lerTexto().trim() !== textoAntes.trim()) {
        estado.permitirEnvio = false;
        return;
      }
      mostrarAjudaEnvio();
    }, 1500);
  }

  // -------------------------------------------------------------------------
  // Interceptação do envio
  // -------------------------------------------------------------------------

  /** Caminho completo do evento, incluindo elementos dentro de Shadow DOM. */
  function caminhoDoEvento(evento) {
    if (!evento) return [];
    if (typeof evento.composedPath === "function") {
      var caminho = evento.composedPath();
      if (caminho && caminho.length) return caminho;
    }
    var nos = [];
    var atual = evento.target;
    while (atual) {
      nos.push(atual);
      atual = atual.parentNode || atual.host || null;
    }
    return nos;
  }

  function encontrarBotaoEnvio(alvos) {
    if (!alvos || !alvos.length || !estado.site) return null;
    var seletores = estado.site.enviar;
    for (var n = 0; n < alvos.length; n++) {
      var alvo = alvos[n];
      if (!alvo || typeof alvo.closest !== "function") continue;
      for (var i = 0; i < seletores.length; i++) {
        try {
          var encontrado = alvo.closest(seletores[i]);
          if (encontrado) return encontrado;
        } catch (erro) {
          /* seletor inválido em algum navegador: segue para o próximo */
        }
      }
    }
    return null;
  }

  /**
   * Depois de um envio, descarta os anexos e a colagem daquele conteúdo —
   * preservando o que tiver sido adicionado depois (novo anexo/colagem).
   */
  function agendarLimpezaPosEnvio() {
    var marcador = Date.now();
    var textoEnviado = estado.textoAnalisado;
    estado.textoIgnorado = textoEnviado;
    estado.ignorarTextoAte = marcador + 3000;
    setTimeout(function () {
      limparAnexosAte(marcador);
      if (estado.colagem && estado.colagem.em < marcador) estado.colagem = null;
      // Se o site ainda não limpou o editor, esconde o aviso do prompt que já
      // foi enviado. Um prompt novo, diferente, volta a ser analisado.
      if (lerTexto() === textoEnviado) {
        estado.textoAnalisado = "";
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
        estado.snapshotPendente = null;
        estado.bannerOculto = true;
        if (estado.modalAberto) fecharModal();
        renderizarBanner();
        return;
      }
      analisar();
    }, 900);
  }

  /**
   * Bloqueia o envio enquanto um print ou PDF ainda está sendo lido — inclusive
   * quando o anexo só existe na tela e os bytes ainda não chegaram. O prazo
   * máximo garante que nenhum estado de carregamento prenda o colaborador.
   */
  function bloquearPorAnexoPendente() {
    function processando() {
      return estado.anexos.some(function (anexo) {
        // Item provisório ainda não faz parte da composição: não prende o envio.
        if (anexo.provisorio) return false;
        return anexo.status === "lendo" || anexo.status === "analisando";
      });
    }

    if (
      !processando() &&
      !(estado.pendentesVisuais || []).length &&
      estado.anexosPendentesDesde &&
      !estado.anexoNaoVerificado
    ) {
      if (Date.now() - estado.anexosPendentesDesde >= PRAZO_MAXIMO_BLOQUEIO) {
        estado.anexoNaoVerificado = true;
        registrarDiagnostico("bloqueio-expirado", { prazo: PRAZO_MAXIMO_BLOQUEIO });
      } else {
        // Nova tentativa imediata: o clique no envio costuma acontecer antes da
        // próxima varredura de 1 s.
        capturarAnexosExistentes();
      }
    }

    var pendente = processando();
    var aguardandoBytes =
      Boolean((estado.pendentesVisuais || []).length) && !estado.anexoNaoVerificado;
    if (!pendente && !aguardandoBytes) return false;

    estado.bannerOculto = false;
    estado.assinaturaBanner = "";
    renderizarBanner();
    agendarPosicao();
    return true;
  }

  function tratarIntencaoDeEnvio(evento, botao) {
    if (estado.permitirEnvio) return;
    // Monitoramento desligado: a extensão não analisa, não avisa e não bloqueia.
    if (!monitoramentoAtivo()) return;
    if (botao && (botao.disabled || botao.getAttribute("aria-disabled") === "true")) return;

    // O clique chega antes da próxima varredura de 1 s: confere aqui se há um
    // anexo desenhado no compositor sem bytes capturados. Sem isso, o envio
    // podia concluir a decisão de risco com o arquivo ainda não analisado.
    avaliarAnexosVisiveis();

    var analise = analisarAgora();

    if (bloquearPorAnexoPendente()) {
      evento.preventDefault();
      evento.stopImmediatePropagation();
      return;
    }

    if (analise.nivel === "alto" || analise.nivel === "medio") {
      evento.preventDefault();
      evento.stopImmediatePropagation();
      abrirModal(botao);
      return;
    }

    // Risco baixo com tipos detectados: o envio não é bloqueado, mas fica
    // auditado imediatamente (antes de a página limpar o campo).
    if (analise.deteccoes.length > 0) {
      registrar("enviou", criarSnapshot(analise));
    }
    agendarLimpezaPosEnvio();
  }

  function registrarEventos() {
    // Captura na janela: roda antes dos handlers do site, inclusive quando o
    // editor registra o próprio listener de envio no documento.
    ["input", "beforeinput"].forEach(function (nome) {
      window.addEventListener(
        nome,
        function (evento) {
          if (!caminhoTemCampo(evento)) return;
          agendarAnalise();
        },
        true,
      );
    });

    // Apagar, colar pelo menu e edições feitas por script nem sempre disparam
    // "input" no editor; keyup e o vigia de 300 ms cobrem esses casos.
    window.addEventListener(
      "keyup",
      function (evento) {
        if (!caminhoTemCampo(evento)) return;
        agendarAnalise();
      },
      true,
    );

    window.addEventListener(
      "keydown",
      function (evento) {
        if (estado.modalAberto) {
          if (evento.key === "Escape") {
            evento.preventDefault();
            fecharModal();
          }
          return;
        }
        if (evento.key === "Escape" && estado.bannerVisivel) {
          estado.bannerOculto = true;
          renderizarBanner();
          return;
        }
        if (evento.key !== "Enter" || evento.shiftKey || evento.ctrlKey || evento.metaKey || evento.altKey) {
          return;
        }
        if (!monitoramentoAtivo() || !estado.campo) return;
        if (!caminhoTemCampo(evento)) return;
        tratarIntencaoDeEnvio(evento, null);
      },
      true,
    );

    window.addEventListener(
      "click",
      function (evento) {
        if (estado.permitirEnvio || estado.modalAberto) return;
        if (!monitoramentoAtivo() || !estado.site || !estado.campo) return;
        var botao = encontrarBotaoEnvio(caminhoDoEvento(evento));
        if (!botao) return;
        tratarIntencaoDeEnvio(evento, botao);
      },
      true,
    );

    window.addEventListener("paste", aoColar, true);
    window.addEventListener("drop", aoSoltar, true);

    // Anexos escolhidos pelo clipe de papel também passam pela análise local.
    // `input` cobre ferramentas que só disparam esse evento ao escolher o
    // arquivo; o WeakSet de arquivos lidos impede análise dupla no `change`.
    window.addEventListener("change", aoEscolherArquivo, true);
    window.addEventListener("input", aoEscolherArquivo, true);
    ligarCapturaDeArquivos();
  }

  var ultimaLigacaoCaptura = 0;
  var ultimaBuscaDeRaizes = 0;

  /**
   * Liga o listener de seleção de arquivo em todos os lugares onde o input
   * pode nascer: janela, cada raiz de Shadow DOM aberta e cada input descoberto.
   *
   * `change` não é um evento composto: ele não atravessa a fronteira do Shadow
   * DOM. Sem este registro por raiz/input, a seleção feita pelo clipe de papel
   * em um compositor dentro de Web Component (Copilot) nunca chegava ao
   * Sentinela, embora o texto digitado continuasse sendo analisado.
   */
  function ligarCapturaDeArquivos() {
    if (estado.encerrado) return;
    var agora = Date.now();
    if (agora - ultimaLigacaoCaptura < 800) return;
    ultimaLigacaoCaptura = agora;

    // Descobrir raízes novas varre a página inteira: enquanto nenhuma foi
    // encontrada tenta a cada 800 ms; depois disso, a cada 30 s.
    if (!estado.raizesDeCaptura.length || agora - ultimaBuscaDeRaizes > 30000) {
      ultimaBuscaDeRaizes = agora;
      estado.raizesSombra = coletarRaizesSombra();
      estado.raizesSombra.forEach(function (raiz) {
        if (estado.raizesDeCaptura.indexOf(raiz) >= 0) return;
        try {
          raiz.addEventListener("change", aoEscolherArquivo, true);
          raiz.addEventListener("input", aoEscolherArquivo, true);
          // `click` também não atravessa a fronteira do Shadow DOM em todas as
          // situações: o controle de remover do Copilot é registrado na raiz.
          raiz.addEventListener("click", tratarCliqueDeRemocao, true);
          estado.raizesDeCaptura.push(raiz);
        } catch (erro) {
          /* raiz inacessível */
        }
      });
    }

    if (!estado.entradasDeCaptura) {
      try {
        estado.entradasDeCaptura = new WeakSet();
      } catch (erro) {
        estado.entradasDeCaptura = null;
      }
    }
    consultarCampo('input[type="file"]').forEach(function (entrada) {
      if (estado.entradasDeCaptura) {
        if (estado.entradasDeCaptura.has(entrada)) return;
        estado.entradasDeCaptura.add(entrada);
      }
      try {
        entrada.addEventListener("change", aoEscolherArquivo, true);
        entrada.addEventListener("input", aoEscolherArquivo, true);
      } catch (erro) {
        /* input removido durante a varredura */
      }
    });
  }

  /**
   * Captura os bytes no instante da seleção — antes de a ferramenta esvaziar o
   * input ou recriar o compositor. Cada seleção soma anexos (imagem + PDF); o
   * mesmo arquivo escolhido de novo é ignorado pela chave de origem.
   */
  function aoEscolherArquivo(evento) {
    // O mesmo change chega pelo listener do documento e pelo do próprio input.
    // Sem esta guarda, dois caminhos viram dois anexos idênticos.
    if (evento) {
      if (evento.__sentinelaArquivoTratado) return;
      try {
        evento.__sentinelaArquivoTratado = true;
      } catch (erro) {
        /* evento sem expando permitido */
      }
    }
    var alvo = evento ? evento.target : null;
    if (!alvo || String(alvo.tagName || "").toUpperCase() !== "INPUT") {
      var caminho = caminhoDoEvento(evento);
      for (var i = 0; i < caminho.length; i++) {
        var no = caminho[i];
        if (no && String(no.tagName || "").toUpperCase() === "INPUT") {
          alvo = no;
          break;
        }
      }
    }
    if (!alvo || String(alvo.tagName || "").toUpperCase() !== "INPUT") return;
    if (String(alvo.type || "").toLowerCase() !== "file") return;
    if (!estado.site || !monitoramentoAtivo()) return;

    var arquivos = [];
    try {
      arquivos = Array.prototype.slice.call(alvo.files || []);
    } catch (erro) {
      arquivos = [];
    }
    if (!arquivos.length) return;

    registrarDiagnostico("selecao", { quantidade: arquivos.length, obteveFile: true });
    arquivos.slice(0, MAXIMO_ANEXOS).forEach(function (arquivo) {
      tratarArquivo(arquivo, "arquivo");
    });
  }

  // -------------------------------------------------------------------------
  // Colagem em massa e anexos (imagem, print, PDF)
  // -------------------------------------------------------------------------

  function aoColar(evento) {
    if (!estado.site || !monitoramentoAtivo() || !caminhoNaRegiaoDoCampo(evento)) return;
    var dados = evento.clipboardData;
    if (!dados) return;

    var arquivos = Array.prototype.slice.call(dados.files || []);
    if (arquivos.length === 0 && dados.items) {
      for (var i = 0; i < dados.items.length; i++) {
        if (dados.items[i].kind === "file") {
          var arquivo = dados.items[i].getAsFile();
          if (arquivo) arquivos.push(arquivo);
        }
      }
    }
    if (arquivos.length > 0) {
      // O evento de colagem não prova anexação: o arquivo só entra na
      // composição quando a ferramenta o desenha (chip/miniatura). Nada é
      // consumido aqui — sem preventDefault, sem stopPropagation —, então a
      // colagem nativa do editor continua funcionando.
      arquivos.forEach(function (arquivo) {
        tratarArquivo(arquivo, "colar", { provisorio: true });
      });
    }

    var texto = "";
    try {
      texto = dados.getData("text/plain") || dados.getData("text") || "";
    } catch (erro) {
      texto = "";
    }

    // Marca a colagem: a análise seguinte recalcula o bloco extenso com o
    // texto real do campo — inclusive quando o novo texto substitui o antigo.
    estado.colagemEm = Date.now();
    estado.bannerOculto = false;
    estado.assinaturaBanner = "";
    // A página insere o conteúdo logo após o evento: analisa em seguida e de
    // novo pelo vigia, se o site demorar a montar o texto.
    if (texto) setTimeout(analisarAgora, 60);
    else agendarAnalise(60);
  }

  function aoSoltar(evento) {
    if (!estado.site || !monitoramentoAtivo() || !caminhoNaRegiaoDoCampo(evento)) return;
    var dados = evento.dataTransfer;
    if (!dados || !dados.files || dados.files.length === 0) return;
    // Soltar um arquivo também é intenção: vale se a ferramenta desenhar o
    // anexo no compositor.
    Array.prototype.slice.call(dados.files).forEach(function (arquivo) {
      tratarArquivo(arquivo, "soltar", { provisorio: true });
    });
  }

  // -------------------------------------------------------------------------
  // Registro do alerta (somente metadados)
  // -------------------------------------------------------------------------
  function calcularOrigem() {
    var temImagem = estado.anexos.some(function (anexo) {
      return !anexo.provisorio && anexo.tipo === "imagem";
    });
    var temPdf = estado.anexos.some(function (anexo) {
      return !anexo.provisorio && anexo.tipo === "pdf";
    });
    if (temImagem && temPdf) return "anexo";
    if (temImagem) return "imagem";
    if (temPdf) return "pdf";
    if (estado.colagem) return "colagem";
    return "texto";
  }

  function criarSnapshot(analise) {
    var origem = calcularOrigem();
    var deteccoes = (analise.deteccoes || []).map(function (deteccao) {
      return {
        tipo_detectado: deteccao.tipo,
        risco: deteccao.risco,
        area: deteccao.area,
      };
    });
    return {
      nivel: analise.nivel,
      deteccoes: deteccoes,
      origem: origem,
      assinatura:
        impressao(estado.textoAnalisado) +
        "|" +
        analise.nivel +
        "|" +
        origem +
        "|" +
        deteccoes
          .map(function (item) {
            return item.tipo_detectado;
          })
          .join(","),
    };
  }

  function registrar(acao, snapshot) {
    if (!monitoramentoAtivo()) return;

    var dados = snapshot || criarSnapshot(estado.analise);
    var chave = dados.assinatura + "|" + acao;
    if (
      estado.ultimoRegistro &&
      estado.ultimoRegistro.chave === chave &&
      Date.now() - estado.ultimoRegistro.em < 3500
    ) {
      return;
    }
    estado.ultimoRegistro = { chave: chave, em: Date.now() };

    var alerta = {
      evento_id: criarId(),
      origem: dados.origem,
      data_hora: new Date().toISOString(),
      site: hostNormalizado(),
      departamento: estado.settings.departamento || "Não informado",
      colaborador: estado.settings.colaborador || null,
      nivel_risco: dados.nivel,
      tipos_detectados: dados.deteccoes,
      acao: acao,
    };

    if (!contextoAtivo()) {
      encerrarPorAtualizacao();
      return;
    }

    var enviou = false;
    try {
      chrome.runtime.sendMessage({ tipo: "REGISTRAR_ALERTA", alerta: alerta }, function (resposta) {
        if (chrome.runtime.lastError) {
          if (ehContextoInvalido(chrome.runtime.lastError)) encerrarPorAtualizacao();
          return;
        }
        if (resposta && resposta.ok === false) {
          console.info("[Sentinela] servidor indisponível: alerta não registrado.");
        }
      });
      enviou = true;
    } catch (erro) {
      if (ehContextoInvalido(erro)) {
        encerrarPorAtualizacao();
        return;
      }
      console.info("[Sentinela] não foi possível contatar o service worker.", erro);
    }

    return enviou;
  }

  // -------------------------------------------------------------------------
  // Mudanças de configuração feitas nas opções/popup
  // -------------------------------------------------------------------------

  chrome.runtime.onMessage.addListener(function (mensagem, remetente, responder) {
    if (estado.encerrado || !contextoAtivo()) return;
    // O popup pergunta à aba ativa, em vez de confiar apenas no último estado
    // gravado: a resposta sempre reflete o DOM deste instante.
    if (mensagem && mensagem.tipo === "VERIFICAR_CAMPO") {
      localizarCampo();
      var siteAtual = estado.site;
      var ativo = Boolean(siteAtual) && monitoramentoAtivo();
      if (typeof responder === "function") {
        responder({
          ok: true,
          site: siteAtual ? siteAtual.nome || "" : "",
          encontrado: ativo ? Boolean(estado.campo) : null,
        });
      }
      return;
    }
    if (mensagem && mensagem.tipo === "DIAGNOSTICO_ANEXOS") {
      // Diagnóstico sob demanda (console/popup). Contém apenas metadados de
      // captura e processamento: nenhum conteúdo, nome ou texto extraído.
      if (typeof responder === "function") {
        var leitura = regiaoDoCompositorDetalhada();
        var eventos = estado.diagnosticoAnexos.slice(-400);
        // Rastreamento de UM anexo: o último registro de imagem (ou o último
        // anexo registrado). Permite copiar só o ciclo pedido, sem misturar
        // outros arquivos da mesma sessão.
        var focoId = "";
        var focoCartao = "";
        for (var fi = eventos.length - 1; fi >= 0; fi--) {
          if (
            eventos[fi].anexo &&
            eventos[fi].tipo === "imagem" &&
            String(eventos[fi].anexo).indexOf("pend-") !== 0
          ) {
            focoId = eventos[fi].anexo;
            break;
          }
        }
        if (!focoId) {
          for (var fj = eventos.length - 1; fj >= 0; fj--) {
            if (
              eventos[fj].anexo &&
              String(eventos[fj].anexo).indexOf("pend-") !== 0
            ) {
              focoId = eventos[fj].anexo;
              break;
            }
          }
        }
        // Sem registro lógico (falha antes da criação), o foco precisa seguir
        // o cartão da última imagem: é o que mostra a primeira etapa que falhou.
        if (!focoId) {
          for (var fc = eventos.length - 1; fc >= 0; fc--) {
            if (eventos[fc].tipo === "imagem" && eventos[fc].cartao) {
              focoCartao = eventos[fc].cartao;
              focoId = "pend-" + impressao(focoCartao).slice(0, 12);
              break;
            }
          }
        }
        var eventosDoFoco = focoId
          ? eventos.filter(function (item) {
              if (item.anexo === focoId) return true;
              if (focoCartao && item.cartao === focoCartao) return true;
              return false;
            })
          : [];
        responder({
          ok: true,
          build: DIAG_BUILD,
          adaptador: adaptadorAtual().id,
          anexosLogicos: estado.anexos.length,
          composicao: {
            desenhados: composicao.contagemAnterior,
            confiavel: composicao.regiaoConfiavel,
            pendentes: (estado.pendentesVisuais || []).length,
            naoVerificado: Boolean(estado.anexoNaoVerificado),
            pendentesDetalhe: (estado.pendentesVisuais || []).map(function (pendente) {
              return {
                chave: pendente.chave,
                tipo: pendente.tipo,
                estado: pendente.falha && pendente.falha.definitiva
                  ? "nao-verificado"
                  : estado.anexoNaoVerificado
                    ? "nao-verificado"
                    : "aguardando",
                etapa: pendente.falha ? pendente.falha.etapa : "",
                motivoTecnico: pendente.falha ? pendente.falha.motivo : "",
                erroTecnico: pendente.falha ? pendente.falha.erroTecnico : "",
                fontesTentadas: pendente.falha ? pendente.falha.fontesTentadas : "",
              };
            }),
            registros: estado.anexos.map(function (registro) {
              return {
                id: registro.id,
                tipo: registro.tipo,
                via: registro.via,
                estado: estadoDoRegistro(registro),
                estadoUpload: registro.estadoUpload || "",
                origemBytes: registro.origemBytes || "",
                arquivoOriginal: Boolean(registro.arquivoOriginal),
                nomeDisponivel: Boolean(registro.nome && !registro.nomeGenerico),
                erroTecnico:
                  registro.erroTecnico || (registro.erro ? sanitizarErroTecnico(registro.erro) : ""),
                etapaFalha: registro.etapaFalha || "",
                motivoTecnico: registro.motivoTecnico || "",
              };
            }),
            censo: censoDoCompositor(leitura.regiao),
          },
          foco: { anexo: focoId, cartao: focoCartao, eventos: eventosDoFoco },
          eventos: eventos,
        });
      }
      return;
    }
    if (!mensagem || mensagem.tipo !== "CONFIG_ATUALIZADA" || !mensagem.cache) return;
    // O service worker envia a política logo após sincronizar; a aba aberta
    // aplica na hora, sem esperar o próximo ciclo de armazenamento/alarme.
    aplicarConfig(mensagem.cache);
  });

  chrome.storage.onChanged.addListener(function (mudancas, area) {
    if (estado.encerrado || !contextoAtivo()) return;
    if (area !== "local") return;

    if (mudancas.diagnosticoAnexos) {
      estado.diagnosticoAtivo = Boolean(mudancas.diagnosticoAnexos.newValue);
    }

    if (mudancas.temaExtensao || mudancas.temaExtensaoEm) {
      var tema = mudancas.temaExtensao ? mudancas.temaExtensao.newValue : estado.tema;
      var em = mudancas.temaExtensaoEm
        ? Number(mudancas.temaExtensaoEm.newValue) || 0
        : Date.now();
      aplicarTema(tema, em);
    }

    if (mudancas.configuracao) {
      estado.settings = configuracaoLocal(mudancas.configuracao.newValue);
      // Preserva a política do último cache, já que ela não está mais no
      // armazenamento local editável.
      if (estado.config.monitoramentoAtivo !== undefined) {
        estado.settings.monitoramentoAtivo = estado.config.monitoramentoAtivo;
      }
      if (Array.isArray(estado.config.sitesAtivos)) {
        estado.settings.sitesAtivos = estado.config.sitesAtivos.slice();
      }
      if (!monitoramentoAtivo()) {
        // Desligar o monitoramento fecha o aviso e o modal na hora, inclusive
        // com a página já aberta; nada mais é bloqueado no envio.
        estado.textoAnalisado = "";
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
        estado.snapshotPendente = null;
        limparComposicao("monitoramento desligado");
        estado.colagem = null;
        estado.bannerOculto = false;
        clearTimeout(estado.limpandoPrompt);
        estado.limpandoPrompt = null;
        removerInterface();
        return;
      }
      if (estado.host) estado.host.style.display = "";
      garantirMonitoramento();
      localizarCampo();
    }

    if (mudancas.cacheConfig && mudancas.cacheConfig.newValue) {
      aplicarConfig(mudancas.cacheConfig.newValue);
      if (!monitoramentoAtivo()) {
        estado.textoAnalisado = "";
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
        estado.snapshotPendente = null;
        limparComposicao("monitoramento desligado");
        estado.colagem = null;
        estado.bannerOculto = false;
        clearTimeout(estado.limpandoPrompt);
        estado.limpandoPrompt = null;
        removerInterface();
        return;
      }
      if (estado.host) estado.host.style.display = "";
      garantirMonitoramento();
      localizarCampo();
    }
  });

  iniciar();
})();
