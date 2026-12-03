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
  var ROTULOS_ANEXO = { imagem: "Imagem", pdf: "PDF" };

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
  var DEBOUNCE = 250;
  var INTERVALO_VIGIA = 1000; // rede de segurança para editores que não avisam mudanças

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
    // Files que o colaborador escolheu no input e que ainda estão ali. É o
    // que autoriza tratar um File sem chip desenhado como anexo; a marca sai
    // quando o anexo deixa o compositor, para o File retido pela ferramenta
    // não ressuscitar o risco.
    arquivosEscolhidos: {},
    // Anexo visível no compositor que ainda não teve os bytes capturados.
    anexosPendentesDesde: 0,
    anexoNaoVerificado: false,
    ultimaVarreduraAnexos: 0,
    // Leituras seguidas do compositor sem nenhum anexo. Uma leitura de uma
    // região não reconhecida não basta para derrubar um anexo recém-anexado.
    leiturasSemAnexo: 0,
    raizesDeCaptura: [],
    entradasDeCaptura: null,
    diagnosticoAnexos: [],
    diagnosticoAtivo: false,
    raizesSombra: [],
    varreduraEm: 0,
    urlAtual: location.href,
    observador: null,
    localizarTimer: null,
    posicaoTimer: null,
    vigias: [],
    encerrado: false,
    interfaceIniciada: false,
    eventosRegistrados: false,
    sincronizacaoIniciada: false,
    sincronizacaoTimer: null,
    limpandoPrompt: null,
    promptVazioEm: 0,
    timerAjudaEnvio: null,
    textoIgnorado: "",
    ignorarTextoAte: 0,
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
   * (anel de 60 eventos) e só vai ao console quando o modo de diagnóstico é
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
    estado.diagnosticoAnexos.push(item);
    if (estado.diagnosticoAnexos.length > 60) estado.diagnosticoAnexos.shift();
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

  /**
   * URL de um recurso da extensão. Depois de a extensão ser recarregada, o
   * script antigo continua na página mas `getURL` lança "Extension context
   * invalidated" — e isso interrompia a montagem do aviso no meio.
   */
  function urlDaExtensao(caminho) {
    if (!contextoAtivo()) return "";
    try {
      return chrome.runtime.getURL(caminho);
    } catch (erro) {
      return "";
    }
  }

  /** `chrome.storage.local.get` sem estourar em um contexto já invalidado. */
  function lerArmazenamento(chaves, aoLer) {
    if (!contextoAtivo()) return;
    try {
      chrome.storage.local.get(chaves, function (dados) {
        if (chrome.runtime.lastError) return;
        aoLer(dados || {});
      });
    } catch (erro) {
      /* extensão recarregada: o service worker reinjeta o script na aba */
    }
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

    // Remove uma interface órfã de uma injeção/versão anterior antes de decidir
    // se esta aba deve ou não continuar monitorada.
    var antigo = document.getElementById("sentinela-governanca-host");
    if (antigo) antigo.remove();

    iniciarAtualizacaoAoVivo();
    lerArmazenamento(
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

    // Alguns sites montam o editor apenas após interação do usuário.
    estado.vigias.push(setInterval(localizarCampo, 1500));
    // Gemini e Copilot às vezes trocam o conteúdo do editor sem disparar
    // "input" na janela. Este vigia compara o texto a cada 1 s; o evento
    // input/MutationObserver continua sendo o caminho rápido.
    estado.vigias.push(setInterval(vigiarTexto, INTERVALO_VIGIA));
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

  function blobDaImagem(imagem) {
    return new Promise(function (resolver) {
      function converter() {
        try {
          var largura = imagem.naturalWidth || imagem.width;
          var altura = imagem.naturalHeight || imagem.height;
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
          contexto.drawImage(imagem, 0, 0);
          canvas.toBlob(function (blob) {
            resolver(blob || null);
          }, "image/png");
        } catch (erro) {
          resolver(null);
        }
      }

      if (imagem.complete && imagem.naturalWidth) {
        converter();
        return;
      }
      imagem.addEventListener("load", converter, { once: true });
      imagem.addEventListener(
        "error",
        function () {
          resolver(null);
        },
        { once: true },
      );
      setTimeout(function () {
        if (!imagem.complete || !imagem.naturalWidth) converter();
      }, 1200);
    });
  }

  /**
   * Região onde o compositor desenha os anexos. Sobe pelo DOM — inclusive
   * Shadow DOM — até um contêiner de composição conhecido; se não achar, usa o
   * formulário mais próximo. É essa região que permite afirmar "não há mais
   * anexo aqui" sem olhar a página inteira.
   */
  /**
   * Formulário ou fieldset que envolve o editor — o contêiner onde a ferramenta
   * desenha a faixa de anexos. Sobe pelo DOM inclusive através de Shadow DOM
   * (`closest` pararia na fronteira da raiz sombra).
   */
  function ancestralDeComposicao(campo) {
    var no = campo;
    for (var passos = 0; no && no.nodeType === 1 && passos < 12; passos++) {
      var etiqueta = String(no.tagName || "").toUpperCase();
      if (etiqueta === "FORM" || etiqueta === "FIELDSET") return no;
      no = paiNoDom(no);
    }
    return null;
  }

  /**
   * Região do compositor e se ela é confiável para afirmar "não há anexo".
   *
   * `confiavel` é verdadeiro quando a região veio de um contêiner de composição
   * conhecido ou do formulário/fieldset do editor. No Claude o editor é o
   * `ProseMirror` e os chips ficam no `fieldset`, fora do pai direto dele: usar
   * só o pai próximo deixava o anexo invisível e a análise era descartada no
   * segundo seguinte.
   */
  function regiaoDoCompositorDetalhada() {
    var campo = estado.campo;
    if (!campo) return { regiao: null, confiavel: false };
    var no = campo;
    var encontrada = null;
    for (var passos = 0; no && no.nodeType === 1 && passos < 8; passos++) {
      for (var i = 0; i < REGIOES_DE_COMPOSITOR.length; i++) {
        try {
          if (no.matches(REGIOES_DE_COMPOSITOR[i])) {
            encontrada = no;
            break;
          }
        } catch (erro) {
          /* seletor sem suporte */
        }
      }
      no = paiNoDom(no);
    }
    // A região mais externa é a que contém o editor E os chips de anexo. No
    // Gemini, o ancestral mais interno (rich-textarea) deixaria o chip de fora.
    if (encontrada) return { regiao: encontrada, confiavel: true };
    var formulario = ancestralDeComposicao(campo);
    if (formulario) return { regiao: formulario, confiavel: true };
    // Sem contêiner conhecido, sobe um nível além do pai para alcançar a faixa
    // de anexos — mas nunca até a conversa inteira (anexo de mensagem antiga).
    var pai = paiNoDom(campo);
    var acima = pai ? paiNoDom(pai) : null;
    var regiao =
      acima && acima.nodeType === 1 && !/^(BODY|HTML|MAIN)$/i.test(String(acima.tagName || ""))
        ? acima
        : pai;
    return {
      regiao: regiao && regiao.nodeType === 1 ? regiao : null,
      confiavel: false,
    };
  }

  function regiaoDoCompositor() {
    return regiaoDoCompositorDetalhada().regiao;
  }

  var NOME_DE_ARQUIVO =
    /^[^\s/\\]{1,80}\.(pdf|png|jpe?g|webp|gif|bmp|heic|heif|tiff?|docx?|xlsx?|pptx?|csv|txt|md|json|zip|rar|7z)$/i;
  var NOME_DENTRO_DE_TEXTO =
    /([^\s/\\]{1,80}\.(?:pdf|png|jpe?g|webp|gif|bmp|heic|heif|tiff?))(?=$|[^\w.])/i;
  var EXTENSOES_IMAGEM = /\.(png|jpe?g|webp|gif|bmp|heic|heif|tiff?)$/i;
  var NOME_GENERICO_IMAGEM = "imagem-anexada.png";

  /** Nome de arquivo mostrado no compositor, quando o texto é mesmo um nome. */
  function nomeDeArquivoVisivel(texto) {
    var limpo = String(texto || "")
      .trim()
      .replace(/\s+/g, " ");
    if (!limpo || limpo.length > 160) return "";
    if (NOME_DE_ARQUIVO.test(limpo)) return limpo;
    // O chip costuma trazer nome + tamanho + "×": o nome está no meio.
    var achado = limpo.match(NOME_DENTRO_DE_TEXTO);
    return achado ? achado[1] : "";
  }

  function tipoPeloNome(nome) {
    if (!nome) return "";
    if (EXTENSOES_IMAGEM.test(nome)) return "imagem";
    if (/\.pdf$/i.test(nome)) return "pdf";
    return "";
  }

  function chaveDoArquivo(arquivo) {
    return "arquivo:" + arquivo.name + ":" + arquivo.size + ":" + arquivo.lastModified;
  }

  function nomeParaComparacao(nome) {
    return String(nome || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ");
  }

  /** Nome igual ou truncado pela própria ferramenta ("relatório-2….pdf"). */
  function nomeCombina(nomeDoItem, nomeDoAnexo) {
    var item = nomeParaComparacao(nomeDoItem)
      .replace(/…$/, "")
      .replace(/\.{3}$/, "");
    var anexo = nomeParaComparacao(nomeDoAnexo);
    if (!item || !anexo) return false;
    if (item === anexo) return true;
    return item.length >= 6 && anexo.indexOf(item) === 0;
  }

  var CHIPS_DE_ANEXO =
    '[data-testid*="attachment" i], [data-testid*="file" i], ' +
    '[data-test-id*="attachment" i], [data-test-id*="file" i], ' +
    '[class*="attachment" i], [class*="file-chip" i], [class*="file-preview" i], ' +
    '[class*="anexo" i], [aria-label*="ttach" i]';

  /**
   * Lê o compositor e devolve o que está anexado AGORA — um item por anexo.
   *
   * Cada ferramenta desenha o mesmo anexo de mais de uma forma: um chip com o
   * nome, uma miniatura dentro dele e o próprio File que o input ainda guarda.
   * Contar cada rastro como um anexo era o que fazia uma única imagem aparecer
   * duas ou três vezes no aviso. Aqui o chip/miniatura define o anexo e o File
   * só empresta os bytes.
   *
   * O "?" existe porque uma leitura vazia não prova ausência: o DOM pode ter
   * sido recriado no meio da leitura. Só "nao" autoriza concluir que o
   * compositor está vazio.
   */
  function inspecionarAnexosVisiveis() {
    if (!estado.campo) {
      return { estado: "?", motivo: "sem campo", itens: [], confiavel: false };
    }
    var detalheDaRegiao = regiaoDoCompositorDetalhada();
    var regiao = detalheDaRegiao.regiao;
    if (!regiao) {
      return { estado: "?", motivo: "sem região", itens: [], confiavel: false };
    }

    try {
      var itens = [];
      var aceitos = [];

      function coberto(elemento) {
        for (var i = 0; i < aceitos.length; i++) {
          if (aceitos[i] === elemento || aceitos[i].contains(elemento)) return true;
        }
        return false;
      }

      /** Um rastro do anexo, sem contar duas vezes o mesmo anexo. */
      function aceitar(elemento, item) {
        if (coberto(elemento)) return false;
        if (item.nome) {
          for (var i = 0; i < itens.length; i++) {
            if (!itens[i].interface || itens[i].tipo !== item.tipo) continue;
            if (itens[i].nome && nomeCombina(itens[i].nome, item.nome)) return false;
          }
        }
        aceitos.push(elemento);
        itens.push(item);
        return true;
      }

      // 1. O chip (contêiner do anexo) vem primeiro: a miniatura e o nome
      //    dentro dele são o mesmo anexo, não dois.
      var candidatos = [];
      try {
        var lista = regiao.querySelectorAll(CHIPS_DE_ANEXO);
        for (var i = 0; i < lista.length; i++) candidatos.push(lista[i]);
      } catch (erro) {
        candidatos = [];
      }
      var chips = candidatos.filter(function (elemento) {
        var dentro = 0;
        for (var j = 0; j < candidatos.length; j++) {
          if (candidatos[j] !== elemento && elemento.contains(candidatos[j])) dentro++;
        }
        // Contêiner com vários chips é a lista de anexos, não um anexo.
        return dentro <= 1;
      });
      for (var c = 0; c < chips.length; c++) {
        var chip = chips[c];
        if (chip === estado.campo || estado.campo.contains(chip)) continue;
        if (!elementoVisivel(chip)) continue;
        // Anexo citado em uma mensagem da conversa não está no prompt.
        if (emRegiaoDeMensagem(chip)) continue;
        var rotulo =
          nomeDeArquivoVisivel(chip.getAttribute("title")) ||
          nomeDeArquivoVisivel(chip.getAttribute("aria-label")) ||
          nomeDeArquivoVisivel(chip.textContent);
        var miniatura = chip.querySelector('img[src^="blob:"], img[src^="data:image"]');
        aceitar(chip, {
          chave: miniatura
            ? "preview:" + (miniatura.currentSrc || miniatura.src || "")
            : rotulo
              ? "nome:" + nomeParaComparacao(rotulo)
              : "",
          chaveArquivo: "",
          nome: rotulo,
          tipo: miniatura ? "imagem" : tipoPeloNome(rotulo),
          interface: true,
          elemento: miniatura || chip,
          arquivo: null,
        });
      }

      // 2. Miniaturas sem chip em volta.
      var miniaturas = regiao.querySelectorAll('img[src^="blob:"], img[src^="data:image"]');
      for (var m = 0; m < miniaturas.length; m++) {
        var imagem = miniaturas[m];
        if (estado.campo.contains(imagem)) continue;
        if (emRegiaoDeMensagem(imagem)) continue;
        var medidas = imagem.getBoundingClientRect();
        if (medidas.width < 24 || medidas.height < 24) continue;
        aceitar(imagem, {
          chave: "preview:" + (imagem.currentSrc || imagem.src || ""),
          chaveArquivo: "",
          nome: nomeDeArquivoVisivel(imagem.getAttribute("alt")),
          tipo: "imagem",
          interface: true,
          elemento: imagem,
          arquivo: null,
        });
      }

      // 3. Nome do arquivo sem miniatura (PDF). Só elementos pequenos e fora
      //    do editor: um nome citado no texto digitado não é anexo.
      var rotulados = regiao.querySelectorAll("span, div, p, a, button, li");
      for (var t = 0; t < rotulados.length && t < 300; t++) {
        var no = rotulados[t];
        if (no === estado.campo || estado.campo.contains(no) || no.isContentEditable) continue;
        if (emRegiaoDeMensagem(no)) continue;
        var nomeNo =
          nomeDeArquivoVisivel(no.getAttribute("title")) ||
          nomeDeArquivoVisivel(no.getAttribute("aria-label"));
        if (!nomeNo) {
          if (no.childElementCount > 2) continue;
          nomeNo = nomeDeArquivoVisivel(no.textContent);
        }
        if (!nomeNo) continue;
        aceitar(no, {
          chave: "nome:" + nomeParaComparacao(nomeNo),
          chaveArquivo: "",
          nome: nomeNo,
          tipo: tipoPeloNome(nomeNo),
          interface: true,
          elemento: no,
          arquivo: null,
        });
      }

      // 4. O File do input empresta os bytes para o anexo desenhado. Um File
      //    por anexo; o que sobrar só conta como anexo se o colaborador o
      //    escolheu (a ferramenta pode ainda não ter desenhado o chip) — um
      //    File retido depois da remoção não pode ressuscitar o anexo.
      var presentes = {};
      consultarCampo('input[type="file"]').forEach(function (entrada) {
        var arquivos = entrada.files;
        if (!arquivos || !arquivos.length) return;
        for (var a = 0; a < arquivos.length && a < MAXIMO_ANEXOS; a++) {
          var arquivo = arquivos[a];
          var tipo = classificarArquivo(arquivo) || "";
          if (!tipo) continue;
          var chave = chaveDoArquivo(arquivo);
          presentes[chave] = true;
          var casado = -1;
          for (var j = 0; j < itens.length; j++) {
            if (itens[j].arquivo || itens[j].tipo !== tipo) continue;
            if (casado < 0) casado = j;
            if (itens[j].nome && nomeCombina(itens[j].nome, arquivo.name)) {
              casado = j;
              break;
            }
          }
          if (casado >= 0) {
            itens[casado].arquivo = arquivo;
            itens[casado].chaveArquivo = chave;
            if (!itens[casado].nome) itens[casado].nome = String(arquivo.name || "");
            continue;
          }
          if (!estado.arquivosEscolhidos[chave]) continue;
          itens.push({
            chave: chave,
            chaveArquivo: chave,
            nome: String(arquivo.name || ""),
            tipo: tipo,
            interface: false,
            elemento: null,
            arquivo: arquivo,
          });
        }
      });
      Object.keys(estado.arquivosEscolhidos).forEach(function (chave) {
        if (!presentes[chave]) delete estado.arquivosEscolhidos[chave];
      });

      if (itens.length) {
        return {
          estado: "sim",
          motivo: "anexo no compositor",
          itens: itens,
          confiavel: detalheDaRegiao.confiavel,
        };
      }
      return {
        estado: "nao",
        motivo: "compositor sem anexo",
        itens: [],
        confiavel: detalheDaRegiao.confiavel,
      };
    } catch (erro) {
      return { estado: "?", motivo: "falha ao inspecionar", itens: [], confiavel: false };
    }
  }

  /**
   * O anexo saiu do compositor. O File que a ferramenta reteve no input
   * continua ali, mas não representa mais uma escolha do colaborador.
   */
  function soltarAnexo(anexo) {
    if (!anexo || !anexo.chaveOrigem) return;
    delete estado.arquivosEscolhidos[anexo.chaveOrigem];
  }

  /** Anexo visível no compositor cujos bytes só existem na miniatura. */
  function capturarImagemDoItem(item) {
    var elemento = item.elemento;
    if (!elemento || elemento.dataset.sentinelaAnexoLido === "1") return false;
    elemento.dataset.sentinelaAnexoLido = "1";
    var chave = item.chave || "preview:" + (elemento.currentSrc || elemento.src || "");
    var nome = item.nome || NOME_GENERICO_IMAGEM;
    blobDaImagem(elemento).then(function (blob) {
      if (!blob || !blob.size || blob.size > LIMITE_ARQUIVO) {
        elemento.dataset.sentinelaAnexoLido = "";
        return;
      }
      try {
        var arquivo = new File([blob], nome, { type: blob.type || "image/png" });
        tratarArquivo(arquivo, "preview", chave);
      } catch (erro) {
        elemento.dataset.sentinelaAnexoLido = "";
      }
    });
    return true;
  }

  /**
   * Espelha nos anexos analisados o que o compositor mostra agora.
   *
   * Sem histórico: o anexo que saiu do compositor deixa de somar risco no
   * mesmo instante, e o que entrou é analisado de novo (inclusive o mesmo
   * arquivo anexado outra vez). Como cada item da inspeção corresponde a um
   * anexo físico, um único arquivo nunca vira dois riscos.
   */
  function reconciliarAnexos(itens) {
    var agora = Date.now();
    var dono = [];
    var posicao = {};

    function reivindicar(anexo, teste) {
      for (var i = 0; i < itens.length; i++) {
        if (dono[i]) continue;
        if (!teste(itens[i])) continue;
        dono[i] = anexo;
        posicao[anexo.id] = i;
        return true;
      }
      return false;
    }

    // 1. Mesma origem (chave do File ou da miniatura).
    estado.anexos.forEach(function (anexo) {
      if (!anexo.chaveOrigem) return;
      reivindicar(anexo, function (item) {
        return item.chave === anexo.chaveOrigem || item.chaveArquivo === anexo.chaveOrigem;
      });
    });
    // 2. Mesmo nome, mesmo truncado pela ferramenta.
    estado.anexos.forEach(function (anexo) {
      if (posicao[anexo.id] !== undefined) return;
      reivindicar(anexo, function (item) {
        return Boolean(item.nome) && nomeCombina(item.nome, anexo.nome);
      });
    });
    // 3. Mesmo tipo, na ordem em que o compositor desenha.
    estado.anexos.forEach(function (anexo) {
      if (posicao[anexo.id] !== undefined) return;
      reivindicar(anexo, function (item) {
        return item.tipo === anexo.tipo;
      });
    });

    var antes = estado.anexos.length;
    estado.anexos = estado.anexos.filter(function (anexo) {
      var i = posicao[anexo.id];
      if (i === undefined) {
        soltarAnexo(anexo);
        registrarDiagnostico("removido", { motivo: "fora do compositor", tipo: anexo.tipo });
        return false;
      }
      var item = itens[i];
      if (item.interface) {
        anexo.vistoNaInterface = agora;
        if (item.nome && (!anexo.nome || anexo.nome === NOME_GENERICO_IMAGEM)) {
          anexo.nome = item.nome;
        }
        return true;
      }
      if (anexo.vistoNaInterface) {
        // A ferramenta reteve o File no input, mas o anexo não está mais
        // desenhado: ele saiu do prompt.
        soltarAnexo(anexo);
        registrarDiagnostico("removido", { motivo: "arquivo retido no input", tipo: anexo.tipo });
        return false;
      }
      return true;
    });

    var criados = 0;
    itens.forEach(function (item, i) {
      if (dono[i] || estado.anexos.length + criados >= MAXIMO_ANEXOS) return;
      if (item.arquivo) {
        if (tratarArquivo(item.arquivo, "input", item.chaveArquivo)) criados++;
        return;
      }
      if (item.tipo === "imagem" && item.elemento) {
        if (capturarImagemDoItem(item)) criados++;
      }
    });

    if (estado.anexos.length !== antes || criados) agendarAnalise(0);
  }

  function compositorTemAnexoVisivel() {
    return inspecionarAnexosVisiveis().estado === "sim";
  }

  /**
   * Anexo visível sem bytes disponíveis é uma pendência real, não "sem risco".
   * Enquanto o prazo não estoura o envio espera; depois, o anexo é declarado
   * não verificado e o colaborador é informado — sem prender o envio para
   * sempre e sem afirmar que o arquivo está limpo.
   */
  function avaliarPendenciaDeAnexo(inspecao) {
    if (!monitoramentoAtivo() || !estado.campo) return;

    if (inspecao.estado !== "sim" || estado.anexos.length >= inspecao.itens.length) {
      estado.anexosPendentesDesde = 0;
      estado.anexoNaoVerificado = false;
      return;
    }

    var agora = Date.now();
    if (!estado.anexosPendentesDesde) {
      estado.anexosPendentesDesde = agora;
      registrarDiagnostico("anexo-visivel-sem-bytes", {
        motivo: inspecao.motivo,
        itens: inspecao.itens.length,
      });
      estado.bannerOculto = false;
      estado.assinaturaBanner = "";
      agendarAnalise(0);
    }

    if (agora - estado.anexosPendentesDesde < PRAZO_CAPTURA_VISUAL) return;
    if (estado.anexoNaoVerificado) return;
    estado.anexoNaoVerificado = true;
    registrarDiagnostico("anexo-nao-verificado", { prazo: PRAZO_CAPTURA_VISUAL });
    estado.bannerOculto = false;
    estado.assinaturaBanner = "";
    agendarAnalise(0);
  }

  function avaliarAnexosVisiveis() {
    if (!monitoramentoAtivo() || !estado.campo) return;
    avaliarPendenciaDeAnexo(inspecionarAnexosVisiveis());
  }

  /**
   * Mantém a análise igual ao que o compositor mostra agora. Chamado pelo
   * vigia de 1 s e logo depois de uma mudança no DOM (remover o anexo pelo
   * botão da própria ferramenta não gera evento de arquivo).
   */
  function sincronizarAnexosComCompositor() {
    if (!estado.site || estado.site.custom || !monitoramentoAtivo()) return;
    estado.ultimaVarreduraAnexos = Date.now();

    var inspecao = inspecionarAnexosVisiveis();
    if (inspecao.estado === "?") return;

    // Uma leitura de uma região não reconhecida não prova ausência. Só a
    // segunda leitura seguida derruba um anexo que ainda não foi desenhado na
    // tela; antes, um chip fora da região apagava a análise recém-feita.
    if (inspecao.estado === "nao") estado.leiturasSemAnexo += 1;
    else estado.leiturasSemAnexo = 0;
    var ausenciaConfirmada =
      Boolean(inspecao.confiavel) || estado.leiturasSemAnexo >= 2;

    if (inspecao.estado === "nao") {
      // Compositor sem nada anexado. Anexo que já foi desenhado saiu do
      // prompt agora; anexo que nunca apareceu na tela (a ferramenta pode não
      // desenhar) permanece enquanto o File ainda estiver no input.
      var nosInputs = {};
      consultarCampo('input[type="file"]').forEach(function (entrada) {
        var arquivos = entrada.files;
        if (!arquivos) return;
        for (var a = 0; a < arquivos.length; a++) nosInputs[chaveDoArquivo(arquivos[a])] = true;
      });
      var antes = estado.anexos.length;
      estado.anexos = estado.anexos.filter(function (anexo) {
        var naTelaAntes = Boolean(anexo.vistoNaInterface);
        // Veio do seletor de arquivos? Então o File no input é a prova de que
        // ele continua anexado. Colagem/print não passam pelo input.
        var doInput = anexo.via === "arquivo" || anexo.via === "input";
        var aindaNoInput = doInput && nosInputs[anexo.chaveOrigem];
        if (naTelaAntes || (doInput && !aindaNoInput && ausenciaConfirmada)) {
          soltarAnexo(anexo);
          registrarDiagnostico("removido", { motivo: inspecao.motivo, tipo: anexo.tipo });
          return false;
        }
        return true;
      });
      if (estado.anexos.length !== antes) {
        estado.anexosPendentesDesde = 0;
        estado.anexoNaoVerificado = false;
        agendarAnalise(0);
      }
      return;
    }

    reconciliarAnexos(inspecao.itens);
    avaliarPendenciaDeAnexo(inspecao);
  }

  /** Anexos já presentes no compositor: mesma varredura, sem esperar evento. */
  function capturarAnexosExistentes() {
    sincronizarAnexosComCompositor();
  }

  function vigiarTexto() {
    // Extensão recarregada/atualizada com a aba aberta: o script fica órfão e
    // qualquer chamada a chrome.* lança "Extension context invalidated". Em
    // vez de repetir o erro a cada segundo, encerra e libera a aba para a
    // injeção nova assumir.
    if (!contextoAtivo()) {
      encerrarPorAtualizacao();
      return;
    }
    if (!estado.campo || !monitoramentoAtivo()) return;
    sincronizarAnexosComCompositor();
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
      // Anexo removido/adicionado sem evento de arquivo: espelha o compositor
      // logo depois da mudança, sem esperar o vigia de 1 s.
      if (estado.anexos.length && Date.now() - estado.ultimaVarreduraAnexos > 120) {
        sincronizarAnexosComCompositor();
      }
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

  /** Sobe a árvore (inclusive Shadow DOM) procurando uma região de mensagem. */
  function emRegiaoDeMensagem(elemento) {
    var no = elemento;
    var passos = 0;
    while (no && no.nodeType === 1 && passos < 40) {
      for (var i = 0; i < REGIOES_DE_MENSAGEM.length; i++) {
        try {
          if (no.matches(REGIOES_DE_MENSAGEM[i])) return true;
        } catch (erro) {
          /* seletor sem suporte: segue para o próximo */
        }
      }
      no = paiNoDom(no);
      passos++;
    }
    return false;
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
   * Um campo válido é editável e não pertence a uma mensagem da IA nem a um
   * documento/artefato aberto ao lado do chat.
   */
  function campoValido(elemento) {
    if (!elemento || elemento.nodeType !== 1) return false;
    if (emRegiaoDeMensagem(elemento)) return false;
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
        if (!elementoVisivel(elemento)) motivos.push("invisível");
        if (emRegiaoDeMensagem(elemento)) motivos.push("região de mensagem");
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
      estado.anexos = [];
      estado.arquivosEscolhidos = {};
      estado.colagem = null;
      estado.colagemEm = null;
      estado.snapshotPendente = null;
      estado.textoAnalisado = "";
      estado.promptVazioEm = 0;
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      estado.bannerOculto = false;
      if (estado.modalAberto) fecharModal();
      renderizarBanner();
    }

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
      estado.campo = null;
      informarEstadoCampo(false);
      diagnosticarCampoAusente();
      agendarPosicao();
      return;
    }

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
    var pai = estado.campo.parentElement;
    var caminho =
      evento && typeof evento.composedPath === "function"
        ? evento.composedPath()
        : [evento ? evento.target : null];
    for (var i = 0; i < caminho.length; i++) {
      if (caminho[i] === estado.campo || (pai && caminho[i] === pai)) return true;
    }
    return false;
  }

  function lerTexto() {
    return textoDoElemento(estado.campo);
  }

  // -------------------------------------------------------------------------
  // Análise local
  // -------------------------------------------------------------------------

  function agendarAnalise(atraso) {
    estado.bannerOculto = false;
    estado.analisando = true;
    clearTimeout(estado.timer);
    estado.timer = setTimeout(analisar, typeof atraso === "number" ? atraso : DEBOUNCE);
  }

  /**
   * Se o campo ficou vazio, os riscos do prompt anterior não podem continuar
   * no aviso. Anexos novos (criados depois do esvaziamento) são preservados.
   * O pequeno atraso evita apagar um anexo no instante em que o site move o
   * foco entre o compositor e o seletor de arquivo.
   */
  function agendarLimpezaDePromptVazio() {
    clearTimeout(estado.limpandoPrompt);
    estado.limpandoPrompt = null;
    if (lerTexto().trim()) return;
    estado.limpandoPrompt = setTimeout(function () {
      estado.limpandoPrompt = null;
      if (estado.encerrado || lerTexto().trim()) return;
      // Se o print/PDF continua no compositor, o risco dele continua válido.
      if (!estado.site || !estado.site.custom) {
        // Só descarta o anexo quando o compositor confirma que não há mais
        // nada anexado. "?" e "sim" preservam o resultado já analisado.
        if (inspecionarAnexosVisiveis().estado !== "nao") return;
      }
      // Os anexos são espelhados pelo compositor (sincronizarAnexos...);
      // aqui só o texto do prompt anterior é descartado.
      estado.colagem = null;
      estado.colagemEm = null;
      estado.snapshotPendente = null;
      estado.textoAnalisado = "";
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      estado.bannerOculto = false;
      if (estado.modalAberto) fecharModal();
      renderizarBanner();
    }, 700);
  }

  function analisar() {
    if (estado.encerrado) return;
    clearTimeout(estado.timer);
    estado.analisando = false;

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
      // O prompt ficou vazio e agora começou outro: anexos criados antes do
      // vazio pertenciam ao prompt anterior e não podem contaminar este.
      if (estado.promptVazioEm) {
        estado.anexos = estado.anexos.filter(function (anexo) {
          return anexo.criadoEm > estado.promptVazioEm;
        });
        estado.promptVazioEm = 0;
      }
    } else {
      if (!estado.promptVazioEm) estado.promptVazioEm = Date.now();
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

    if (
      !texto.trim() &&
      estado.anexos.length === 0 &&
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
    if (engine && typeof engine.analisarConteudo === "function") {
      try {
        estado.analise = engine.analisarConteudo(
          texto,
          estado.anexos,
          estado.config.regras || []
        );
      } catch (erro) {
        console.warn("[Sentinela] falha ao analisar conteúdo:", erro);
        estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
      }
    } else {
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
    }

    // Separa "analisado sem detecções" de "não foi possível analisar": o
    // aviso não pode tratar as duas coisas como o mesmo resultado.
    var naoVerificados = 0;
    var pendentes = 0;
    estado.anexos.forEach(function (anexo) {
      if (anexo.status === "erro" || anexo.status === "vazio") naoVerificados++;
      else if (anexo.status === "lendo" || anexo.status === "analisando") pendentes++;
    });
    if (estado.anexoNaoVerificado) naoVerificados++;
    // Anexo desenhado no compositor sem bytes capturados também é pendência:
    // o aviso declara a espera em vez de concluir que não há risco.
    if (!estado.anexos.length && estado.anexosPendentesDesde && !estado.anexoNaoVerificado) {
      pendentes++;
    }
    estado.analise.naoVerificados = naoVerificados;
    estado.analise.pendentes = pendentes;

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
    ".painel.saindo{animation:sentinela-sai .16s ease forwards;}",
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
    ":host([data-tema=\"escuro\"]) .painel{background:rgba(32,31,29,.92);color:#ece9e2;",
    "border-color:rgba(236,233,226,.14);box-shadow:0 18px 44px rgba(0,0,0,.42),0 2px 8px rgba(0,0,0,.2);}",
    ":host([data-tema=\"escuro\"]) .painel.risco-baixo{background:color-mix(in srgb,#16a34a 10%,rgba(32,31,29,.92));}",
    ":host([data-tema=\"escuro\"]) .painel.risco-medio{background:color-mix(in srgb,#f59e0b 10%,rgba(32,31,29,.92));}",
    ":host([data-tema=\"escuro\"]) .painel.risco-alto{background:color-mix(in srgb,#dc2626 10%,rgba(32,31,29,.92));}",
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
    ".painel{background:rgba(255,255,252,.97);border-color:#dce4e0;border-radius:12px;",
    "backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);",
    "box-shadow:0 14px 36px rgba(10,25,20,.14),0 2px 8px rgba(10,25,20,.05);}",
    ".painel::before{width:4px;background:#8a9691;}",
    ".painel.sem-deteccao{background:color-mix(in srgb,#01986d 5%,#ffffff);border-color:#cfe6dd;}",
    ".painel.sem-deteccao::before{background:#01986d;}",
    ".painel.risco-baixo{background:color-mix(in srgb,#01986d 6%,#ffffff);border-color:#cfe6dd;}",
    ".painel.risco-baixo::before{background:#01986d;}",
    ".painel.risco-medio{background:color-mix(in srgb,#e5a13d 7%,#ffffff);border-color:#ead7b7;}",
    ".painel.risco-medio::before{background:#e5a13d;}",
    ".painel.risco-alto{background:color-mix(in srgb,#d94b58 6%,#ffffff);border-color:#eccbd0;}",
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
    if (!estado.campo || !estado.campo.isConnected) return false;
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

  function ocultarHost(animar) {
    if (!estado.host) return;
    var painel = estado.raizBanner ? estado.raizBanner.firstElementChild : null;
    estado.bannerVisivel = false;
    estado.assinaturaBanner = "";
    if (!animar || !painel) {
      estado.host.style.display = "none";
      if (estado.raizBanner) estado.raizBanner.replaceChildren();
      return;
    }
    painel.classList.add("saindo");
    setTimeout(function () {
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
            item.status +
            ":" +
            (item.deteccoes ? item.deteccoes.length : 0)
          );
        })
        .join(",");
    return estado.analise.nivel + "|" + deteccoes + "|" + anexos;
  }

  function renderizarBanner() {
    if (estado.encerrado) return;
    // Contexto invalidado: montar o aviso chamaria chrome.runtime.getURL e
    // lançaria um erro não tratado no meio da lista de anexos.
    if (!contextoAtivo()) {
      encerrarPorAtualizacao();
      return;
    }
    if (!estado.raizBanner) return;

    if (!deveMostrarBanner()) {
      ocultarHost(true);
      return;
    }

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
    // "Não verificado" não é "sem risco": usa a superfície neutra do painel em
    // vez do verde de ausência de detecções.
    var naoVerificadoSemRisco = semDeteccao && naoVerificados > 0 && pendentes === 0;
    var rotuloPainel = pendentes
      ? "Analisando anexo"
      : naoVerificadoSemRisco
        ? "Anexo não verificado"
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
        ? "Anexo não verificado"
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
    var enderecoDaMarca = urlDaExtensao("sentinela-logo.svg");
    if (enderecoDaMarca) marca.src = enderecoDaMarca;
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

    if (estado.anexos.length > 0) {
      var anexos = document.createElement("ul");
      anexos.className = "anexos";
      estado.anexos.forEach(function (anexo) {
        var item = document.createElement("li");
        item.className = "anexo" + (anexo.status === "erro" ? " erro" : "");
        var tipo = document.createElement("b");
        tipo.textContent = ROTULOS_ANEXO[anexo.tipo] || "Anexo";
        var nome = document.createElement("span");
        nome.textContent = anexo.nome.length > 22 ? anexo.nome.slice(0, 20) + "…" : anexo.nome;
        nome.style.maxWidth = "7rem";
        nome.style.overflow = "hidden";
        nome.style.textOverflow = "ellipsis";
        nome.style.whiteSpace = "nowrap";
        var situacao = document.createElement("span");
        situacao.className = "estado";
        situacao.textContent = textoDoAnexo(anexo);
        var remover = document.createElement("button");
        remover.type = "button";
        remover.textContent = "×";
        remover.setAttribute("aria-label", "Excluir anexo " + anexo.nome);
        remover.addEventListener("click", function () {
          estado.anexos = estado.anexos.filter(function (atual) {
            return atual.id !== anexo.id;
          });
          if (!estado.anexos.length) {
            estado.anexoNaoVerificado = false;
            estado.anexosPendentesDesde = 0;
          }
          analisar();
        });
        item.appendChild(tipo);
        item.appendChild(nome);
        item.appendChild(situacao);
        item.appendChild(remover);
        anexos.appendChild(item);
      });
      // Anexo desenhado no compositor sem bytes capturados: aparece na lista
      // como não verificado, nunca como "nada sensível".
      if (estado.anexoNaoVerificado && estado.anexos.length === 0) {
        var retido = document.createElement("li");
        retido.className = "anexo erro";
        var tipoRetido = document.createElement("b");
        tipoRetido.textContent = "Anexo";
        var nomeRetido = document.createElement("span");
        nomeRetido.textContent = "anexado no chat";
        var estadoRetido = document.createElement("span");
        estadoRetido.className = "estado";
        estadoRetido.textContent = "não verificado";
        retido.appendChild(tipoRetido);
        retido.appendChild(nomeRetido);
        retido.appendChild(estadoRetido);
        anexos.appendChild(retido);
      }
      conteudo.appendChild(anexos);
    }

    var mensagem = document.createElement("p");
    mensagem.className = "mensagem";
    if (pendentes > 0 && analise.deteccoes.length === 0) {
      mensagem.textContent = "Aguardando a análise do anexo antes de enviar.";
    } else if (naoVerificados > 0 && semDeteccao) {
      mensagem.textContent =
        "Não foi possível verificar " +
        plural(naoVerificados, "anexo", "anexos") +
        ". A ausência de detecção aqui não confirma que o conteúdo esteja livre de dados sensíveis.";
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
    if (anexo.status === "pendente") return "aguardando arquivo…";
    if (anexo.status === "lendo") return "lendo…";
    if (anexo.status === "analisando") return "analisando…";
    if (anexo.status === "erro") return anexo.erro || "falha";
    if (anexo.status === "vazio") return "sem texto legível";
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

    // A caixa de prompt precisa estar na janela. Sem esta checagem, um campo
    // oculto ou fora da tela fazia o aviso ser empurrado para o rodapé.
    var retangulo = estado.campo.getBoundingClientRect();
    if (
      retangulo.width < 40 ||
      retangulo.height < 12 ||
      retangulo.bottom <= 8 ||
      retangulo.top >= window.innerHeight - 8
    ) {
      ocultarHost(true);
      return;
    }

    estado.host.style.display = "block";

    // Define a largura antes de medir: o aviso acompanha a caixa de prompt de
    // cada IA, sem o limite fixo que fazia campos largos receberem um painel
    // estreito.
    var largura = Math.min(Math.max(retangulo.width, 240), window.innerWidth - 16);
    var esquerda = Math.min(
      Math.max(retangulo.left, 8),
      Math.max(window.innerWidth - largura - 8, 8),
    );
    estado.host.style.width = largura + "px";
    estado.host.style.left = esquerda + "px";

    // Ancora pela base, sempre acima da caixa de prompt. Assim o aviso cresce
    // para cima quando as detecções mudam e não desliza a cada análise. Nunca
    // inverte para baixo do campo: em chats com compositor no rodapé, isso
    // colocava o painel sobre a própria caixa de digitação.
    var espacoAcima = Math.max(120, retangulo.top - 18);
    var painel = estado.raizBanner.firstElementChild;
    if (painel) {
      painel.style.maxHeight = espacoAcima + "px";
      painel.style.overflowY = "auto";
    }
    estado.host.style.maxHeight = espacoAcima + "px";
    estado.host.style.bottom =
      Math.max(8, window.innerHeight - retangulo.top + 10) + "px";
    estado.host.style.top = "";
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
            (ROTULOS_ANEXO[anexo.tipo] || "Anexo") + " · " + anexo.nome,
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
      estado.anexos = estado.anexos.filter(function (anexo) {
        return anexo.criadoEm > marcador;
      });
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
        return anexo.status === "lendo" || anexo.status === "analisando";
      });
    }

    if (
      !processando() &&
      !estado.anexos.length &&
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
      !estado.anexos.length &&
      Boolean(estado.anexosPendentesDesde) &&
      !estado.anexoNaoVerificado;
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
    sincronizarAnexosComCompositor();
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
    window.addEventListener("change", aoEscolherArquivo, true);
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
      // O que continua valendo é decidido pelo compositor (reconciliação);
      // aqui entram apenas os bytes do que acabou de ser colado.
      arquivos.forEach(function (arquivo) {
        tratarArquivo(arquivo, "colar");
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
    Array.prototype.slice.call(dados.files).forEach(function (arquivo) {
      tratarArquivo(arquivo, "colar");
    });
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

  function tratarArquivo(arquivo, via, chaveOrigem) {
    var tipo = classificarArquivo(arquivo);
    if (!tipo) return false;
    var chave =
      chaveOrigem ||
      "arquivo:" + arquivo.name + ":" + arquivo.size + ":" + arquivo.lastModified;

    // Escolha explícita no input: o File vale como anexo enquanto estiver
    // ali, mesmo antes de a ferramenta desenhar o chip. A marca é removida
    // quando o anexo sai do compositor (soltarAnexo).
    if (via === "arquivo") estado.arquivosEscolhidos[chave] = Date.now();

    // O mesmo arquivo escolhido de novo não passa pelo OCR outra vez. Um anexo
    // que falhou, porém, pode ser tentado de novo.
    var anterior = null;
    estado.anexos.forEach(function (atual) {
      if (atual.chaveOrigem === chave) anterior = atual;
    });
    if (anterior) {
      if (anterior.status !== "erro") return false;
      estado.anexos = estado.anexos.filter(function (atual) {
        return atual !== anterior;
      });
    }
    if (estado.anexos.length >= MAXIMO_ANEXOS) {
      registrarDiagnostico("limite", { limite: MAXIMO_ANEXOS });
      return false;
    }

    var nome = arquivo.name || (tipo === "imagem" ? "print.png" : "documento.pdf");
    var anexo = {
      id: criarId(),
      nome: nome,
      tipo: tipo,
      via: via || "colar",
      chaveOrigem: chave,
      status: "lendo",
      deteccoes: [],
      erro: null,
      caracteres: 0,
      criadoEm: Date.now(),
    };
    estado.anexos.push(anexo);
    // Os bytes chegaram: a pendência visual deixou de existir.
    estado.anexosPendentesDesde = 0;
    estado.anexoNaoVerificado = false;
    estado.bannerOculto = false;
    registrarDiagnostico("capturado", {
      tipo: tipo,
      via: anexo.via,
      obteveFile: true,
      bytes: arquivo.size,
    });
    renderizarBanner();

    if (arquivo.size > LIMITE_ARQUIVO) {
      anexo.status = "erro";
      anexo.erro = "arquivo grande";
      registrarDiagnostico("falha", { tipo: tipo, motivo: "arquivo grande" });
      analisar();
      return true;
    }

    var inicio = Date.now();
    var leitor = new FileReader();
    leitor.onerror = function () {
      anexo.status = "erro";
      anexo.erro = "falha ao ler";
      registrarDiagnostico("falha", { tipo: tipo, motivo: "leitura" });
      analisar();
    };
    leitor.onload = function () {
      var resultado = String(leitor.result || "");
      var base64 = resultado.indexOf(",") >= 0 ? resultado.split(",")[1] : resultado;
      anexo.status = "analisando";
      renderizarBanner();

      var concluido = false;
      // PDF de várias páginas demora mais que uma imagem; o prazo acompanha o
      // tipo, mas continua sendo um limite real — nunca sucesso presumido.
      var prazo = setTimeout(function () {
        if (concluido) return;
        concluido = true;
        anexo.status = "erro";
        anexo.erro = "tempo esgotado";
        registrarDiagnostico("falha", {
          tipo: tipo,
          motivo: "timeout",
          ms: Date.now() - inicio,
        });
        analisar();
      }, tipo === "pdf" ? 40000 : 25000);

      try {
        chrome.runtime.sendMessage(
          {
            tipo: "EXTRAIR_ANEXO",
            anexo: {
              nome: anexo.nome,
              tipo: tipo,
              mime: arquivo.type || "",
              dados: base64,
            },
          },
          function (resposta) {
            if (concluido) return;
            concluido = true;
            clearTimeout(prazo);
            var duracao = Date.now() - inicio;
            if (chrome.runtime.lastError) {
              anexo.status = "erro";
              anexo.erro = "extensão indisponível";
              registrarDiagnostico("falha", { tipo: tipo, motivo: "contexto", ms: duracao });
              analisar();
              return;
            }
            if (!resposta || resposta.ok === false) {
              anexo.status = "erro";
              anexo.erro = (resposta && resposta.erro) || "falha ao ler";
              registrarDiagnostico("falha", { tipo: tipo, motivo: anexo.erro, ms: duracao });
              analisar();
              return;
            }

            var texto = String(resposta.texto || "");
            if (!texto.trim()) {
              // Sem texto legível não é o mesmo que "sem dados sensíveis": a
              // imagem pode conter informação que o OCR não reconheceu.
              anexo.status = "vazio";
              registrarDiagnostico("sem-texto", { tipo: tipo, ms: duracao });
              analisar();
              return;
            }

            var engine = motor();
            anexo.deteccoes = engine
              ? engine.analisarTexto(texto, estado.config.regras || []).deteccoes
              : [];
            anexo.caracteres = texto.length;
            anexo.status = "pronto";
            registrarDiagnostico("analisado", {
              tipo: tipo,
              ms: duracao,
              deteccoes: anexo.deteccoes.length,
            });
            // O texto extraído é descartado aqui: só os metadados permanecem.
            analisar();
          },
        );
      } catch (erro) {
        anexo.status = "erro";
        anexo.erro = "extensão recarregada";
        registrarDiagnostico("falha", { tipo: tipo, motivo: "envio" });
        analisar();
      }
    };
    leitor.readAsDataURL(arquivo);
    return true;
  }

  // -------------------------------------------------------------------------
  // Registro do alerta (somente metadados)
  // -------------------------------------------------------------------------

  function calcularOrigem() {
    var temImagem = estado.anexos.some(function (anexo) {
      return anexo.tipo === "imagem";
    });
    var temPdf = estado.anexos.some(function (anexo) {
      return anexo.tipo === "pdf";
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
        responder({ ok: true, eventos: estado.diagnosticoAnexos.slice(-60) });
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
        estado.anexos = [];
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
        estado.anexos = [];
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
