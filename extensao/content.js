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
    // Miniaturas cuja captura local falhou: continuam contando como anexo.
    previewsFalhos: [],
    // Desde quando o compositor mostra um anexo sem bytes disponíveis.
    anexosPendentesDesde: 0,
    anexoNaoVerificado: false,
    // Digitais de arquivos que saíram da composição: o input da ferramenta
    // pode continuar guardando o File antigo e não deve ressuscitá-lo.
    digestesDescartados: [],
    // Chips dispensados manualmente enquanto continuam desenhados.
    chipsDispensados: [],
    // Chips que pertenciam à conversa anterior. Uma navegação SPA pode deixar
    // o nó antigo no DOM por alguns instantes: ele não pode voltar a valer como
    // anexo da conversa nova.
    chipsHerdados: [],
    arquivosLidos: null,
    capturasEmCurso: [],
    reconciliacaoAgendada: false,
    reconciliando: false,
    ultimaVarreduraAnexos: 0,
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
      // Miniatura ainda carregando não é falha de captura: devolve a pendência
      // para a próxima leitura tentar de novo, em vez de marcar o anexo como
      // "não verificado" por 20 s (era o caso da primeira pintura do Gemini).
      setTimeout(function () {
        if (imagem.complete && imagem.naturalWidth) converter();
        else if (!imagem.complete) resolver({ pendente: true });
        else resolver(null);
      }, 4000);
    });
  }

  // -------------------------------------------------------------------------
  // Anexos: a composição atual é a única fonte de verdade
  // -------------------------------------------------------------------------
  //
  // Um anexo físico = um item em `estado.anexos`. Cada item guarda a digital do
  // conteúdo (não apenas o nome), a âncora visual que o representa no
  // compositor e o estado real da extração. O aviso é sempre recalculado a
  // partir do texto atual e dos itens presentes neste instante: não existe
  // lista acumulativa nem prazo mantendo risco de arquivo removido.

  var NOME_DE_ARQUIVO =
    /^[^\s/\\]{1,80}\.(pdf|png|jpe?g|webp|gif|bmp|heic|heif|tiff?|docx?|xlsx?|pptx?|csv|txt|md|json|zip|rar|7z)$/i;
  var EXTENSOES_IMAGEM = /\.(png|jpe?g|webp|gif|bmp|heic|heif|tiff?)$/i;

  // Contêineres que desenham um anexo (chip, cartão, miniatura com nome).
  var SELETORES_DE_CHIP = [
    '[data-testid*="attachment" i]',
    '[data-test-id*="attachment" i]',
    '[data-testid*="file" i]',
    '[data-test-id*="file" i]',
    '[class*="attachment" i]',
    '[class*="file-chip" i]',
    '[class*="file-preview" i]',
    '[class*="file-card" i]',
    '[class*="anexo" i]',
  ];
  var LARGURA_MAXIMA_CHIP = 420;
  var ALTURA_MAXIMA_CHIP = 220;
  var LIMITE_ROTULO = 80;
  var LIMITE_DIGITAIS_DESCARTADAS = 24;

  /**
   * Digital do conteúdo. Identifica o arquivo (dois arquivos diferentes podem
   * ter o mesmo nome) sem guardar bytes nem texto: a impressão do base64 basta
   * para reconhecer o mesmo anexo e desaparece junto com o resultado.
   */
  function digitalDeBytes(conteudo) {
    var texto = String(conteudo || "");
    var hash1 = 2166136261;
    var hash2 = 5381;
    for (var i = 0; i < texto.length; i++) {
      var codigo = texto.charCodeAt(i);
      hash1 ^= codigo;
      hash1 = Math.imul(hash1, 16777619);
      hash2 = (Math.imul(hash2, 33) + codigo) | 0;
    }
    return (hash1 >>> 0).toString(16) + (hash2 >>> 0).toString(16) + ":" + texto.length;
  }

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

  /** `contains` que atravessa Shadow DOM (o do documento para no host). */
  function contemElemento(candidato, alvo) {
    if (!candidato || !alvo) return false;
    var no = alvo;
    for (var passos = 0; no && no.nodeType === 1 && passos < 60; passos++) {
      if (no === candidato) return true;
      no = paiNoDom(no);
    }
    return false;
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
   * nome citado no meio de uma frase não é um anexo.
   */
  function rotuloDoAnexo(elemento) {
    if (!elemento || elemento.nodeType !== 1) return "";
    var direto = String(
      elemento.getAttribute("title") || elemento.getAttribute("aria-label") || "",
    ).trim();
    if (direto && NOME_DE_ARQUIVO.test(direto)) return direto;
    if (elemento.childElementCount > 3) return "";
    // Um contêiner que desenha outros anexos não é o rótulo de um deles: a
    // faixa com dois PDFs tem o texto "a.pdfb.pdf", que casa com o formato de
    // nome de arquivo e virava um terceiro anexo fantasma.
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

  /** Conta nomes de arquivo desenhados dentro de um contêiner. */
  function rotulosDentro(elemento, ignorado) {
    var total = 0;
    var nos = [];
    try {
      nos = elemento.querySelectorAll("span, div, p, a, b, strong, figcaption");
    } catch (erro) {
      return 0;
    }
    for (var i = 0; i < nos.length && i < 80; i++) {
      if (nos[i] === ignorado) continue;
      if (rotuloDoAnexo(nos[i])) total++;
      if (total > 1) return total;
    }
    return total;
  }

  /**
   * Um rótulo pertence a esta miniatura quando nada entre ele e o contêiner
   * avaliado forma um chip separado. No chip (miniatura + nome) o rótulo é
   * filho direto do contêiner; na faixa, o nome de outro anexo fica dentro de
   * outro chip.
   */
  function rotuloDoMesmoChip(rotulo, elemento, pai) {
    var no = paiNoDom(rotulo);
    for (var passos = 0; no && no !== pai && passos < 6; passos++) {
      if (!contemElemento(no, elemento)) return false;
      no = paiNoDom(no);
    }
    return true;
  }

  /** Nomes dentro do contêiner que pertencem a OUTRO anexo. */
  function rotulosEstranhos(pai, elemento) {
    var estranhos = 0;
    var nos = [];
    try {
      nos = pai.querySelectorAll("span, div, p, a, b, strong, figcaption");
    } catch (erro) {
      return 0;
    }
    for (var i = 0; i < nos.length && i < 80; i++) {
      var no = nos[i];
      if (no === elemento) continue;
      if (!rotuloDoAnexo(no)) continue;
      if (rotuloDoMesmoChip(no, elemento, pai)) continue;
      estranhos++;
      if (estranhos > 1) return estranhos;
    }
    return estranhos;
  }

  /**
   * Contêiner pequeno que agrupa a miniatura e o nome do mesmo anexo. Sobe
   * enquanto o pai ainda pertence a um único anexo: uma faixa com dois chips
   * não pode virar um chip só.
   */
  /**
   * Miniatura de anexo: qualquer `img` visível no compositor, não apenas
   * `blob:`/`data:`. O Gemini serve a prévia de uma imagem enviada por uma URL
   * https do Google; restringir o seletor a blob/data deixava a imagem
   * invisível para o Sentinela — o PDF (que tem nome) era analisado e a imagem
   * não. Ícones dentro de botões/abas continuam fora.
   */
  function ehMiniaturaDeAnexo(imagem) {
    if (!imagem || imagem.nodeType !== 1) return false;
    if (String(imagem.tagName || "").toUpperCase() !== "IMG") return false;
    var fonte = "";
    try {
      fonte = String(
        imagem.currentSrc || imagem.src || imagem.getAttribute("src") || "",
      );
    } catch (erro) {
      fonte = "";
    }
    if (!fonte) return false;
    var caixa = medidas(imagem);
    // Miniaturas podem estar dentro do botão que abre a prévia. Só descarta
    // imagem pequena dentro de controle (ícone), nunca uma miniatura de anexo.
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

  function chipDe(elemento, regiao) {
    var atual = elemento;
    var escolhido = elemento;
    var ehImagem = String(elemento.tagName || "").toUpperCase() === "IMG";
    for (var passos = 0; passos < 5; passos++) {
      var pai = paiNoDom(atual);
      if (!pai || pai === regiao) break;
      if (!contemElemento(regiao, pai)) break;
      if (estado.campo && contemElemento(pai, estado.campo)) break;
      var caixa = medidas(pai);
      if (!(caixa.width > 0 && caixa.height > 0)) break;
      if (caixa.width > LARGURA_MAXIMA_CHIP || caixa.height > ALTURA_MAXIMA_CHIP) break;
      var imagens = 0;
      var candidatas = [];
      try {
        candidatas = pai.querySelectorAll("img");
      } catch (erro) {
        candidatas = [];
      }
      for (var indiceImagem = 0; indiceImagem < candidatas.length; indiceImagem++) {
        if (ehMiniaturaDeAnexo(candidatas[indiceImagem])) imagens++;
      }
      // Parar antes de um contêiner que agrupa outro anexo: uma faixa com duas
      // miniaturas (ou dois nomes) não é o chip de nenhuma delas. Para uma
      // miniatura, o próprio nome (miniatura + nome do MESMO arquivo) é
      // legítimo; um segundo nome dentro do mesmo contêiner é de outro anexo —
      // era assim que uma imagem absorvia o PDF ao lado e a remoção do PDF
      // deixava o risco dele preso na imagem.
      if (imagens > (ehImagem ? 1 : 0)) break;
      if (ehImagem ? rotulosEstranhos(pai, elemento) > 0 : rotulosDentro(pai, elemento) > 0) {
        break;
      }
      escolhido = pai;
      atual = pai;
    }
    return escolhido;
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
   * composição mais externo; no Gemini o mais interno (rich-textarea) deixaria
   * o chip de fora. Sem contêiner conhecido, usa o formulário mais próximo.
   *
   * `confiavel` só é verdadeiro quando a região é um contêiner reconhecido que
   * contém o editor: apenas uma leitura confiável pode afirmar que um anexo
   * deixou de existir.
   */
  function regiaoDoCompositorDetalhada() {
    var campo = estado.campo;
    if (!campo || !campo.isConnected) return { regiao: null, confiavel: false, motivo: "sem campo" };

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

  function regiaoDoCompositor() {
    return regiaoDoCompositorDetalhada().regiao;
  }

  /**
   * `querySelectorAll` que atravessa o Shadow DOM aberto da região.
   *
   * O Copilot desenha a faixa de anexos dentro de um Web Component: consultar
   * apenas a luz do DOM deixava os chips invisíveis e a composição parecia
   * vazia, mesmo com arquivos anexados na tela.
   */
  function consultarNaRegiao(regiao, seletor) {
    var encontrados = [];
    if (!regiao) return encontrados;
    var fila = [regiao];
    var passos = 0;
    while (fila.length && passos < 60) {
      var raiz = fila.shift();
      passos++;
      // A própria região pode ser o host de um Web Component (Copilot): o
      // conteúdo do compositor vive no shadowRoot dela, não nos filhos da luz.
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
   * Lista o que o compositor desenha AGORA, um item por anexo físico. As
   * representações técnicas do mesmo arquivo (miniatura, nome, cartão) são
   * fundidas: o elemento do anexo é a identidade e o contêiner do chip serve
   * apenas para reconhecer o nome que pertence à mesma miniatura.
   */
  function levantarAnexosVisiveis(regiao) {
    var entradas = [];
    if (!regiao || typeof regiao.querySelectorAll !== "function") return entradas;

    function elegivel(elemento) {
      if (!elemento || elemento.nodeType !== 1) return false;
      if (elemento === estado.campo) return false;
      // Desenho deixado pela conversa anterior (navegação SPA): pertence a outra
      // composição até a ferramenta redesenhá-lo.
      if ((estado.chipsHerdados || []).indexOf(elemento) >= 0) return false;
      // Um contêiner do editor, ou algo dentro dele, não é chip de anexo.
      if (estado.campo && contemElemento(elemento, estado.campo)) return false;
      if (estado.campo && contemElemento(estado.campo, elemento)) return false;
      // Contêiner de composição reconhecido vence o veto de "região de
      // mensagem": no Gemini a faixa de anexos fica dentro do bloco da
      // conversa, e todo chip era descartado antes de ser contado.
      if (!emCompositor(elemento) && emRegiaoDeMensagem(elemento)) return false;
      return true;
    }

    var miniaturas = consultarNaRegiao(regiao, "img");
    for (var i = 0; i < miniaturas.length; i++) {
      var imagem = miniaturas[i];
      if (!elegivel(imagem)) continue;
      if (!ehMiniaturaDeAnexo(imagem)) continue;
      var contido = chipDe(imagem, regiao);
      entradas.push({
        elemento: imagem,
        contido: contido,
        imagem: imagem,
        tipo: "imagem",
        rotulo: rotuloDoAnexo(contido),
      });
    }

    var candidatos = consultarNaRegiao(regiao, "span, div, p, a, b, strong, figcaption");
    for (var c = 0; c < candidatos.length && c < 400; c++) {
      var no = candidatos[c];
      if (!elegivel(no)) continue;
      var rotulo = rotuloDoAnexo(no);
      if (!rotulo) continue;
      if (!elementoVisivel(no)) continue;
      var grupo = chipDe(no, regiao);
      var coberto = null;
      for (var k = 0; k < entradas.length; k++) {
        if (entradas[k].elemento === no) {
          coberto = entradas[k];
          break;
        }
        // O mesmo nome em dois nós do mesmo chip (o cartão e o rótulo) é um
        // único anexo: a repetição é descartada pelo conteúdo.
        if (
          normalizarRotulo(entradas[k].rotulo) === normalizarRotulo(rotulo) &&
          (contemElemento(entradas[k].elemento, no) || contemElemento(no, entradas[k].elemento))
        ) {
          coberto = entradas[k];
          break;
        }
        if (
          entradas[k].contido === grupo &&
          normalizarRotulo(entradas[k].rotulo) === normalizarRotulo(rotulo)
        ) {
          coberto = entradas[k];
          break;
        }
        if (
          entradas[k].imagem &&
          contemElemento(entradas[k].contido, no) &&
          !rotuloDoAnexo(entradas[k].contido)
        ) {
          coberto = entradas[k];
          break;
        }
      }
      if (coberto) {
        if (!coberto.rotulo) coberto.rotulo = rotulo;
        continue;
      }
      entradas.push({
        elemento: no,
        contido: grupo,
        imagem: null,
        tipo: tipoDoRotulo(rotulo),
        rotulo: rotulo,
      });
    }
    return entradas;
  }

  /** Chave estável de presença: formato + nome exibido (sem posição). */
  function chaveDaEntrada(entrada) {
    return entrada.tipo + "|" + normalizarRotulo(entrada.rotulo);
  }

  function origemDaEntrada(entrada) {
    if (!entrada || !entrada.imagem) return "";
    try {
      return String(entrada.imagem.currentSrc || entrada.imagem.src || "");
    } catch (erro) {
      return "";
    }
  }

  /**
   * Chave de um chip sem bytes. Miniaturas não têm nome: sem a posição, três
   * imagens pendentes dividiriam a mesma chave e o aviso diria "Analisando 1
   * anexo" para três arquivos.
   */
  function chaveDaPresenca(entrada) {
    var chave = assinaturaDaEntrada(entrada);
    if (entrada.imagem) chave += "|" + impressao(origemDaEntrada(entrada));
    return chave;
  }

  /** Assinatura visual: usada só como desempate quando o chip é redesenhado. */
  function assinaturaDaEntrada(entrada) {
    var caixa = medidas(entrada.elemento);
    var topo = Math.round((Number(caixa.top) || 0) / 8);
    var esquerda = Math.round((Number(caixa.left) || 0) / 8);
    return chaveDaEntrada(entrada) + "|" + topo + "|" + esquerda;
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

  function inputsComArquivo(regiao) {
    if (!regiao) return false;
    var entradas = [];
    try {
      entradas = regiao.querySelectorAll('input[type="file"]');
    } catch (erro) {
      return false;
    }
    for (var i = 0; i < entradas.length; i++) {
      try {
        if (entradas[i].files && entradas[i].files.length) return true;
      } catch (erro) {
        /* input sem files acessível */
      }
    }
    return false;
  }

  /** Marca o File como já lido: a varredura de inputs não repete o OCR. */
  function marcarArquivoLido(arquivo) {
    if (!arquivo) return;
    if (!estado.arquivosLidos) {
      try {
        estado.arquivosLidos = new WeakSet();
      } catch (erro) {
        return;
      }
    }
    try {
      estado.arquivosLidos.add(arquivo);
    } catch (erro) {
      /* objeto não serve como chave */
    }
  }

  /** Inputs de arquivo que ainda guardam o File, no documento e no Shadow DOM. */
  function capturarDosInputsDeArquivo() {
    if (!estado.arquivosLidos) {
      try {
        estado.arquivosLidos = new WeakSet();
      } catch (erro) {
        estado.arquivosLidos = null;
      }
    }
    var capturados = 0;
    consultarCampo('input[type="file"]').forEach(function (entrada) {
      var arquivos = null;
      try {
        arquivos = entrada.files;
      } catch (erro) {
        arquivos = null;
      }
      if (!arquivos || !arquivos.length) return;
      for (var i = 0; i < arquivos.length; i++) {
        var arquivo = arquivos[i];
        if (estado.arquivosLidos) {
          if (estado.arquivosLidos.has(arquivo)) continue;
          estado.arquivosLidos.add(arquivo);
        }
        if (tratarArquivo(arquivo, "input")) capturados++;
      }
    });
    return capturados;
  }

  /**
   * Liga um item ao anexo desenhado que o representa. A ordem das tentativas é
   * a ordem da confiança: mesmo elemento → mesmo nome → mesma posição → ordem
   * de criação (só para itens que acabaram de chegar).
   */
  function casarAnexo(anexo, entradas, usadas, reservadas) {
    var i;
    function livre(indice) {
      if (usadas[indice]) return false;
      // A entrada que outro item reivindica como âncora viva não pode ser
      // capturada por quem perdeu o próprio chip: era assim que remover um
      // anexo apagava o resultado de outro com chips semelhantes.
      return !reservadas || !reservadas[indice] || reservadas[indice] === anexo.id;
    }
    if (anexo.ancora && anexo.ancora.isConnected) {
      for (i = 0; i < entradas.length; i++) {
        if (livre(i) && entradas[i].elemento === anexo.ancora) return i;
      }
    }

    var nomes = [anexo.nome, anexo.rotuloVisual]
      .map(normalizarRotulo)
      .filter(function (nome) {
        return Boolean(nome);
      });
    if (nomes.length) {
      for (i = 0; i < entradas.length; i++) {
        if (!livre(i) || !entradas[i].rotulo) continue;
        if (entradas[i].tipo !== "arquivo" && entradas[i].tipo !== anexo.tipo) continue;
        var rotulo = normalizarRotulo(entradas[i].rotulo);
        for (var n = 0; n < nomes.length; n++) {
          if (mesmoNome(rotulo, nomes[n])) return i;
        }
      }
    }

    if (anexo.assinaturaVisual) {
      for (i = 0; i < entradas.length; i++) {
        if (!livre(i)) continue;
        if (assinaturaDaEntrada(entradas[i]) === anexo.assinaturaVisual) return i;
      }
    }

    if (!anexo.ancora) {
      for (i = 0; i < entradas.length; i++) {
        if (livre(i) && entradas[i].tipo === anexo.tipo) return i;
      }
      for (i = 0; i < entradas.length; i++) {
        // Sem extensão reconhecível o tipo do chip é "arquivo": ele ainda pode
        // ser este anexo. Uma miniatura de imagem nunca é um PDF (nem o
        // contrário).
        if (livre(i) && entradas[i].tipo === "arquivo") return i;
      }
    }
    return -1;
  }

  /**
   * Mantém `estado.anexos` igual ao que o compositor mostra agora.
   *
   * O item sai quando o chip que o representava desapareceu (duas leituras
   * confiáveis, com o DOM já estabilizado: uma remoção real não é um quadro
   * intermediário de re-render). Item que nunca teve chip é preservado — sem
   * evidência visual não se inventa remoção; ele é confirmado assim que a
   * ferramenta desenhar o anexo.
   */
  function reconciliarAnexos(motivo) {
    if (estado.encerrado || estado.reconciliando) return;
    if (!estado.campo || !monitoramentoAtivo() || !estado.site) return;
    estado.reconciliando = true;
    try {
      reconciliarAnexosAgora(motivo || "vigia");
    } finally {
      estado.reconciliando = false;
    }
  }

  function reconciliarAnexosAgora(motivo) {
    estado.ultimaVarreduraAnexos = Date.now();
    estado.chipsDispensados = (estado.chipsDispensados || []).filter(function (elemento) {
      return elemento && elemento.isConnected;
    });
    estado.chipsHerdados = (estado.chipsHerdados || []).filter(function (elemento) {
      return elemento && elemento.isConnected;
    });

    var detalhe = regiaoDoCompositorDetalhada();
    var regiao = detalhe.regiao;
    var entradas = regiao ? levantarAnexosVisiveis(regiao) : [];
    var usadas = entradas.map(function () {
      return false;
    });
    // Chips que já sustentam a presença de um item: ficam reservados para ele
    // nesta leitura, para que um item que perdeu o chip não roube o de outro.
    var reservadas = entradas.map(function () {
      return null;
    });
    estado.anexos.forEach(function (anexo) {
      if (!anexo.ancora || !anexo.ancora.isConnected) return;
      for (var i = 0; i < entradas.length; i++) {
        if (entradas[i].elemento === anexo.ancora) {
          if (!reservadas[i]) reservadas[i] = anexo.id;
          break;
        }
      }
    });
    var casados = {};
    var precisaConfirmar = false;

    estado.anexos.forEach(function (anexo) {
      var indice = casarAnexo(anexo, entradas, usadas, reservadas);
      if (indice >= 0) {
        usadas[indice] = true;
        casados[anexo.id] = true;
        anexo.ancora = entradas[indice].elemento;
        anexo.assinaturaVisual = assinaturaDaEntrada(entradas[indice]);
        if (entradas[indice].rotulo) anexo.rotuloVisual = entradas[indice].rotulo;
        anexo.faltas = 0;
        anexo.presenca = "confirmada";
        // Desenhado no compositor: deixa de ser intenção e passa a integrar a
        // composição de verdade.
        anexo.provisorio = false;
        anexo.faltasTardias = 0;
        clearTimeout(anexo.timerConfirmacao);
        anexo.timerConfirmacao = null;
        // A ferramenta desenhou o anexo: agora a análise local pode começar.
        if (anexo.status === "aguardando" && anexo.fonte) iniciarExtracaoDeArquivo(anexo);
        return;
      }
      anexo.faltas = (anexo.faltas || 0) + 1;
      anexo.presenca = anexo.provisorio ? "pendente" : "ausente";
      if (anexo.ancora && anexo.faltas === 1) precisaConfirmar = true;
      // Sem chip reconhecido não há como afirmar remoção: o item é preservado e
      // a falta de confirmação visual fica registrada no diagnóstico.
      if (!anexo.ancora && anexo.faltas === 1 && !anexo.provisorio) {
        registrarDiagnostico("anexo-sem-ancora", { tipo: anexo.tipo });
      }
    });

    var removidos = 0;
    estado.anexos.forEach(function (anexo) {
      if (casados[anexo.id]) return;
      var faltas = anexo.faltas || 0;

      // Item vindo de colagem/arraste que a ferramenta nunca desenhou: ele não
      // faz parte da composição. Duas leituras confiáveis, depois do tempo de a
      // plataforma montar o chip, dizem que o arquivo não foi anexado; o teto
      // vale mesmo sem leitura confiável, para não sobrar item fantasma.
      if (anexo.provisorio) {
        var idade = Date.now() - anexo.criadoEm;
        var desistir = function (motivo) {
          // A colagem nunca foi confirmada: a digital não entra na lista de
          // descartadas, senão uma anexação tardia seria ignorada para sempre.
          soltarAnexo(anexo, motivo, false);
          registrarDiagnostico("anexo-nao-anexado", { tipo: anexo.tipo, motivo: motivo });
          removidos++;
        };
        if (idade >= PRAZO_CONFIRMACAO_ANEXO) {
          desistir("prazo");
          return;
        }
        if (!detalhe.confiavel || idade < DESCANSO_COLAGEM) return;
        anexo.faltasTardias = (anexo.faltasTardias || 0) + 1;
        if (anexo.faltasTardias >= 2) {
          desistir("sem chip");
          return;
        }
        // A segunda leitura é espaçada: prova que o chip não apareceu depois
        // da primeira, não um quadro intermediário de re-render.
        agendarConfirmacaoDeAnexo(anexo, 400);
        return;
      }

      if (!detalhe.confiavel) return;
      if (anexo.ancora) {
        if (faltas < 2) return;
      } else {
        // Sem âncora viva não existe prova de presença. Depois de três
        // leituras confiáveis e sem nenhuma entrada compatível livre — o
        // `casarAnexo` já teria ligado uma —, o arquivo não está mais
        // desenhado. Antes disso o resultado não pode continuar no aviso:
        // era assim que o risco de um PDF removido ficava preso quando o chip
        // nunca chegou a ser reconhecido.
        if (faltas < 3) {
          if (faltas === 1) agendarConfirmacaoDeAnexo(anexo, 500);
          return;
        }
        if (Date.now() - (anexo.criadoEm || 0) < 1500) return;
        if (anexo.status === "lendo" || anexo.status === "analisando") return;
      }
      soltarAnexo(anexo, anexo.ancora ? "chip ausente" : "sem representação visual");
      removidos++;
    });

    // Anexo restaurado pela ferramenta (rascunho, re-render) que ainda está no
    // input e não pertence a nenhum item atual.
    var capturados = capturarDosInputsDeArquivo();

    var tinhaPendencia = (estado.pendentesVisuais || []).length > 0;
    var naoVerificadoAntes = estado.anexoNaoVerificado;
    atualizarPendenciasVisuais(entradas, usadas);

    for (var e = 0; e < entradas.length; e++) {
      if (usadas[e]) continue;
      if (estado.chipsDispensados.indexOf(entradas[e].elemento) >= 0) continue;
      if (entradas[e].imagem) capturarPreviewDeAnexo(entradas[e]);
    }

    if (precisaConfirmar && detalhe.confiavel) agendarReconciliacaoDeAnexos(true);

    var pendentesAgora = (estado.pendentesVisuais || []).length > 0;
    if (
      removidos ||
      capturados ||
      pendentesAgora !== tinhaPendencia ||
      estado.anexoNaoVerificado !== naoVerificadoAntes ||
      motivo === "envio"
    ) {
      analisar();
    }
  }

  /** Recalcula a lista de anexos desenhados que ainda não têm bytes. */
  function atualizarPendenciasVisuais(entradas, usadas) {
    var anteriores = estado.pendentesVisuais || [];
    var agora = Date.now();
    var proximas = [];
    for (var i = 0; i < entradas.length; i++) {
      if (usadas[i]) continue;
      if (estado.chipsDispensados.indexOf(entradas[i].elemento) >= 0) continue;
      // Toda representação ainda sem item é pendência real: a miniatura em
      // captura, a captura que falhou e o chip cujos bytes nunca chegaram.
      // Esperar a falha para declarar a pendência deixava um arquivo
      // desenhado invisível no aviso ("nenhuma detecção") durante a leitura.
      var chave = chaveDaPresenca(entradas[i]);
      var desde = agora;
      for (var k = 0; k < anteriores.length; k++) {
        if (anteriores[k].chave === chave) {
          desde = anteriores[k].desde;
          break;
        }
      }
      proximas.push({
        chave: chave,
        tipo: entradas[i].tipo,
        rotulo: entradas[i].rotulo,
        desde: desde,
      });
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

    if (!proximas.length) {
      estado.anexoNaoVerificado = false;
      return;
    }
    if (agora - estado.anexosPendentesDesde >= PRAZO_CAPTURA_VISUAL) {
      if (!estado.anexoNaoVerificado) {
        estado.anexoNaoVerificado = true;
        registrarDiagnostico("anexo-nao-verificado", { prazo: PRAZO_CAPTURA_VISUAL });
      }
    }
  }

  function agendarReconciliacaoDeAnexos(imediata) {
    if (estado.encerrado) return;
    var rodar = function () {
      estado.reconciliacaoAgendada = false;
      reconciliarAnexos("dom");
    };
    // A confirmação roda na tarefa seguinte: o site já aplicou o próprio
    // re-render, então uma ausência aqui não é um quadro intermediário.
    if (imediata) {
      setTimeout(rodar, 0);
      return;
    }
    if (estado.reconciliacaoAgendada) return;
    estado.reconciliacaoAgendada = true;
    if (typeof window.requestAnimationFrame === "function") {
      window.requestAnimationFrame(rodar);
      return;
    }
    setTimeout(rodar, 16);
  }

  var JANELA_NOVA_TENTATIVA_PREVIEW = 20000;

  /** A miniatura já falhou nesta janela: não repete a captura a cada leitura. */
  function previewFalhou(origem) {
    if (!origem) return false;
    var agora = Date.now();
    estado.previewsFalhos = (estado.previewsFalhos || []).filter(function (item) {
      return item && agora - item.em < JANELA_NOVA_TENTATIVA_PREVIEW;
    });
    for (var i = 0; i < estado.previewsFalhos.length; i++) {
      if (estado.previewsFalhos[i].origem === origem) return true;
    }
    return false;
  }

  function registrarPreviewFalho(origem) {
    if (!origem) return;
    if (previewFalhou(origem)) return;
    estado.previewsFalhos.push({ origem: origem, em: Date.now() });
    if (estado.previewsFalhos.length > 24) estado.previewsFalhos.shift();
  }

  /** Bytes de uma miniatura desenhada no compositor (imagem anexada sem File). */
  function capturarPreviewDeAnexo(entrada) {
    if (!entrada || !entrada.imagem) return false;
    var origem = "";
    try {
      origem = String(entrada.imagem.currentSrc || entrada.imagem.src || "");
    } catch (erro) {
      return false;
    }
    if (!origem) return false;
    if (previewFalhou(origem)) return false;
    for (var i = 0; i < estado.capturasEmCurso.length; i++) {
      if (estado.capturasEmCurso[i].origem === origem) return false;
    }
    var registro = { origem: origem };
    estado.capturasEmCurso.push(registro);

    blocoPreview(entrada, registro);
    return true;
  }

  function blocoPreview(entrada, registro) {
    blobDaImagem(entrada.imagem).then(function (blob) {
      estado.capturasEmCurso = estado.capturasEmCurso.filter(function (atual) {
        return atual !== registro;
      });
      // Ainda carregando: a próxima reconciliação tenta de novo, sem declarar
      // falha nem perder a vaga da miniatura.
      if (blob && blob.pendente) return;
      if (!entrada.elemento || !entrada.elemento.isConnected) return;
      if (!blob || !blob.size || blob.size > LIMITE_ARQUIVO) {
        // O chip continua na tela sem bytes: a composição não pode fingir que
        // esse arquivo não existe.
        registrarPreviewFalho(registro.origem);
        return;
      }
      if (estado.encerrado || !contextoAtivo()) return;
      try {
        var arquivo = new File([blob], entrada.rotulo || "imagem-anexada.png", {
          type: blob.type || "image/png",
          lastModified: Date.now(),
        });
        tratarArquivo(arquivo, "preview", {
          ancora: entrada.elemento,
          rotulo: entrada.rotulo,
        });
      } catch (erro) {
        /* ambiente sem File: a próxima leitura tenta de novo */
      }
    });
  }

  /**
   * Leitura extra de confirmação para um anexo provisório: espaçada da
   * anterior, para distinguir "não foi anexado" de um quadro de re-render.
   */
  function agendarConfirmacaoDeAnexo(anexo, atraso) {
    if (!anexo || anexo.timerConfirmacao) return;
    anexo.timerConfirmacao = setTimeout(function () {
      anexo.timerConfirmacao = null;
      if (anexo.cancelado || estado.encerrado) return;
      if (estado.anexos.indexOf(anexo) < 0) return;
      agendarReconciliacaoDeAnexos(true);
    }, Math.max(0, Number(atraso) || 0));
  }

  /**
   * O anexo deixou de pertencer à composição: o resultado sai do aviso na hora
   * e uma resposta atrasada da extração é descartada em vez de reaparecer.
   */
  function soltarAnexo(anexo, motivo, lembrarDigital) {
    if (!anexo) return false;
    anexo.cancelado = true;
    clearTimeout(anexo.timerConfirmacao);
    anexo.timerConfirmacao = null;
    // Solta a referência ao arquivo: o conteúdo não fica retido na memória.
    anexo.fonte = null;
    if (anexo.digital && lembrarDigital !== false) lembrarDigitalDescartada(anexo.digital);
    estado.anexos = estado.anexos.filter(function (atual) {
      return atual !== anexo;
    });
    registrarDiagnostico("removido", { tipo: anexo.tipo, motivo: motivo || "composição" });
    return true;
  }

  /** Remove sem marcar como descartado (duplicata do mesmo anexo físico). */
  function descartarAnexo(anexo) {
    if (!anexo) return;
    anexo.cancelado = true;
    clearTimeout(anexo.timerConfirmacao);
    anexo.timerConfirmacao = null;
    anexo.fonte = null;
    estado.anexos = estado.anexos.filter(function (atual) {
      return atual !== anexo;
    });
  }

  function lembrarDigitalDescartada(digital) {
    if (!digital) return;
    estado.digestesDescartados = estado.digestesDescartados || [];
    if (estado.digestesDescartados.indexOf(digital) >= 0) return;
    estado.digestesDescartados.push(digital);
    if (estado.digestesDescartados.length > LIMITE_DIGITAIS_DESCARTADAS) {
      estado.digestesDescartados.shift();
    }
  }

  function esquecerDigitalDescartada(digital) {
    if (!digital || !estado.digestesDescartados) return;
    estado.digestesDescartados = estado.digestesDescartados.filter(function (atual) {
      return atual !== digital;
    });
  }

  /** Inspeção booleana — usada por diagnósticos e pela limpeza de prompt. */
  function inspecionarAnexosVisiveis() {
    var detalhe = regiaoDoCompositorDetalhada();
    if (!detalhe.regiao) return { estado: "?", motivo: detalhe.motivo };
    var entradas = levantarAnexosVisiveis(detalhe.regiao);
    if (!entradas.length) return { estado: detalhe.confiavel ? "nao" : "?", motivo: detalhe.motivo };
    return { estado: "sim", motivo: detalhe.motivo };
  }

  function compositorTemAnexoVisivel() {
    return inspecionarAnexosVisiveis().estado === "sim";
  }

  function capturarAnexosExistentes() {
    reconciliarAnexos("varredura");
    return estado.anexos.length;
  }

  function sincronizarAnexosComCompositor() {
    reconciliarAnexos("vigia");
  }

  function avaliarAnexosVisiveis() {
    reconciliarAnexos("envio");
  }

  function vigiarTexto() {
    if (!estado.campo || !monitoramentoAtivo()) return;
    reconciliarAnexos("vigia");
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
      var anterior = regiaoDoCompositorDetalhada();
      estado.chipsHerdados = anterior.regiao
        ? levantarAnexosVisiveis(anterior.regiao).map(function (entrada) {
            return entrada.elemento;
          })
        : [];
      estado.anexos = [];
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
    clearTimeout(estado.timer);
    estado.timer = setTimeout(analisar, typeof atraso === "number" ? atraso : DEBOUNCE);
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
      }
    } else {
      estado.analise = { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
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
    // se espera a leitura; depois do prazo, não verificado — um por arquivo,
    // nunca um só para vários chips.
    if (estado.anexoNaoVerificado) {
      naoVerificados += Math.max(1, (estado.pendentesVisuais || []).length);
    } else {
      pendentes += (estado.pendentesVisuais || []).length;
    }
    estado.analise.naoVerificados = naoVerificados;
    estado.analise.pendentes = pendentes;
    estado.analise.regrasAntigas = regrasAntigas;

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
    return estado.analise.nivel + "|" + deteccoes + "|" + anexos + "|" + mensagens;
  }

  function renderizarBanner() {
    if (estado.encerrado) return;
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
    var regrasAntigas = Number(analise.regrasAntigas) || 0;
    // "Não verificado" não é "sem risco": usa a superfície neutra do painel em
    // vez do verde de ausência de detecções.
    var naoVerificadoSemRisco = semDeteccao && naoVerificados > 0 && pendentes === 0;
    var rotuloPainel = pendentes
      ? "Analisando " + plural(pendentes, "anexo", "anexos")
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
          // Dispensa o aviso enquanto o mesmo chip continuar desenhado: o anexo
          // sai da lista agora e volta a ser considerado quando a composição
          // mudar (outro chip, outra seleção).
          if (anexo.ancora && anexo.ancora.nodeType === 1) {
            estado.chipsDispensados = (estado.chipsDispensados || []).concat([anexo.ancora]);
            if (estado.chipsDispensados.length > 32) estado.chipsDispensados.shift();
          }
          descartarAnexo(anexo);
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
      // Anexo desenhado no compositor sem bytes capturados: aparece na lista
      // como pendência real (ou não verificado), nunca como "nada sensível".
      (estado.pendentesVisuais || []).slice(0, 3).forEach(function (pendente) {
        var retido = document.createElement("li");
        retido.className = "anexo" + (estado.anexoNaoVerificado ? " erro" : "");
        var tipoRetido = document.createElement("b");
        tipoRetido.textContent = ROTULOS_ANEXO[pendente.tipo] || "Anexo";
        var nomeRetido = document.createElement("span");
        var etiqueta = pendente.rotulo || "anexado no chat";
        nomeRetido.textContent = etiqueta.length > 22 ? etiqueta.slice(0, 20) + "…" : etiqueta;
        var estadoRetido = document.createElement("span");
        estadoRetido.className = "estado";
        estadoRetido.textContent = estado.anexoNaoVerificado ? "não verificado" : "lendo…";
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
    for (var i = 0; i < entradas.length; i++) unir(medidas(entradas[i].elemento));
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
    var folga = 10;
    var acima = Math.max(0, area.top - folga - 8);
    var abaixo = Math.max(0, window.innerHeight - area.bottom - folga - 8);
    var paraCima = acima >= ALTURA_MINIMA_AVISO || acima >= abaixo;
    var espaco = paraCima ? acima : abaixo;
    var teto = Math.min(Math.max(espaco, 48), window.innerHeight - 16);

    var painel = estado.raizBanner.firstElementChild;
    if (painel) {
      painel.style.maxHeight = teto + "px";
      painel.style.overflowY = "auto";
    }
    estado.host.style.maxHeight = teto + "px";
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

  /**
   * Cria o item lógico do anexo e lê os bytes. A identidade final só existe
   * depois da leitura (digital do conteúdo): dois arquivos com o mesmo nome são
   * anexos distintos; o mesmo arquivo entregue por dois caminhos é um só.
   */
  function tratarArquivo(arquivo, via, opcoes) {
    var tipo = classificarArquivo(arquivo);
    if (!tipo) return false;
    marcarArquivoLido(arquivo);
    if (estado.anexos.length >= MAXIMO_ANEXOS) {
      registrarDiagnostico("limite", { limite: MAXIMO_ANEXOS });
      return false;
    }

    var origem = opcoes || {};
    var anexo = {
      id: criarId(),
      nome: arquivo.name || (tipo === "imagem" ? "imagem-anexada.png" : "documento.pdf"),
      tipo: tipo,
      via: via || "colar",
      // Guardado para a extração, que pode acontecer depois da captura.
      mime: String(arquivo.type || ""),
      status: "lendo",
      fonte: null,
      deteccoes: [],
      erro: null,
      caracteres: 0,
      criadoEm: Date.now(),
      // Preenchida quando os bytes chegam: identifica o conteúdo, não o nome.
      digital: "",
      // Chip que representa este anexo no compositor (evidência de presença).
      ancora: origem.ancora || null,
      rotuloVisual: origem.rotulo || "",
      assinaturaVisual: "",
      // Colagem e arraste são intenção, não prova: o item só entra na
      // composição quando a ferramenta desenha o anexo (chip/miniatura).
      provisorio: Boolean(origem.provisorio),
      presenca: origem.provisorio ? "pendente" : "confirmada",
      faltas: 0,
      faltasTardias: 0,
      timerConfirmacao: null,
      cancelado: false,
    };
    estado.anexos.push(anexo);
    // Um anexo novo recoloca em jogo chips que tinham sido dispensados e
    // encerra qualquer pendência de verificação anterior.
    estado.chipsDispensados = [];
    estado.anexoNaoVerificado = false;
    estado.bannerOculto = false;
    registrarDiagnostico("capturado", {
      tipo: tipo,
      via: anexo.via,
      obteveFile: true,
      bytes: arquivo.size,
    });
    // Recalcula na hora: o aviso precisa declarar "analisando" enquanto a
    // extração não terminou, em vez de mostrar a classificação anterior.
    analisar();
    agendarReconciliacaoDeAnexos();
    if (anexo.provisorio) {
      // A plataforma precisa de um instante para desenhar o chip. A primeira
      // leitura depois desse descanso decide se o arquivo foi anexado.
      agendarConfirmacaoDeAnexo(anexo, DESCANSO_COLAGEM);
    }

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
      if (anexo.cancelado) return;
      anexo.status = "erro";
      anexo.erro = "falha ao ler";
      registrarDiagnostico("falha", { tipo: tipo, motivo: "leitura" });
      analisar();
    };
    leitor.onload = function () {
      var resultado = String(leitor.result || "");
      var base64 = resultado.indexOf(",") >= 0 ? resultado.split(",")[1] : resultado;
      anexo.digital = digitalDeBytes(base64);

      // Mesma digital já presente: é o mesmo anexo físico visto por outra
      // representação (File + miniatura, ou seleção repetida). Não analisa de
      // novo e não soma ocorrências.
      var gemeo = null;
      for (var i = 0; i < estado.anexos.length; i++) {
        var atual = estado.anexos[i];
        if (atual !== anexo && atual.digital && atual.digital === anexo.digital) {
          gemeo = atual;
          break;
        }
      }
      // Só funde quando a duplicata vem de uma leitura automática (miniatura ou
      // input da ferramenta). Duas seleções explícitas do mesmo conteúdo são
      // dois anexos na composição e valem duas vezes.
      var automatica =
        anexo.via === "preview" || anexo.via === "input" || (gemeo && (gemeo.via === "preview" || gemeo.via === "input"));
      if (gemeo && automatica) {
        if (!gemeo.ancora && anexo.ancora) gemeo.ancora = anexo.ancora;
        if (!gemeo.rotuloVisual && anexo.rotuloVisual) gemeo.rotuloVisual = anexo.rotuloVisual;
        descartarAnexo(anexo);
        analisar();
        return;
      }

      // Arquivo que já saiu da composição não volta só porque o input da
      // ferramenta ainda guarda o File antigo. Um evento novo do colaborador
      // (escolher, colar, soltar) sempre vale.
      if (via === "input" && (estado.digestesDescartados || []).indexOf(anexo.digital) >= 0) {
        descartarAnexo(anexo);
        registrarDiagnostico("ignorado", { motivo: "arquivo já removido" });
        analisar();
        return;
      }
      if (via !== "input") esquecerDigitalDescartada(anexo.digital);

      if (anexo.provisorio) {
        // Bytes lidos, extração adiada: a análise local só começa quando a
        // ferramenta desenha o anexo. Processar antes seria analisar um arquivo
        // que pode nunca entrar na composição.
        anexo.status = "aguardando";
        anexo.fonte = arquivo;
        analisar();
        return;
      }

      iniciarExtracao(anexo, base64, inicio);
    };
    leitor.readAsDataURL(arquivo);
    return true;
  }

  /**
   * Relê os bytes no instante da confirmação de presença e dispara a extração
   * local. O File fica retido só até aqui: depois disso restam metadados.
   */
  function iniciarExtracaoDeArquivo(anexo) {
    var arquivo = anexo.fonte;
    if (!arquivo) return;
    anexo.status = "lendo";
    analisar();
    var leitor = new FileReader();
    leitor.onerror = function () {
      if (anexo.cancelado) return;
      anexo.status = "erro";
      anexo.erro = "falha ao ler";
      registrarDiagnostico("falha", { tipo: anexo.tipo, motivo: "leitura" });
      analisar();
    };
    leitor.onload = function () {
      if (anexo.cancelado) return;
      var resultado = String(leitor.result || "");
      var base64 = resultado.indexOf(",") >= 0 ? resultado.split(",")[1] : resultado;
      iniciarExtracao(anexo, base64, Date.now());
    };
    leitor.readAsDataURL(arquivo);
  }

  /**
   * Extração local (offscreen) de um anexo já capturado e confirmado na
   * composição. Fica separada da captura porque um arquivo colado ou arrastado
   * só chega aqui depois de a ferramenta desenhá-lo no compositor.
   */
  function iniciarExtracao(anexo, base64, inicio) {
    // Resultado de um arquivo que já saiu da composição não pode iniciar
    // trabalho nem voltar ao aviso.
    if (!anexo || anexo.cancelado || estado.anexos.indexOf(anexo) < 0) return;
    var tipo = anexo.tipo;
    anexo.fonte = null;
    anexo.status = "analisando";
    analisar();

    var concluido = false;
    // PDF de várias páginas demora mais que uma imagem; o prazo acompanha o
    // tipo, mas continua sendo um limite real — nunca sucesso presumido.
    var prazo = setTimeout(
      function () {
        if (concluido) return;
        concluido = true;
        if (anexo.cancelado) return;
        anexo.status = "erro";
        anexo.erro = "tempo esgotado";
        registrarDiagnostico("falha", {
          tipo: tipo,
          motivo: "timeout",
          ms: Date.now() - inicio,
        });
        analisar();
      },
      tipo === "pdf" ? 40000 : 25000,
    );

    try {
      chrome.runtime.sendMessage(
        {
          tipo: "EXTRAIR_ANEXO",
                      anexo: {
              nome: anexo.nome,
              tipo: tipo,
              mime: anexo.mime || "",
              dados: base64,
            },
        },
        function (resposta) {
          if (concluido) return;
          concluido = true;
          clearTimeout(prazo);
          // Resultado de anexo que não pertence mais à composição é
          // descartado: risco antigo não reaparece depois da remoção.
          if (anexo.cancelado || estado.anexos.indexOf(anexo) < 0) {
            registrarDiagnostico("descartado", { tipo: tipo, motivo: "fora da composição" });
            return;
          }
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
          anexo.regrasDesatualizadas = false;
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
      if (anexo.cancelado) return;
      anexo.status = "erro";
      anexo.erro = "extensão recarregada";
      registrarDiagnostico("falha", { tipo: tipo, motivo: "envio" });
      analisar();
    }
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
