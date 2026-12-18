/**
 * Sentinela — service worker (Manifest V3).
 *
 * Centraliza TODAS as chamadas de rede, evitando CORS/mixed content nas
 * páginas das IAs. Funciona igual no Chrome e no Microsoft Edge.
 *
 * Cada pedido leva X-API-Token com o código de conexão copiado do painel
 * (Monitoramento > Código de conexão). Sem o código, o servidor recusa o envio. O popup
 * mostra o aviso em vez de falhar em silêncio. Alertas que falham por rede
 * entram em uma fila persistente e são reenviados por alarme; o cache de regras
 * mantém o aviso funcionando enquanto o servidor estiver fora do ar.
 */
"use strict";

// O arquivo baixado pelo painel injeta aqui a URL pública do servidor. Assim a
// extensão já chega configurada e o colaborador só informa a identificação.
try {
  importScripts("config.js");
} catch (erro) {
  /* configuração antiga sem config.js: a URL pode ser informada nas Opções */
}

// As abas visíveis consultam a versão da configuração a cada 5 segundos; o
// cache de 30 s evita repetir a consulta quando a mesma aba pede de novo. O
// alarme de 1 minuto é a rede de segurança com a aba em segundo plano. A matriz
// completa (regras, mensagens, áreas e chats) só é baixada quando a versão muda.
const INTERVALO_SYNC = 30 * 1000;
const VERSAO_EXTENSAO = chrome.runtime.getManifest().version;
const LIMITE_TEXTO_ANEXO = 60000;
// O Render Free pode acordar devagar; 20 s evita "Failed to fetch" em cold start.
const TIMEOUT_MS = 20000;
const TENTATIVAS = 2;
const LIMITE_FILA = 100;
const ALARME_SYNC = "sentinela-sync";
const ALARME_FILA = "sentinela-fila";

// Sem endereço local: a extensão só fala com o servidor publicado na nuvem.
// O ZIP do painel traz a URL em config.js; no ZIP público, o código completo
// copiado do painel carrega a URL junto com o token.
const SERVIDOR_PADRAO = String(globalThis.SENTINELA_SERVIDOR_PADRAO || "").trim();

const CONFIGURACAO_PADRAO = {
  serverUrl: SERVIDOR_PADRAO,
  apiToken: "",
  departamento: "",
  colaborador: "",
};

// Estado do campo de entrada por aba, usado apenas pelo popup. Fica na memória
// do service worker e, quando disponível, em chrome.storage.session — assim
// sobrevive à suspensão do worker sem guardar qualquer conteúdo da página.
const ESTADOS_CAMPO = new Map();
const ARMAZENAMENTO_SESSAO = Boolean(chrome.storage && chrome.storage.session);

function chaveCampo(tabId) {
  return "campo-aba-" + tabId;
}

async function gravarEstadoCampo(tabId, dados) {
  ESTADOS_CAMPO.set(String(tabId), dados);
  if (!ARMAZENAMENTO_SESSAO) return;
  try {
    await chrome.storage.session.set({ [chaveCampo(tabId)]: dados });
  } catch (erro) {
    /* sessão de armazenamento indisponível: a memória do worker é suficiente */
  }
}

async function lerEstadoCampo(tabId) {
  if (ARMAZENAMENTO_SESSAO) {
    try {
      const dados = await chrome.storage.session.get(chaveCampo(tabId));
      const campo = dados && dados[chaveCampo(tabId)];
      if (campo) return campo;
    } catch (erro) {
      /* cai para a memória */
    }
  }
  return ESTADOS_CAMPO.get(String(tabId)) || null;
}

async function limparEstadoCampo(tabId) {
  ESTADOS_CAMPO.delete(String(tabId));
  if (!ARMAZENAMENTO_SESSAO) return;
  try {
    await chrome.storage.session.remove(chaveCampo(tabId));
  } catch (erro) {
    /* nada a limpar */
  }
}

const CHAVES = {
  configuracao: "configuracao",
  cache: "cacheConfig",
  status: "statusConexao",
  sincronizacao: "estadoSincronizacao",
  fila: "filaAlertasPendentes",
  filaAntiga: "filaAlertas",
  ultimoAlerta: "ultimoAlerta",
  dispositivo: "dispositivoId",
  registroDispositivo: "ultimoRegistroDispositivo",
  sitesPendentes: "sitesPendentesPermissao",
};

// ---------------------------------------------------------------------------
// Utilidades de armazenamento
// ---------------------------------------------------------------------------

async function lerArmazenado(chave, valorPadrao) {
  const resultado = await chrome.storage.local.get(chave);
  return resultado[chave] === undefined ? valorPadrao : resultado[chave];
}

async function salvarArmazenado(chave, valor) {
  await chrome.storage.local.set({ [chave]: valor });
}

let promessaDispositivo = null;

/**
 * Identificador aleatório desta instalação. Não é o nome da pessoa e não
 * identifica o colaborador: serve para o painel listar e desconectar um
 * navegador específico sem renovar o código de todos os outros.
 */
async function obterDispositivoId() {
  if (promessaDispositivo) return promessaDispositivo;
  promessaDispositivo = (async function () {
    const salvo = String(await lerArmazenado(CHAVES.dispositivo, "")).trim();
    if (/^[A-Za-z0-9_-]{8,80}$/.test(salvo)) return salvo;
    let id = "";
    try {
      if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        id = "dev-" + crypto.randomUUID();
      }
    } catch (erro) {
      /* ambientes sem randomUUID */
    }
    if (!id) {
      id = "dev-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 12);
    }
    await salvarArmazenado(CHAVES.dispositivo, id);
    return id;
  })().finally(function () {
    promessaDispositivo = null;
  });
  return promessaDispositivo;
}

function criarEventoId() {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch (erro) {
    /* ambientes sem randomUUID */
  }
  return "evt-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
}

async function lerFila() {
  const valor = await lerArmazenado(CHAVES.fila, []);
  return Array.isArray(valor) ? valor : [];
}

async function salvarFila(fila) {
  await salvarArmazenado(CHAVES.fila, fila.slice(-LIMITE_FILA));
}

async function enfileirarAlerta(alerta) {
  const fila = await lerFila();
  const id = alerta.evento_id;
  if (id && fila.some(function (item) { return item.evento_id === id; })) return;
  fila.push({
    ...alerta,
    evento_id: id || criarEventoId(),
    tentativas: Number(alerta.tentativas || 0),
    criadoEm: Date.now(),
  });
  await salvarFila(fila);
  await garantirAlarmeFila();
}

async function garantirAlarmeSync() {
  // Um minuto é o menor período aceito por todas as versões do Chrome/Edge.
  // O alarme é só uma rede de segurança: as abas com IA aberta também
  // consultam a versão ao ganhar foco e a cada 5 segundos.
  try {
    await chrome.alarms.create(ALARME_SYNC, { periodInMinutes: 1 });
  } catch (erro) {
    // Sem alarme, a verificação feita pelo content script continua ativa.
  }
}

async function garantirAlarmeFila() {
  try {
    await chrome.alarms.create(ALARME_FILA, { delayInMinutes: 1, periodInMinutes: 1 });
  } catch (erro) {
    /* a fila também é processada ao abrir a extensão */
  }
}

// Hosts que já entram pelo content_scripts do manifest. Os demais chats
// configurados no painel são injetados por chrome.scripting quando o
// navegador autoriza o domínio.
const HOSTS_ESTATICOS = [
  "chatgpt.com",
  "chat.openai.com",
  "gemini.google.com",
  "claude.ai",
  "copilot.microsoft.com",
  "copilot.cloud.microsoft",
  "copilot.com",
];
const ID_SCRIPT_DINAMICO = "sentinela-sites-dinamicos";

function hostsDinamicos(sites, sitesAtivos) {
  const hosts = [];
  const ativos = Array.isArray(sitesAtivos) ? sitesAtivos : null;
  (Array.isArray(sites) ? sites : []).forEach(function (site) {
    // Ao registrar scripts novos, considera só as IAs monitoradas ativas. A lista completa
    // é usada para injetar/avisar abas já abertas e limpar avisos de IAs que
    // acabaram de ser desativadas.
    if (ativos && ativos.indexOf(String((site && site.id) || "")) < 0) return;
    (Array.isArray(site && site.hosts) ? site.hosts : []).forEach(function (host) {
      const limpo = String(host || "")
        .trim()
        .toLowerCase()
        .replace(/^www\./, "");
      if (
        limpo &&
        HOSTS_ESTATICOS.indexOf(limpo) < 0 &&
        hosts.indexOf(limpo) < 0
      ) {
        hosts.push(limpo);
      }
    });
  });
  return hosts;
}

function origensDosHosts(hosts) {
  const origens = [];
  hosts.forEach(function (host) {
    origens.push("https://" + host + "/*");
    origens.push("https://*." + host + "/*");
  });
  return origens;
}

/**
 * Injeta o detector nos chats adicionados pelo painel. O navegador não deixa
 * uma extensão acessar um domínio novo sem autorização; por isso as Opções
 * mostram um botão para liberar os hosts configurados. A permissão é lembrada
 * pelo Chrome e os scripts são registrados de novo a cada sincronização.
 */
async function registrarSitesDinamicos(sites, sitesAtivos) {
  if (!chrome.scripting || !chrome.permissions) return;
  const hosts = hostsDinamicos(sites, sitesAtivos);

  try {
    await chrome.scripting.unregisterContentScripts({ ids: [ID_SCRIPT_DINAMICO] });
  } catch (erro) {
    /* ainda não havia script registrado */
  }

  if (!hosts.length) {
    await salvarArmazenado(CHAVES.sitesPendentes, []);
    return;
  }

  // Uma permissão negada não pode impedir os outros chats de serem injetados.
  const autorizados = [];
  const pendentes = [];
  for (const host of hosts) {
    const origens = origensDosHosts([host]);
    let autorizado = false;
    try {
      autorizado = await chrome.permissions.contains({ origins: origens });
    } catch (erro) {
      autorizado = false;
    }
    if (autorizado) autorizados.push(host);
    else pendentes.push(host);
  }

  const origens = origensDosHosts(autorizados);
  if (!origens.length) {
    await salvarArmazenado(CHAVES.sitesPendentes, pendentes);
    return;
  }

  try {
    await chrome.scripting.registerContentScripts([
      {
        id: ID_SCRIPT_DINAMICO,
        matches: origens,
        js: ["detectores.js", "content.js"],
        runAt: "document_idle",
        persistAcrossSessions: true,
      },
    ]);
    await salvarArmazenado(CHAVES.sitesPendentes, pendentes);
  } catch (erro) {
    await salvarArmazenado(CHAVES.sitesPendentes, hosts);
  }
}

/**
 * Injeta o detector nas abas de IAs novas que já estavam abertas. O content
 * script tem uma trava de inicialização, então isso é seguro mesmo quando o
 * registro dinâmico já o carregou.
 */
async function injetarNasAbasAbertas(sites, sitesAtivos) {
  if (!chrome.tabs || !chrome.scripting) return;
  // Inclui os hosts estáticos para substituir uma instância órfã que tenha
  // ficado na aba depois de uma atualização da extensão. O guard do content
  // script evita duplicar a interface quando a instância ainda está viva.
  const hosts = HOSTS_ESTATICOS.concat(hostsDinamicos(sites, sitesAtivos));
  if (!hosts.length) return;

  let abas = [];
  try {
    abas = await chrome.tabs.query({ url: origensDosHosts(hosts) });
  } catch (erro) {
    return;
  }

  for (const aba of abas) {
    if (!aba.id) continue;
    try {
      await chrome.scripting.executeScript({
        target: { tabId: aba.id },
        files: ["detectores.js", "content.js"],
      });
    } catch (erro) {
      /* aba fechada, descartada ou sem acesso no momento */
    }
  }
}

/**
 * Entrega a nova política às abas de IA já abertas no mesmo instante. O
 * chrome.storage também avisa os content scripts, mas essa notificação direta
 * elimina a dependência do próximo ciclo de alarme (que pode levar minutos em
 * navegadores econômicos) e deixa a mudança visível sem recarregar a página.
 */
async function notificarAbasAtualizadas(cache) {
  if (!chrome.tabs || typeof chrome.tabs.sendMessage !== "function") return;
  const hosts = HOSTS_ESTATICOS.concat(hostsDinamicos(cache && cache.sites));
  const origens = [];
  hosts.forEach(function (host) {
    origens.push("https://" + host + "/*", "https://*." + host + "/*");
  });

  let abas = [];
  try {
    abas = await chrome.tabs.query({ url: origens });
  } catch (erro) {
    return;
  }

  for (const aba of abas) {
    if (!aba.id) continue;
    try {
      chrome.tabs.sendMessage(
        aba.id,
        { tipo: "CONFIG_ATUALIZADA", cache: cache },
        function () {
          // Abas sem content script ativo respondem com erro; não é um problema.
          void chrome.runtime.lastError;
        },
      );
    } catch (erro) {
      /* aba descartada ou sem acesso no momento */
    }
  }
}

let promessaFila = null;

/** Reenvia a fila em série; o evento_id mantém a operação idempotente. */
async function processarFila() {
  if (promessaFila) return promessaFila;
  promessaFila = (async function () {
    const fila = await lerFila();
    if (!fila.length) {
      await chrome.alarms.clear(ALARME_FILA);
      return;
    }
    const configuracao = await obterConfiguracao();
    if (!(configuracao.apiToken || "").trim()) return;
    if (!identificacaoCompleta(configuracao)) return;
    const cache = await lerArmazenado(CHAVES.cache, null);
    if (cache && cache.monitoramentoAtivo === false) return;

    const restantes = [];
    for (const alerta of fila) {
      try {
        await requisitar("/api/alertas", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(alerta),
        });
      } catch (erro) {
        const mensagem = erro instanceof Error ? erro.message : "Falha ao reenviar.";
        // Código/token inválido não melhora com retry: descarta e avisa no popup.
        if (erroDefinitivo(mensagem)) {
          await registrarStatus(false, `Alerta descartado: ${mensagem}`);
          continue;
        }
        restantes.push({ ...alerta, tentativas: Number(alerta.tentativas || 0) + 1 });
      }
    }
    await salvarFila(restantes);
    if (restantes.length) await garantirAlarmeFila();
    else await chrome.alarms.clear(ALARME_FILA);
  })().finally(function () {
    promessaFila = null;
  });
  return promessaFila;
}

async function obterConfiguracao() {
  const salva = await lerArmazenado(CHAVES.configuracao, {});
  // A política de monitoramento não mora mais na configuração local. Campos
  // antigos são descartados para não voltarem a valer depois de uma migração.
  const { monitoramentoAtivo, sitesAtivos, ...resto } = salva || {};
  const configuracao = { ...CONFIGURACAO_PADRAO, ...resto };
  if (!String(configuracao.serverUrl || "").trim()) {
    configuracao.serverUrl = SERVIDOR_PADRAO;
  }
  // Instalações anteriores guardavam departamento e colaborador sem vincular o
  // código. A identificação existente continua válida e passa a ser marcada,
  // para ninguém precisar preencher tudo de novo depois da atualização.
  if (
    !String(configuracao.codigoIdentificado || "").trim() &&
    String(configuracao.departamento || "").trim() &&
    String(configuracao.colaborador || "").trim() &&
    String(configuracao.apiToken || "").trim()
  ) {
    configuracao.codigoIdentificado = String(configuracao.apiToken).trim();
    await salvarArmazenado(CHAVES.configuracao, configuracao);
  }
  return configuracao;
}

/**
 * Identificação obrigatória.
 *
 * Só vale o que foi confirmado no botão "Salvar conexão e identificação": o
 * código precisa estar vinculado a um departamento e a um colaborador. Testar
 * a conexão, sozinho, não identifica ninguém — e sem identificação a extensão
 * não registra alertas nem aparece no painel.
 */
function identificacaoCompleta(configuracao) {
  const token = String((configuracao && configuracao.apiToken) || "").trim();
  if (!token) return false;
  if (!String((configuracao && configuracao.departamento) || "").trim()) return false;
  if (!String((configuracao && configuracao.colaborador) || "").trim()) return false;
  return String((configuracao && configuracao.codigoIdentificado) || "").trim() === token;
}

function normalizarUrl(url) {
  const texto = String(url || CONFIGURACAO_PADRAO.serverUrl).trim();
  if (!texto) return "";
  try {
    const endereco = new URL(texto);
    // A extensão só fala com o servidor publicado em https.
    if (endereco.protocol !== "https:") return "";
    // Mesmo que a pessoa cole a URL do painel com /painel no fim, usa só a origem.
    return endereco.origin;
  } catch (erro) {
    return "";
  }
}

async function registrarStatus(conectado, mensagem) {
  await salvarArmazenado(CHAVES.status, {
    conectado: Boolean(conectado),
    mensagem: mensagem || "",
    verificadoEm: Date.now(),
  });
}

/**
 * Estado compartilhado do trabalho em andamento. As Opções e o popup leem
 * esta chave para mostrar "Sincronizando…" durante um teste/salvamento, em vez
 * de deixar cada tela com um estado próprio que pode ficar preso.
 */
async function registrarSincronizacao(estado, mensagem) {
  // O estado guarda se a identificação estava completa naquele instante. Sem
  // ela, a tela mostra "Não sincronizado" em vez de "Sincronizado".
  const configuracao = await obterConfiguracao();
  const identificado = identificacaoCompleta(configuracao);
  const novoEstado = estado === "sincronizando" || estado === "erro" ? estado : "ok";
  const texto = mensagem || "";
  const atual = await lerArmazenado(CHAVES.sincronizacao, null);
  // Regravar o mesmo estado a cada consulta acordava as duas telas sem que
  // nada tivesse mudado: era isso que fazia o indicador piscar sem parar.
  // Só o andamento é reafirmado (para renovar o prazo de 45 s).
  if (
    novoEstado !== "sincronizando" &&
    atual &&
    atual.estado === novoEstado &&
    atual.identificado === identificado &&
    atual.mensagem === texto
  ) {
    return;
  }
  const dados = {
    estado: novoEstado,
    identificado: identificado,
    mensagem: texto,
    atualizadoEm: Date.now(),
  };
  if (novoEstado === "sincronizando") dados.iniciadoEm = Date.now();
  await salvarArmazenado(CHAVES.sincronizacao, dados);
}

/** O ícone da extensão não exibe mais distintivo de sincronização. */
function limparDistintivo() {
  try {
    if (chrome.action && chrome.action.setBadgeText) {
      chrome.action.setBadgeText({ text: "" });
    }
  } catch (erro) {
    /* navegador sem distintivo */
  }
}

// ---------------------------------------------------------------------------
// Rede
// ---------------------------------------------------------------------------

async function requisitar(caminho, opcoes, configuracaoExplicita) {
  const configuracao = configuracaoExplicita || (await obterConfiguracao());
  const base = normalizarUrl(configuracao.serverUrl);
  if (!base) {
    throw new Error("O código completo não incluiu o endereço do servidor. Copie novamente em Monitoramento → Código de conexão.");
  }

  const controlador = new AbortController();
  const temporizador = setTimeout(() => controlador.abort(), TIMEOUT_MS);

  try {
    const cabecalhos = { ...(opcoes && opcoes.headers ? opcoes.headers : {}) };
    // Código de conexão copiado do painel, guardado nas Opções.
    const codigo = (configuracao.apiToken || "").trim();
    if (codigo) cabecalhos["X-API-Token"] = codigo;
    // O painel usa este identificador para listar e desconectar um dispositivo
    // sem afetar os demais.
    cabecalhos["X-Device-ID"] = await obterDispositivoId();

    const resposta = await fetch(`${base}${caminho}`, {
      ...opcoes,
      cache: "no-store",
      headers: cabecalhos,
      signal: controlador.signal,
    });

    if (!resposta.ok) {
      let detalhe = `HTTP ${resposta.status}`;
      try {
        const corpo = await resposta.json();
        if (corpo && corpo.erro) detalhe = corpo.erro;
      } catch (erro) {
        /* resposta sem JSON */
      }
      if (resposta.status === 401) {
        detalhe = "Código de conexão inválido ou ausente nas Opções.";
      }
      throw new Error(detalhe);
    }
    return await resposta.json();
  } catch (erro) {
    if (erro && erro.name === "AbortError") {
      throw new Error(
        "Tempo esgotado ao conectar em " + base + ". O servidor pode estar acordando; tente novamente.",
      );
    }
    if (erro instanceof TypeError) {
      throw new Error(
        "Não foi possível conectar a " + base + ". Confira a URL, a permissão de acesso do navegador e se o servidor está online.",
      );
    }
    throw erro;
  } finally {
    clearTimeout(temporizador);
  }
}

// ---------------------------------------------------------------------------
// Extração local de texto de imagens e PDFs (página offscreen)
// ---------------------------------------------------------------------------

let promessaOffscreen = null;

async function garantirOffscreen() {
  if (chrome.offscreen && typeof chrome.offscreen.hasDocument === "function") {
    if (await chrome.offscreen.hasDocument()) return;
  }
  if (promessaOffscreen) return promessaOffscreen;

  promessaOffscreen = chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: ["WORKERS", "BLOBS"],
      justification:
        "Extração local de texto de imagens e PDFs colados nas IAs, sem enviar conteúdo a servidores.",
    })
    .catch(async function (erro) {
      // Se a página já existe, o erro é inofensivo.
      try {
        if (await chrome.offscreen.hasDocument()) return;
      } catch (ignorado) {
        /* segue para o erro original */
      }
      throw erro;
    })
    .finally(function () {
      promessaOffscreen = null;
    });

  return promessaOffscreen;
}

function enviarParaOffscreen(mensagem) {
  return new Promise(function (resolver) {
    chrome.runtime.sendMessage(mensagem, function (resposta) {
      if (chrome.runtime.lastError) {
        resolver({ ok: false, erro: chrome.runtime.lastError.message });
        return;
      }
      resolver(resposta || { ok: false, erro: "Sem resposta da página de extração." });
    });
  });
}

const LIMITE_PREVIA = 8 * 1024 * 1024;

async function baixarPreviaImagem(url) {
  if (!/^https?:\/\//i.test(String(url || ""))) return { ok: false, motivo: "url inválida" };
  let controlador = null;
  let limite = null;
  try {
    if (typeof AbortController === "function") {
      controlador = new AbortController();
      limite = setTimeout(() => {
        try {
          controlador.abort();
        } catch (erro) {
          /* já encerrado */
        }
      }, 2500);
    }
  } catch (erro) {
    controlador = null;
  }
  try {
    const resposta = await fetch(url, {
      credentials: "omit",
      cache: "force-cache",
      signal: controlador ? controlador.signal : undefined,
    });
    if (limite) clearTimeout(limite);
    if (!resposta || !resposta.ok) return { ok: false, motivo: "origem recusou" };
    const mime = String((resposta.headers && resposta.headers.get("content-type")) || "image/png").split(";")[0].trim();
    if (mime && !/^image\//i.test(mime)) return { ok: false, motivo: "não é imagem" };
    const bytes = new Uint8Array(await resposta.arrayBuffer());
    if (!bytes.length || bytes.length > LIMITE_PREVIA) return { ok: false, motivo: "tamanho inválido" };
    let binario = "";
    const passo = 0x8000;
    for (let i = 0; i < bytes.length; i += passo) {
      binario += String.fromCharCode.apply(null, bytes.subarray(i, i + passo));
    }
    return {
      ok: true,
      mime: mime || "image/png",
      bytes: bytes.length,
      dados: "data:" + (mime || "image/png") + ";base64," + btoa(binario),
    };
  } catch (erro) {
    if (limite) clearTimeout(limite);
    return {
      ok: false,
      motivo:
        String((erro && erro.name) || "").toLowerCase() === "aborterror"
          ? "tempo esgotado"
          : "falha ao buscar a prévia",
    };
  }
}

async function extrairAnexo(anexo) {
  if (!anexo || !anexo.dados) {
    return { ok: false, codigo: "arquivo_vazio", erro: "Anexo vazio." };
  }
  if (anexo.tipo !== "imagem" && anexo.tipo !== "pdf") {
    return { ok: false, erro: "Tipo de anexo não suportado." };
  }

  try {
    await garantirOffscreen();
  } catch (erro) {
    return {
      ok: false,
      erro: "Não foi possível iniciar a extração local: " +
        (erro instanceof Error ? erro.message : "erro desconhecido"),
    };
  }

  const resposta = await enviarParaOffscreen({
    tipo: "OFFSCREEN_EXTRAIR",
    anexo: {
      nome: String(anexo.nome || "").slice(0, 120),
      tipo: anexo.tipo,
      mime: String(anexo.mime || ""),
      dados: anexo.dados,
    },
  });

  if (!resposta || resposta.ok === false) {
    return {
      ok: false,
      codigo: (resposta && resposta.codigo) || "falha_extracao_local",
      erro: (resposta && resposta.erro) || "Falha na extração local.",
    };
  }

  return { ok: true, texto: String(resposta.texto || "").slice(0, LIMITE_TEXTO_ANEXO) };
}

// ---------------------------------------------------------------------------
// Sincronização de configuração (cache para quando o servidor estiver off)
// ---------------------------------------------------------------------------

/** Nomes de área citados pelas regras, sem repetir. */
function areasDasRegras(regras) {
  const vistos = [];
  (Array.isArray(regras) ? regras : []).forEach(function (regra) {
    const nome = regra && regra.area ? String(regra.area).trim() : "";
    if (nome && vistos.indexOf(nome) < 0) vistos.push(nome);
  });
  return vistos;
}

/**
 * A lista de departamentos vem de `areas` em /api/config. Versões anteriores
 * do servidor não mandavam esse campo, então a lista também é montada a partir
 * da área de cada regra — o seletor funciona com qualquer versão publicada.
 */
function areasDaConfiguracao(config) {
  if (!config) return [];
  if (Array.isArray(config.areas) && config.areas.length) return config.areas.slice();
  return areasDasRegras(config.regras);
}

/**
 * Departamentos com identificador estável.
 *
 * O nome pode ser renomeado no painel; o id não muda. As Opções guardam os
 * dois para que um colaborador vinculado continue no mesmo departamento
 * depois de uma renomeação.
 */
function departamentosDaConfiguracao(config) {
  if (!config) return [];
  if (Array.isArray(config.departamentos) && config.departamentos.length) {
    return config.departamentos
      .filter(function (item) {
        return item && item.id !== undefined && item.nome;
      })
      .map(function (item) {
        return { id: item.id, nome: String(item.nome) };
      });
  }
  return areasDaConfiguracao(config).map(function (nome) {
    return { id: null, nome: String(nome) };
  });
}

async function registrarDispositivo(configuracao) {
  // O painel lista apenas navegadores identificados. Testar a conexão já não
  // basta para aparecer lá.
  if (!identificacaoCompleta(configuracao)) return { ok: false, ignorado: true };
  const id = await obterDispositivoId();
  return requisitar(
    "/api/dispositivos/registrar",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: id,
        colaborador: String(configuracao.colaborador || "").trim(),
        setor: String(configuracao.departamento || "").trim(),
        versao: VERSAO_EXTENSAO,
      }),
    },
    configuracao,
  );
}

/**
 * Mantém o último contato do painel atualizado sem uma escrita por minuto.
 * O poll de versão continua sendo a operação leve; o cadastro do dispositivo
 * é renovado a cada dez minutos e logo depois de uma mudança de configuração.
 */
async function registrarPeriodicamente(configuracao) {
  if (!identificacaoCompleta(configuracao)) return;
  const ultimo = Number(await lerArmazenado(CHAVES.registroDispositivo, 0)) || 0;
  if (ultimo && Date.now() - ultimo < 10 * 60 * 1000) return;
  try {
    await registrarDispositivo(configuracao);
    await salvarArmazenado(CHAVES.registroDispositivo, Date.now());
  } catch (erro) {
    const texto = erro instanceof Error ? erro.message : "Falha ao registrar dispositivo.";
    await registrarStatus(false, texto);
  }
}

/**
 * Serializa as sincronizações. Várias abas podem pedir a política ao mesmo
 * tempo; sem isso, uma resposta antiga poderia terminar depois da nova e
 * regravar o cache com uma IA que já foi desativada.
 */
let sincronizacaoEmCurso = null;

function sincronizarConfig(forcar, verificarRemoto, anunciar) {
  if (sincronizacaoEmCurso) {
    if (!forcar) return sincronizacaoEmCurso;
    return sincronizacaoEmCurso
      .catch(function () { return null; })
      .then(function () { return sincronizarConfig(true, verificarRemoto, anunciar); });
  }
  sincronizacaoEmCurso = sincronizarConfigInterno(forcar, verificarRemoto, anunciar).finally(
    function () {
      sincronizacaoEmCurso = null;
    },
  );
  return sincronizacaoEmCurso;
}

/**
 * Atualiza o cache de regras. Com `verificarRemoto`, consulta primeiro só a
 * versão da configuração; se nada mudou, nem abre a matriz completa.
 */
async function sincronizarConfigInterno(forcar, verificarRemoto, anunciar) {
  const cache = await lerArmazenado(CHAVES.cache, null);

  if (!forcar && !verificarRemoto && cache && Date.now() - cache.atualizadoEm < INTERVALO_SYNC) {
    return cache;
  }

  // Só o clique em Salvar anuncia "Sincronizando…". As consultas automáticas
  // (popup, abas monitoradas, alarme) atualizam em silêncio, para o indicador
  // não começar a girar sozinho logo que a tela abre.
  if (anunciar) await registrarSincronizacao("sincronizando", "Salvando configuração…");
  try {
    const configuracao = await obterConfiguracao();
    if (!configuracao.serverUrl) {
      throw new Error("O código completo não incluiu o endereço do servidor. Copie novamente em Monitoramento → Código de conexão.");
    }
    if (!(configuracao.apiToken || "").trim()) {
      throw new Error(
        "Código de conexão não configurado. Abra Opções e cole o código do painel, em Monitoramento.",
      );
    }

    if (!forcar && verificarRemoto && cache) {
      const versao = await requisitar("/api/config/versao", { method: "GET" });
      if (
        versao &&
        String(versao.versao_config || "") === String(cache.versaoConfig || "")
      ) {
        await registrarPeriodicamente(configuracao);
        // Nada mudou: o ciclo terminou aqui. Sem esta marca, a tela ficava em
        // "Sincronizando…" para sempre, porque cada consulta reabria o estado
        // em andamento antes de sair por este mesmo caminho.
        await registrarSincronizacao(
          "ok",
          identificacaoCompleta(configuracao)
            ? "Configuração sincronizada."
            : "Identificação pendente.",
        );
        return cache;
      }
    }

    const resposta = await requisitar("/api/config", { method: "GET" });
    if (!resposta || !Array.isArray(resposta.regras) || !resposta.mensagens) {
      throw new Error("Resposta de configuração inválida.");
    }

    const novoCache = {
      regras: resposta.regras,
      mensagens: resposta.mensagens,
      areas: areasDaConfiguracao(resposta),
      // Política global definida no painel; a extensão não a edita localmente.
      monitoramentoAtivo: resposta.monitoramento_ativo !== false,
      sitesAtivos: Array.isArray(resposta.sites_ativos)
        ? resposta.sites_ativos.slice()
        : ["chatgpt", "gemini", "claude", "copilot"],
      sites: Array.isArray(resposta.sites) ? resposta.sites.slice() : [],
      versaoConfig: String(resposta.versao_config || ""),
      codigoVersao: Number(resposta.codigo_versao) || 1,
      atualizadoEm: Date.now(),
    };
    await salvarArmazenado(CHAVES.cache, novoCache);
    await registrarSitesDinamicos(novoCache.sites, novoCache.sitesAtivos);
    // Inclui também as IAs desativadas para limpar avisos antigos que tenham
    // ficado abertos; o content script lê a política e não exibe nada nelas.
    await injetarNasAbasAbertas(novoCache.sites);
    await notificarAbasAtualizadas(novoCache);
    // O registro é feito depois de a configuração ser aceita. Se o painel
    // desconectou este navegador, a chamada de /api/config já retorna 403.
    // A identificação é obrigatória: sem ela o navegador não entra no painel.
    const identificado = identificacaoCompleta(configuracao);
    await registrarStatus(
      true,
      identificado
        ? "Configuração sincronizada."
        : "Conexão estabelecida. Identificação pendente.",
    );
    if (identificado) {
      await registrarDispositivo(configuracao);
      await salvarArmazenado(CHAVES.registroDispositivo, Date.now());
    }
    await registrarSincronizacao(
      "ok",
      identificado ? "Configuração sincronizada." : "Identificação pendente.",
    );
    return novoCache;
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : "Falha de conexão.";
    await registrarStatus(false, `Sem conexão: ${mensagem}`);
    await registrarSincronizacao("erro", mensagem);
    // Um dispositivo desconectado não deve continuar aplicando a última cópia
    // da matriz. O painel é a fonte de verdade; a extensão só volta depois de
    // ser reinstalada e registrar um novo identificador.
    if (/desconectado/i.test(mensagem)) {
      const vazio = {
        regras: [],
        mensagens: {},
        areas: [],
        monitoramentoAtivo: false,
        sitesAtivos: [],
        sites: [],
        versaoConfig: "",
        codigoVersao: 0,
        atualizadoEm: Date.now(),
      };
      await salvarArmazenado(CHAVES.cache, vazio);
      return vazio;
    }
    return cache; // cache offline, quando existir
  }
}

// ---------------------------------------------------------------------------
// Alertas (envio direto ao servidor da empresa)
// ---------------------------------------------------------------------------

function sanearAlerta(alerta) {
  const niveis = ["baixo", "medio", "alto"];
  const tipos = Array.isArray(alerta.tipos_detectados) ? alerta.tipos_detectados : [];

  return {
    data_hora:
      typeof alerta.data_hora === "string" && alerta.data_hora
        ? alerta.data_hora
        : new Date().toISOString(),
    site: String(alerta.site || "").slice(0, 120),
    departamento: String(alerta.departamento || "Não informado").slice(0, 80),
    colaborador: alerta.colaborador ? String(alerta.colaborador).slice(0, 80) : null,
    nivel_risco: niveis.indexOf(alerta.nivel_risco) >= 0 ? alerta.nivel_risco : "baixo",
    tipos_detectados: tipos.slice(0, 20).map(function (item) {
      if (typeof item === "string") return { tipo_detectado: item.slice(0, 80), risco: "alto" };
      return {
        tipo_detectado: String(item.tipo_detectado || item.tipo || "").slice(0, 80),
        risco: niveis.indexOf(item.risco) >= 0 ? item.risco : "alto",
        area: item.area ? String(item.area).slice(0, 60) : null,
      };
    }),
    acao: alerta.acao === "cancelou" ? "cancelou" : "enviou",
    evento_id: alerta.evento_id
      ? String(alerta.evento_id).slice(0, 64)
      : criarEventoId(),
    origem: ["texto", "colagem", "imagem", "pdf", "anexo"].indexOf(alerta.origem) >= 0
      ? alerta.origem
      : "texto",
  };
}

function erroDefinitivo(mensagem) {
  return /Código de conexão|Identificação|Departamento não|Colaborador não|desconectado|HTTP 400|HTTP 401|HTTP 403/.test(
    String(mensagem || ""),
  );
}

async function enviarAlerta(alerta) {
  const limpo = sanearAlerta(alerta);

  // Sem o código, o servidor recusaria o envio. O aviso aparece no popup na
  // hora, em vez de o alerta sumir sem explicação.
  const configuracao = await obterConfiguracao();
  const cache = await lerArmazenado(CHAVES.cache, null);

  async function recusar(mensagem) {
    await registrarStatus(false, mensagem);
    await salvarArmazenado(CHAVES.ultimoAlerta, {
      ok: false,
      mensagem: mensagem,
      em: Date.now(),
    });
    return { ok: false, mensagem: mensagem };
  }

  if (cache && cache.monitoramentoAtivo === false) {
    return recusar("Monitoramento desativado pelo painel. Nenhum alerta será registrado.");
  }
  if (!(configuracao.apiToken || "").trim()) {
    return recusar(
      "Código de conexão não configurado. Abra Opções e cole o código do painel, em Monitoramento.",
    );
  }

  // Sem departamento e sem colaborador não há auditoria: o alerta não é
  // anônimo. A extensão só registra com os dois campos preenchidos.
  if (!(configuracao.departamento || "").trim()) {
    return recusar("Departamento não configurado. Abra Opções e escolha o departamento.");
  }
  if (!(configuracao.colaborador || "").trim()) {
    return recusar(
      "Colaborador não configurado. Abra Opções e informe o identificador do colaborador.",
    );
  }
  // A identificação só vale depois de confirmada em "Salvar conexão e
  // identificação". Testar a conexão não habilita o envio de alertas.
  if (
    String(configuracao.codigoIdentificado || "").trim() !==
    String(configuracao.apiToken || "").trim()
  ) {
    return recusar(
      "Identificação pendente. Abra Opções, escolha o departamento, informe o colaborador e clique em Salvar conexão e identificação.",
    );
  }

  limpo.departamento = String(configuracao.departamento).trim().slice(0, 80);
  limpo.colaborador = String(configuracao.colaborador).trim().slice(0, 80);

  let ultimaFalha = "Falha ao registrar.";

  // Uma repetição imediata cobre o intervalo em que o Flask está iniciando;
  // se ainda falhar, a fila persistente tenta de novo via alarme.
  for (let tentativa = 1; tentativa <= TENTATIVAS; tentativa++) {
    try {
      const resultado = await requisitar("/api/alertas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(limpo),
      });
      await registrarStatus(true, "Alerta registrado.");
      await salvarArmazenado(CHAVES.ultimoAlerta, {
        ok: true,
        mensagem: resultado && resultado.duplicado ? "Alerta já registrado." : "Alerta registrado.",
        em: Date.now(),
      });
      return {
        ok: true,
        id: resultado && resultado.id,
        duplicado: !!(resultado && resultado.duplicado),
      };
    } catch (erro) {
      ultimaFalha = erro instanceof Error ? erro.message : "Falha ao registrar.";
      if (tentativa === TENTATIVAS) break;
      await new Promise(function (resolver) {
        setTimeout(resolver, 400);
      });
    }
  }

  // Erros de configuração não melhoram com retry. Falhas de rede, timeout,
  // 429 e 5xx entram na fila.
  const definitivo = erroDefinitivo(ultimaFalha);
  if (!definitivo) await enfileirarAlerta(limpo);

  await registrarStatus(
    false,
    definitivo ? `Alerta não registrado: ${ultimaFalha}` : `Alerta na fila para reenvio: ${ultimaFalha}`,
  );
  await salvarArmazenado(CHAVES.ultimoAlerta, {
    ok: false,
    mensagem: ultimaFalha,
    enfileirado: !definitivo,
    em: Date.now(),
  });
  return { ok: false, mensagem: ultimaFalha, enfileirado: !definitivo };
}

// ---------------------------------------------------------------------------
// Mensagens das páginas (content script, popup e opções)
// ---------------------------------------------------------------------------

if (chrome.tabs) {
  chrome.tabs.onRemoved.addListener(function (tabId) {
    limparEstadoCampo(tabId);
  });
  // Uma navegação invalida a leitura anterior; o content script avisa de novo
  // assim que localizar (ou não) o compositor na página nova.
  chrome.tabs.onUpdated.addListener(function (tabId, info) {
    if (info && (info.status === "loading" || info.url)) limparEstadoCampo(tabId);
  });
}

chrome.runtime.onMessage.addListener(function (mensagem, remetente, responder) {
  if (!mensagem || !mensagem.tipo) return false;

  (async function () {
    try {
      if (mensagem.tipo === "OBTER_CONFIG") {
        // A página aberta também participa da atualização transparente, mas
        // sem anunciar andamento: abrir o popup não inicia uma sincronização.
        const cache = await sincronizarConfig(false, true, false);
        responder({ ok: true, cache: cache });
        return;
      }

      if (mensagem.tipo === "OBTER_AREAS") {
        const configuracao = {
          serverUrl: normalizarUrl(mensagem.serverUrl || CONFIGURACAO_PADRAO.serverUrl),
          apiToken: String(mensagem.apiToken || "").trim(),
        };
        if (!configuracao.apiToken) {
          responder({ ok: false, erro: "Cole o código de conexão para carregar os departamentos." });
          return;
        }
        try {
          const resposta = await requisitar("/api/config", { method: "GET" }, configuracao);
          responder({
            ok: true,
            areas: areasDaConfiguracao(resposta),
            departamentos: departamentosDaConfiguracao(resposta),
          });
        } catch (erro) {
          responder({
            ok: false,
            erro: erro instanceof Error ? erro.message : "Servidor indisponível.",
          });
        }
        return;
      }

      if (mensagem.tipo === "SINCRONIZAR_AGORA") {
        // Usado apenas pelo clique em Salvar das Opções; não há mais botão
        // manual de sincronização na interface.
        await registrarSincronizacao("sincronizando", "Salvando configuração…");
        let cache = null;
        try {
          cache = await sincronizarConfig(true, false, true);
        } finally {
          // Qualquer saída (sucesso, erro ou exceção) fecha o andamento: a tela
          // nunca fica em "Sincronizando…" depois do clique em Salvar.
          const status = await lerArmazenado(CHAVES.status, null);
          const conectado = Boolean(status && status.conectado);
          const configuracao = await obterConfiguracao();
          const identificado = identificacaoCompleta(configuracao);
          await registrarSincronizacao(
            conectado ? "ok" : "erro",
            conectado
              ? identificado
                ? "Configuração sincronizada."
                : "Conexão estabelecida. Identificação pendente."
              : (status && status.mensagem) || "Falha de conexão.",
          );
          responder({ ok: conectado, cache: cache, status: status });
        }
        return;
      }

      if (mensagem.tipo === "REGISTRAR_ALERTA") {
        responder(await enviarAlerta(mensagem.alerta || {}));
        return;
      }

      if (mensagem.tipo === "EXTRAIR_ANEXO") {
        responder(await extrairAnexo(mensagem.anexo || {}));
        return;
      }

      // Bytes de uma prévia que a própria ferramenta já carregou (Gemini serve
      // a miniatura por https). O worker tem permissão de host; o content
      // script sofre CORS da página. Só lê, não envia nada a servidor algum.
      if (mensagem.tipo === "BAIXAR_PREVIA") {
        responder(await baixarPreviaImagem(mensagem.url || ""));
        return;
      }

      if (mensagem.tipo === "TESTAR_CONEXAO") {
        try {
          const inicio = Date.now();
          const configuracao = await obterConfiguracao();
          const base = normalizarUrl(configuracao.serverUrl);
          if (!base) {
            throw new Error(
              "O código completo não incluiu o endereço do servidor. Copie novamente em Monitoramento → Código de conexão.",
            );
          }
          if (chrome.permissions && chrome.permissions.contains) {
            const autorizado = await chrome.permissions.contains({ origins: [base + "/*"] });
            if (!autorizado) {
              throw new Error(
                "O navegador não autorizou acesso a " +
                  base +
                  ". Salve as Opções e escolha Permitir quando o Chrome perguntar.",
              );
            }
          }
          // /api/ping prova que a rede e a URL funcionam; /api/config também
          // confere o código de conexão.
          await requisitar("/api/ping", { method: "GET" });
          const resposta = await requisitar("/api/config", { method: "GET" });
          // Testar a conexão não registra o navegador no painel nem conclui a
          // identificação: isso só acontece ao salvar com departamento e
          // colaborador escolhidos.
          const identificado = identificacaoCompleta(configuracao);
          const totalRegras = resposta && Array.isArray(resposta.regras) ? resposta.regras.length : 0;
          await registrarStatus(
            true,
            identificado
              ? "Conexão estabelecida."
              : "Conexão estabelecida. Identificação pendente.",
          );
          await registrarSincronizacao(
            "ok",
            identificado ? "Conexão estabelecida." : "Identificação pendente.",
          );
          responder({
            ok: true,
            identificado: identificado,
            mensagem: `${totalRegras} ${totalRegras === 1 ? "regra" : "regras"}`,
            totalRegras: totalRegras,
            latenciaMs: Date.now() - inicio,
          });
        } catch (erro) {
          const texto = erro instanceof Error ? erro.message : "Servidor indisponível.";
          await registrarStatus(false, texto);
          await registrarSincronizacao("erro", texto);
          responder({ ok: false, mensagem: texto });
        }
        return;
      }

      if (mensagem.tipo === "ESTADO_CAMPO") {
        // Enviado apenas por content scripts de páginas monitoradas.
        const tabId = remetente && remetente.tab ? remetente.tab.id : null;
        if (tabId !== null && tabId !== undefined) {
          await gravarEstadoCampo(tabId, {
            // true = campo encontrado; false = IA monitorada sem campo;
            // null = IA fora da política (o popup não mostra aviso).
            encontrado:
              mensagem.encontrado === true ? true : mensagem.encontrado === false ? false : null,
            site: String(mensagem.site || ""),
            em: Date.now(),
          });
        }
        responder({ ok: true });
        return;
      }

      if (mensagem.tipo === "OBTER_ESTADO_CAMPO") {
        const tabId = Number(mensagem.tabId);
        const campo = Number.isFinite(tabId) ? await lerEstadoCampo(tabId) : null;
        responder({ ok: true, campo: campo });
        return;
      }

      if (mensagem.tipo === "OBTER_ESTADO") {
        const [configuracao, status, cache, ultimoAlerta, sitesPendentes, sincronizacao] =
          await Promise.all([
            obterConfiguracao(),
            lerArmazenado(CHAVES.status, null),
            lerArmazenado(CHAVES.cache, null),
            lerArmazenado(CHAVES.ultimoAlerta, null),
            lerArmazenado(CHAVES.sitesPendentes, []),
            lerArmazenado(CHAVES.sincronizacao, null),
          ]);
        // O popup mostra a política do servidor, não uma preferência local.
        const politica = cache
          ? {
              monitoramentoAtivo: cache.monitoramentoAtivo !== false,
              sitesAtivos: Array.isArray(cache.sitesAtivos) ? cache.sitesAtivos : [],
            }
          : {};
        responder({
          ok: true,
          configuracao: { ...configuracao, ...politica },
          identificado: identificacaoCompleta(configuracao),
          status: status,
          sincronizacao: sincronizacao,
          ultimoAlerta: ultimoAlerta,
          versao: VERSAO_EXTENSAO,
          dispositivoId: await obterDispositivoId(),
          sites: cache && Array.isArray(cache.sites) ? cache.sites : [],
          sitesPendentes: Array.isArray(sitesPendentes) ? sitesPendentes : [],
          cache: cache
            ? {
                totalRegras: cache.regras ? cache.regras.length : 0,
                atualizadoEm: cache.atualizadoEm,
                areas:
                  Array.isArray(cache.areas) && cache.areas.length
                    ? cache.areas
                    : areasDasRegras(cache.regras),
              }
            : null,
        });
        return;
      }

      responder({ ok: false, erro: "Mensagem desconhecida." });
    } catch (erro) {
      responder({
        ok: false,
        erro: erro instanceof Error ? erro.message : "Erro inesperado no service worker.",
      });
    }
  })();

  return true; // resposta assíncrona
});

// ---------------------------------------------------------------------------
// Ciclo de vida
// ---------------------------------------------------------------------------

chrome.runtime.onInstalled.addListener(async function () {
  const salva = await lerArmazenado(CHAVES.configuracao, null);
  if (!salva) await salvarArmazenado(CHAVES.configuracao, CONFIGURACAO_PADRAO);
  // A chave antiga era usada por uma versão que descartava a fila; a fila nova
  // só é removida quando o servidor confirma o registro.
  await chrome.storage.local.remove(CHAVES.filaAntiga);
  await obterDispositivoId();
  // Remove o "…"/"!" que versões anteriores deixavam sobre o ícone.
  limparDistintivo();
  // Uma atualização começa sem andamento herdado: se a versão anterior ficou
  // com "sincronizando" gravado, a tela abriria girando sem motivo. O estado
  // volta a ser definido no primeiro clique em Salvar.
  const sincronizacaoAntiga = await lerArmazenado(CHAVES.sincronizacao, null);
  if (sincronizacaoAntiga && sincronizacaoAntiga.estado === "sincronizando") {
    await chrome.storage.local.remove(CHAVES.sincronizacao);
  }
  await garantirAlarmeSync();
  await processarFila();

  // Primeira instalação (ou reinstalação, que apaga as Opções): abre a tela
  // para colar o código, em vez de ficar recusando alertas em silêncio.
  const configuracao = await obterConfiguracao();
  if (!(configuracao.apiToken || "").trim()) {
    await registrarStatus(false, "Código de conexão não configurado.");
    await chrome.runtime.openOptionsPage();
    return;
  }
  await sincronizarConfig(true);
});

chrome.runtime.onStartup.addListener(function () {
  limparDistintivo();
  void garantirAlarmeSync();
  // Registra os domínios já configurados antes de o usuário abrir uma nova IA.
  void sincronizarConfig(false, true);
  void processarFila();
});

chrome.alarms.onAlarm.addListener(function (alarme) {
  if (alarme.name === ALARME_SYNC) void sincronizarConfig(false, true);
  if (alarme.name === ALARME_FILA) void processarFila();
});

chrome.storage.onChanged.addListener(function (mudancas, area) {
  if (area !== "local" || !mudancas[CHAVES.configuracao]) return;
  // O salvamento em si já chama SINCRONIZAR_AGORA; sincronizar aqui também
  // duplicava a chamada e podia gravar "ok" antes do andamento começar.
  void garantirAlarmeSync();
});
