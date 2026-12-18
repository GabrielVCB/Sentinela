/** Sentinela — página de opções. */
"use strict";

// A configuração do painel pode injetar a URL pública em config.js. O
// colaborador informa apenas o código completo, que também pode carregar a URL.
const PADROES = {
  serverUrl: String(globalThis.SENTINELA_SERVIDOR_PADRAO || "").trim(),
  apiToken: "",
  departamento: "",
  colaborador: "",
};

let servidorAtual = PADROES.serverUrl;
const CHAVE_TEMA = "temaExtensao";
const CHAVE_TEMA_EM = "temaExtensaoEm";

/**
 * O painel entrega um único código no formato `https://servidor|codigo`.
 * Códigos antigos, só com o token, continuam válidos quando config.js já
 * trouxe a URL. O token enviado à API é sempre a parte depois do separador.
 */
function separarCodigo(valor) {
  const texto = String(valor || "").trim();
  const separador = texto.indexOf("|");
  if (separador > 0) {
    const url = texto.slice(0, separador).trim();
    const token = texto.slice(separador + 1).trim();
    if (/^https:\/\//i.test(url) && token) {
      try {
        return { serverUrl: new URL(url).origin, apiToken: token };
      } catch (erro) {
        /* segue como token simples */
      }
    }
  }
  return { serverUrl: "", apiToken: texto };
}

function codigoDaTela() {
  const codigo = separarCodigo(el.token.value);
  if (codigo.serverUrl) servidorAtual = codigo.serverUrl;
  return codigo;
}

const el = {};
// Departamentos carregados do servidor. É usado também por idDoDepartamento
// ao salvar uma identificação nova.
const estado = { departamentos: [] };
let avisoPermissao = "";
let sitesConhecidos = [];
let sitesTotais = [];
let sitesPendentes = [];
let configuracaoSalva = null;
// Último estado carregado e se há edição local ainda não salva. O indicador
// "Estado de sincronização" usa os dois: mostra "Alterações não salvas"
// enquanto o formulário difere do que está gravado.
let ultimoResumo = null;
let pendenteAtual = false;
let salvandoAgora = false;
// Código para o qual a identificação atual foi confirmada. Não muda ao testar
// um código novo: assim, se o teste falhar, departamento e colaborador antigos
// continuam válidos até uma conexão bem-sucedida.
let codigoDaConexao = "";

/**
 * Servidor na internet exige permissão do navegador para ser acessado.
 * A permissão é pedida na hora de salvar, com o endereço exato informado.
 */
async function garantirPermissao(url) {
  if (!/^https:\/\//i.test(url)) return { ok: false, mensagem: "Use uma URL https do servidor." };
  let origem = "";
  try {
    origem = new URL(url).origin + "/*";
  } catch (erro) {
    return { ok: false, mensagem: "URL inválida." };
  }

  try {
    // A permissão ampla de hosts já cobre o servidor e as IAs novas. Se ela
    // estiver presente, não há prompt nem dependência do clique em Salvar.
    const jaAutorizado = await chrome.permissions.contains({ origins: [origem] });
    if (jaAutorizado) return { ok: true };

    const concedido = await chrome.permissions.request({ origins: [origem] });
    return concedido
      ? { ok: true }
      : {
          ok: false,
          mensagem:
            "O navegador não autorizou o acesso a " +
            origem.replace(/\/\*$/, "") +
            ". Clique em Salvar novamente e escolha Permitir.",
        };
  } catch (erro) {
    return { ok: false, mensagem: erro instanceof Error ? erro.message : "Falha ao pedir permissão." };
  }
}

function enviar(mensagem) {
  return new Promise(function (resolver) {
    let concluido = false;
    const finalizar = function (resposta) {
      if (concluido) return;
      concluido = true;
      clearTimeout(temporizador);
      resolver(resposta);
    };
    // Uma mensagem sem resposta não pode deixar a tela em "Atualizando"
    // para sempre. O limite é maior que o timeout de rede do service worker.
    const temporizador = setTimeout(function () {
      finalizar({
        ok: false,
        erro: "O service worker demorou para responder. Tente novamente.",
      });
    }, 30000);
    try {
      chrome.runtime.sendMessage(mensagem, function (resposta) {
        if (chrome.runtime.lastError) {
          finalizar({ ok: false, erro: chrome.runtime.lastError.message });
          return;
        }
        finalizar(resposta || { ok: false, erro: "Sem resposta do service worker." });
      });
    } catch (erro) {
      finalizar({ ok: false, erro: erro.message });
    }
  });
}

function avisar(elemento, texto, tipo) {
  elemento.textContent = texto;
  elemento.className = "resultado " + (tipo || "");
}

function plural(total, singular, plural) {
  return total + " " + (Number(total) === 1 ? singular : plural);
}

function quando(ms) {
  if (!ms) return "nunca";
  return new Date(ms).toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Departamentos vêm das áreas cadastradas no painel, para ninguém digitar um
 * nome que não existe. A lista carrega com o código já preenchido, sem
 * precisar salvar as configurações antes.
 */
function idDoDepartamento(nome) {
  const lista = estado.departamentos || [];
  const encontrado = lista.find(function (item) { return item.nome === nome; });
  return encontrado ? encontrado.id : undefined;
}

function montarDepartamentos(areas, atual, vazioTexto) {
  const lista = Array.isArray(areas) ? areas.slice() : [];
  const escolhido = String(atual || "");
  // Um valor antigo, gravado antes da lista existir, continua aparecendo.
  if (escolhido && lista.indexOf(escolhido) < 0) lista.unshift(escolhido);

  el.departamento.replaceChildren();
  const vazia = document.createElement("option");
  vazia.value = "";
  vazia.disabled = true;
  vazia.textContent = lista.length
    ? "Selecione o departamento"
    : vazioTexto || "Carregando departamentos…";
  el.departamento.appendChild(vazia);

  lista.forEach(function (nome) {
    const opcao = document.createElement("option");
    opcao.value = nome;
    opcao.textContent = nome;
    el.departamento.appendChild(opcao);
  });

  el.departamento.value = escolhido;
}

/**
 * Mantém o colaborador no mesmo departamento quando ele é renomeado.
 *
 * Se o nome salvo não existe mais, procura pelo id guardado junto da
 * configuração. Sem correspondência, o seletor fica vazio e a próxima
 * gravação exige a escolha de um departamento válido.
 */
async function reconciliarDepartamento(departamentos, atual) {
  if (!Array.isArray(departamentos) || !departamentos.length) return;
  const nomes = departamentos.map(function (item) { return item.nome; });
  if (atual && nomes.indexOf(atual) >= 0) return;

  const guardado = await chrome.storage.local.get("configuracao");
  const configuracao = guardado.configuracao || {};
  const idSalvo = configuracao.departamentoId;
  const encontrado = departamentos.find(function (item) {
    return idSalvo !== undefined && idSalvo !== null && String(item.id) === String(idSalvo);
  });
  if (!encontrado) return;

  el.departamento.replaceChildren();
  const opcao = document.createElement("option");
  opcao.value = encontrado.nome;
  opcao.textContent = encontrado.nome;
  el.departamento.appendChild(opcao);
  el.departamento.value = encontrado.nome;
  await chrome.storage.local.set({
    configuracao: Object.assign({}, configuracao, {
      departamento: encontrado.nome,
      departamentoId: encontrado.id,
    }),
  });
}

let timerAreas = null;

/**
 * Busca as áreas no servidor usando o endereço definido pela configuração e o
 * código que está na tela, sem gravar nada. Assim o seletor já abre preenchido.
 */
async function carregarAreas(mostrarErro) {
  const dadosCodigo = codigoDaTela();
  const servidor = servidorAtual.trim();
  const codigo = dadosCodigo.apiToken;
  const atual = el.departamento.value;

  if (!/^https:\/\//i.test(servidor) || !codigo) {
    montarDepartamentos([], atual, "Cole o código de conexão");
    return;
  }

  const resposta = await enviar({
    tipo: "OBTER_AREAS",
    serverUrl: servidor,
    apiToken: codigo,
  });

  if (resposta.ok) {
    estado.departamentos = resposta.departamentos || [];
    await reconciliarDepartamento(estado.departamentos, atual);
    montarDepartamentos(resposta.areas || [], el.departamento.value || atual);
    if (mostrarErro) {
      avisar(
        el.resultadoConexao,
        resposta.areas && resposta.areas.length
          ? plural(resposta.areas.length, "departamento carregado", "departamentos carregados") + "."
          : "O servidor respondeu sem departamentos cadastrados.",
        resposta.areas && resposta.areas.length ? "ok" : "erro",
      );
    }
    return;
  }

  // Falha ao consultar (código incompleto, por exemplo): mantém a lista que já
  // estava na tela em vez de esvaziar o seletor.
  if (el.departamento.options.length <= 1) {
    montarDepartamentos([], atual, "Não foi possível carregar");
  }
  if (mostrarErro) {
    avisar(el.resultadoConexao, "Falha ao carregar departamentos: " + (resposta.erro || "servidor indisponível"), "erro");
  }
}

function agendarAreas() {
  clearTimeout(timerAreas);
  timerAreas = setTimeout(function () {
    void carregarAreas(false);
  }, 500);
}

function desenharSites(sites, pendentes, ativos) {
  sitesTotais = Array.isArray(sites) ? sites.slice() : [];
  sitesPendentes = Array.isArray(pendentes) ? pendentes.slice() : [];
  const autorizados = new Set(Array.isArray(ativos) ? ativos : []);
  sitesConhecidos = sitesTotais.filter(function (site) {
    return site && autorizados.has(site.id);
  });
  el.sitesStatus.replaceChildren();
  el.sitesStatus.setAttribute("aria-busy", "false");

  if (!sitesConhecidos.length) {
    const vazio = document.createElement("li");
    vazio.className = "micro";
    vazio.textContent = "Nenhuma IA autorizada foi encontrada na configuração atual.";
    el.sitesStatus.appendChild(vazio);
  } else {
    sitesConhecidos.forEach(function (site) {
      const item = document.createElement("li");
      const nome = document.createElement("strong");
      nome.textContent = site.nome || site.id;
      const host = document.createElement("span");
      host.textContent = (site.hosts || []).join(" · ");
      item.appendChild(nome);
      item.appendChild(host);
      el.sitesStatus.appendChild(item);
    });
  }

  if (sitesPendentes.length) {
    el.permissaoSites.textContent =
      "Domínios ainda sem permissão no navegador: " + sitesPendentes.join(", ") + ".";
    el.permissaoSites.className = "dica erro";
  } else {
    el.permissaoSites.textContent = "";
    el.permissaoSites.className = "dica";
  }
}

async function autorizarPendentes() {
  if (!sitesPendentes.length) return true;
  const origens = [];
  sitesPendentes.forEach(function (host) {
    origens.push("https://" + host + "/*");
    origens.push("https://*." + host + "/*");
  });
  try {
    const concedido = await chrome.permissions.request({ origins: origens });
    if (!concedido) {
      avisar(el.resultadoConexao, "O navegador não autorizou os domínios adicionais.", "erro");
      return false;
    }
    return true;
  } catch (erro) {
    avisar(
      el.resultadoConexao,
      erro instanceof Error ? erro.message : "Falha ao pedir permissão.",
      "erro",
    );
    return false;
  }
}

function estadoDaSincronizacao(estado) {
  // Regra única, compartilhada com o popup: nada começa em "Sincronizando…".
  // Antes do primeiro salvamento a extensão está simplesmente não sincronizada;
  // o andamento só aparece depois do clique em Salvar.
  if (!estado) return { texto: "Não sincronizado", chave: "neutro" };
  const andamento = estado.sincronizacao;
  // Um worker interrompido pode deixar o registro em andamento. Depois de 45
  // segundos ele não representa mais uma operação viva.
  const emAndamento =
    andamento &&
    andamento.estado === "sincronizando" &&
    (!andamento.iniciadoEm || Date.now() - Number(andamento.iniciadoEm) < 45000);
  if (emAndamento) {
    return { texto: "Sincronizando…", chave: "atencao" };
  }
  if (andamento && andamento.estado === "erro") {
    return { texto: "Falha na sincronização", chave: "erro" };
  }
  // A identificação é obrigatória: só depois de salvar departamento e
  // colaborador a sincronização pode ser considerada concluída.
  if (!estado.identificado) {
    return { texto: "Não sincronizado", chave: "neutro" };
  }
  if (!estado.cache || !estado.cache.atualizadoEm) {
    return { texto: "Não sincronizado", chave: "neutro" };
  }
  if (estado.status && !estado.status.conectado) {
    return { texto: "Falha na sincronização", chave: "erro" };
  }
  const idade = Date.now() - Number(estado.cache.atualizadoEm || 0);
  if (idade > 24 * 60 * 60 * 1000) {
    return { texto: "Dados desatualizados", chave: "atencao" };
  }
  return { texto: "Sincronizado", chave: "ok" };
}

function pintarEstadoSincronizacao() {
  if (!el.estadoSincronizacao) return;
  if (salvandoAgora) {
    el.estadoSincronizacao.textContent = "Sincronizando…";
    el.estadoSincronizacao.className = "valor-status atencao";
    return;
  }
  if (pendenteAtual) {
    el.estadoSincronizacao.textContent = "Alterações não salvas";
    el.estadoSincronizacao.className = "valor-status atencao";
    return;
  }
  if (!ultimoResumo || !ultimoResumo.ok) {
    el.estadoSincronizacao.textContent = "Falha ao atualizar";
    el.estadoSincronizacao.className = "valor-status erro";
    return;
  }
  const sincronizacao = estadoDaSincronizacao(ultimoResumo);
  el.estadoSincronizacao.textContent = sincronizacao.texto;
  el.estadoSincronizacao.className = "valor-status " + sincronizacao.chave;
}

function atualizarResumo(estado) {
  ultimoResumo = estado || { ok: false };
  if (!estado || !estado.ok) {
    // Uma resposta perdida não pode deixar "Sincronizando…" na tela para
    // sempre. O estado local continua visível e o próximo ciclo tenta de novo.
    pintarEstadoSincronizacao();
    return;
  }
  el.sincronizacao.textContent =
    estado.cache && estado.cache.atualizadoEm
      ? new Date(estado.cache.atualizadoEm).toLocaleString("pt-BR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "nunca";
  if (el.sincronizacao) {
    const titulo = estado.cache && estado.cache.atualizadoEm
      ? new Date(estado.cache.atualizadoEm).toLocaleString("pt-BR")
      : "Nenhuma sincronização concluída.";
    el.sincronizacao.dataset.tituloBase = titulo;
    el.sincronizacao.title = titulo;
  }
  pintarEstadoSincronizacao();
  // Um pontinho de carregamento visual só existe enquanto há andamento: antes
  // de salvar, o estado é "Não sincronizado", sem animação.
  if (el.versao) {
    el.versao.textContent = estado.versao || chrome.runtime.getManifest().version;
  }
  const politica = estado.configuracao || {};
  const totalSites = sitesTotais.length;
  const ativos = Array.isArray(politica.sitesAtivos) ? politica.sitesAtivos.length : 0;
  el.politica.textContent = politica.monitoramentoAtivo === false
    ? "Monitoramento desativado"
    : ativos + " de " + totalSites + " IAs autorizadas";

  const status = estado.status;
  const conectado = Boolean(status && status.conectado);
  if (el.statusConexao) {
    const comErro = Boolean(status && status.mensagem && !conectado);
    el.statusConexao.textContent = conectado
      ? "Conectado"
      : comErro
        ? "Erro de conexão"
        : "Desconectado";
    el.statusConexao.className =
      "valor-status " + (conectado ? "ok" : comErro ? "erro" : "neutro");
  }
  if (status && status.mensagem) {
    el.sincronizacao.title = (el.sincronizacao.dataset.tituloBase || "") + " · " + status.mensagem;
  }
}

function configuracoesDaTela() {
  return {
    apiToken: el.token.value.trim(),
    departamento: el.departamento.value.trim(),
    colaborador: el.colaborador.value.trim(),
  };
}

function atualizarPendente() {
  if (!configuracaoSalva) {
    pendenteAtual = false;
    pintarEstadoSincronizacao();
    return;
  }
  const atual = configuracoesDaTela();
  pendenteAtual =
    atual.apiToken !== configuracaoSalva.apiToken ||
    atual.departamento !== configuracaoSalva.departamento ||
    atual.colaborador !== configuracaoSalva.colaborador;
  pintarEstadoSincronizacao();
}

function limparErrosCampos() {
  document.querySelectorAll(".erro-campo").forEach(function (erro) { erro.remove(); });
  [el.token, el.departamento, el.colaborador].forEach(function (campo) {
    if (!campo) return;
    campo.removeAttribute("aria-invalid");
  });
}

function marcarErroCampo(campo, mensagem) {
  if (!campo) return;
  limparErroCampo(campo);
  campo.setAttribute("aria-invalid", "true");
  const erro = document.createElement("p");
  erro.className = "erro-campo";
  erro.setAttribute("role", "alert");
  erro.textContent = mensagem;
  const rotulo = campo.closest("label") || campo.parentElement;
  rotulo.appendChild(erro);
}

function limparErroCampo(campo) {
  campo.removeAttribute("aria-invalid");
  const rotulo = campo.closest("label") || campo.parentElement;
  const erro = rotulo && rotulo.querySelector(".erro-campo");
  if (erro) erro.remove();
}

async function carregar() {
  // Atualiza a versão da política antes de desenhar a lista. Assim uma IA
  // desativada no painel some sem exigir "Testar conexão".
  await enviar({ tipo: "OBTER_CONFIG" });
  const estado = await enviar({ tipo: "OBTER_ESTADO" });
  if (!estado.ok) {
    avisar(el.resultadoConexao, estado.erro || "Falha ao carregar o estado.", "erro");
    return;
  }

  const configuracao = Object.assign({}, PADROES, estado.configuracao || {});
  servidorAtual = String(configuracao.serverUrl || PADROES.serverUrl || "")
    .trim()
    .replace(/\/+$/, "");
  el.token.value = configuracao.apiToken || "";
  el.colaborador.value = configuracao.colaborador || "";
  codigoDaConexao = String(
    configuracao.codigoIdentificado ||
      (configuracao.departamento && configuracao.colaborador ? configuracao.apiToken : "") ||
      "",
  ).trim();

  const areas = estado.cache ? estado.cache.areas : [];
  montarDepartamentos(areas, configuracao.departamento);
  // A lista do servidor é a fonte oficial: além de preencher a primeira
  // abertura, ela atualiza nomes renomeados e remove departamentos excluídos.
  // Aguarda a atualização antes de tirar a fotografia do que está salvo; sem
  // isso, o departamento mudava logo depois e a tela ficava marcada como
  // "Alterações não salvas" sem nenhuma edição do usuário.
  await carregarAreas(false);
  configuracaoSalva = configuracoesDaTela();
  atualizarPendente();
  desenharSites(estado.sites, estado.sitesPendentes, configuracao.sitesAtivos);
  atualizarResumo(estado);
}

async function salvar(silencioso, completo) {
  if (!silencioso && el.salvar && el.salvar.disabled) return false;
  if (!silencioso && el.salvar) {
    el.salvar.disabled = true;
    el.salvar.textContent = "Salvando…";
    salvandoAgora = true;
    pintarEstadoSincronizacao();
  }
  try {
    return await executarSalvamento(silencioso, completo);
  } catch (erro) {
    avisar(
      el.resultadoSalvar,
      erro instanceof Error ? erro.message : "Não foi possível salvar as configurações.",
      "erro",
    );
    return false;
  } finally {
    salvandoAgora = false;
    if (!silencioso && el.salvar) {
      el.salvar.disabled = false;
      el.salvar.textContent = "Salvar conexão e identificação";
    }
    atualizarPendente();
    // Mesmo que o service worker demore ou falhe, o estado visual sai de
    // "Sincronizando…" e reflete a última informação persistida.
    atualizarResumo(await enviar({ tipo: "OBTER_ESTADO" }));
  }
}

/**
 * Um código novo identifica outro vínculo. A identificação anterior não pode
 * ser reaproveitada: departamento e colaborador voltam a ficar em branco e o
 * usuário precisa preencher de novo antes de salvar.
 */
async function limparIdentificacaoSalva() {
  el.departamento.value = "";
  el.colaborador.value = "";
  const guardado = await chrome.storage.local.get("configuracao");
  const configuracao = guardado.configuracao || {};
  await chrome.storage.local.set({
    configuracao: Object.assign({}, configuracao, {
      departamento: "",
      departamentoId: null,
      colaborador: "",
      codigoIdentificado: "",
    }),
  });
  configuracaoSalva = configuracoesDaTela();
  atualizarPendente();
}

async function executarSalvamento(silencioso, completo) {
  if (!silencioso) limparErrosCampos();
  const exigirIdentificacao = completo !== false;
  let departamento = el.departamento.value.trim();
  let colaborador = el.colaborador.value.trim();
  const dadosCodigo = codigoDaTela();

  let endereco = null;
  try {
    endereco = new URL(servidorAtual);
  } catch (erro) {
    endereco = null;
  }
  if (!endereco || endereco.protocol !== "https:") {
    const mensagem =
      "O código de conexão deve incluir o endereço do servidor. Copie o código completo em Monitoramento → Código de conexão.";
    if (!silencioso) marcarErroCampo(el.token, mensagem);
    avisar(el.resultadoSalvar, mensagem, "erro");
    return false;
  }
  const servidor = endereco.origin;

  const codigo = dadosCodigo.apiToken;
  if (!codigo) {
    const mensagem = "Cole o código de conexão que aparece no painel, em Monitoramento.";
    if (!silencioso) marcarErroCampo(el.token, mensagem);
    avisar(el.resultadoSalvar, mensagem, "erro");
    return false;
  }

  // Testar/sincronizar não devem apagar uma identificação já salva: quando o
  // campo está vazio, o valor anterior é mantido. Se o código testado for novo
  // e a conexão der certo, `testar()` limpa a identificação depois da resposta.
  const guardado = await chrome.storage.local.get("configuracao");
  const anterior = guardado.configuracao || {};

  if (exigirIdentificacao && !departamento) {
    const mensagem = "Escolha o departamento. Ele é obrigatório para identificar a origem do alerta.";
    if (!silencioso) marcarErroCampo(el.departamento, mensagem);
    avisar(el.resultadoSalvar, mensagem, "erro");
    return false;
  }

  if (exigirIdentificacao && !colaborador) {
    const mensagem =
      "Informe o identificador do colaborador. Ele é obrigatório: os alertas não são anônimos.";
    if (!silencioso) marcarErroCampo(el.colaborador, mensagem);
    avisar(el.resultadoSalvar, mensagem, "erro");
    return false;
  }

  const permissao = await garantirPermissao(servidor);
  avisoPermissao = permissao.ok ? "" : permissao.mensagem || "";
  if (permissao.ok && !silencioso) {
    const dominiosOk = await autorizarPendentes();
    if (!dominiosOk) {
      avisoPermissao = "Configurações salvas, mas o navegador não autorizou todos os domínios.";
    }
  }

  const escolhido = departamento || anterior.departamento || "";
  const departamentoId =
    departamento && departamento !== anterior.departamento
      ? idDoDepartamento(departamento)
      : anterior.departamentoId;
  const configuracao = {
    serverUrl: servidor.replace(/\/+$/, ""),
    apiToken: codigo,
    departamento: escolhido,
    departamentoId: departamentoId,
    colaborador: colaborador || anterior.colaborador || "",
    // Guarda qual código está associado à identificação. O teste de um código
    // novo não troca este valor; só um salvamento completo o confirma.
    codigoIdentificado: completo !== false ? codigo : anterior.codigoIdentificado || "",
  };

  await chrome.storage.local.set({ configuracao: configuracao });
  if (completo !== false) codigoDaConexao = codigo;
  configuracaoSalva = configuracoesDaTela();
  atualizarPendente();

  if (!silencioso) {
    // Sincroniza na hora: confirma o código e já carrega a lista de departamentos.
    const sincronizado = await enviar({ tipo: "SINCRONIZAR_AGORA" });
    if (avisoPermissao) {
      avisar(el.resultadoSalvar, "Configurações salvas. " + avisoPermissao, "erro");
    } else if (!sincronizado.ok) {
      const mensagem =
        "Configurações salvas, mas o servidor recusou o código. Copie o valor de Código de conexão e salve de novo.";
      marcarErroCampo(el.token, mensagem);
      avisar(el.resultadoSalvar, mensagem, "erro");
    } else {
      avisar(el.resultadoSalvar, "Configurações salvas e código aceito.", "ok");
      setTimeout(function () {
        el.resultadoSalvar.textContent = "";
      }, 3000);
    }
    await carregar();
  }
  return true;
}

async function testar() {
  // Testar a conexão só precisa do endereço e do código; departamento e
  // colaborador podem ser preenchidos depois, antes de salvar de fato.
  const codigoAnterior = codigoDaConexao;
  const codigoAtual = separarCodigo(el.token.value).apiToken;
  const haviaIdentificacao = Boolean(
    configuracaoSalva && (configuracaoSalva.departamento || configuracaoSalva.colaborador),
  );
  const salvo = await salvar(true, false);
  if (!salvo) {
    avisar(el.resultadoConexao, el.resultadoSalvar.textContent, "erro");
    el.resultadoSalvar.textContent = "";
    return;
  }
  if (avisoPermissao) {
    avisar(el.resultadoConexao, avisoPermissao, "erro");
    return;
  }
  el.testar.disabled = true;
  el.testar.textContent = "Testando…";
  const resposta = await enviar({ tipo: "TESTAR_CONEXAO" });
  el.testar.disabled = false;
  el.testar.textContent = "Testar conexão";

  if (resposta.ok) {
    const segundos = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(
      (resposta.latenciaMs || 0) / 1000,
    );
    el.resultadoConexao.replaceChildren();
    el.resultadoConexao.className = "resultado resultado-conexao ok";
    [
      ["Situação da conexão", "Conectado"],
      ["Tempo de resposta", segundos + " s"],
      ["Regras carregadas", String(resposta.totalRegras ?? "—")],
    ].forEach(function (par) {
      const linha = document.createElement("div");
      const rotulo = document.createElement("span");
      rotulo.textContent = par[0];
      const valor = document.createElement("strong");
      valor.textContent = par[1];
      linha.appendChild(rotulo);
      linha.appendChild(valor);
      el.resultadoConexao.appendChild(linha);
    });
    if (codigoAtual && codigoAtual !== codigoAnterior && haviaIdentificacao) {
      await limparIdentificacaoSalva();
      el.resultadoConexao.appendChild(
        criarLinhaResultado(
          "Identificação",
          "Preencha departamento e colaborador novamente.",
        ),
      );
    }
    if (codigoAtual) codigoDaConexao = codigoAtual;
  } else {
    avisar(
      el.resultadoConexao,
      "Falha: " + (resposta.mensagem || resposta.erro || "servidor indisponível"),
      "erro",
    );
  }
  atualizarResumo(await enviar({ tipo: "OBTER_ESTADO" }));
}

function criarLinhaResultado(rotuloTexto, valorTexto) {
  const linha = document.createElement("div");
  const rotulo = document.createElement("span");
  rotulo.textContent = rotuloTexto;
  const valor = document.createElement("strong");
  valor.textContent = valorTexto;
  linha.appendChild(rotulo);
  linha.appendChild(valor);
  return linha;
}

document.addEventListener("DOMContentLoaded", function () {
  el.token = document.getElementById("token");
  el.departamento = document.getElementById("departamento");
  el.colaborador = document.getElementById("colaborador");
  el.sincronizacao = document.getElementById("sincronizacao");
  el.estadoSincronizacao = document.getElementById("estado-sincronizacao");
  el.politica = document.getElementById("politica-monitoramento");
  el.statusConexao = document.getElementById("status-conexao");
  el.sitesStatus = document.getElementById("sites-status");
  el.permissaoSites = document.getElementById("permissao-sites");
  el.resultadoConexao = document.getElementById("resultado-conexao");
  el.resultadoSalvar = document.getElementById("resultado-salvar");
  el.testar = document.getElementById("testar");
  el.salvar = document.getElementById("salvar");
  el.versao = document.getElementById("versao-extensao");
  el.tema = document.getElementById("tema-escuro");

  // O espelho local pode estar à frente do armazenamento por alguns
  // milissegundos logo após a troca de tema. O maior horário vence, para o
  // interruptor nunca abrir no estado oposto ao do popup.
  let temaLocal = null;
  let temaLocalEm = 0;
  try {
    const salvo = localStorage.getItem(CHAVE_TEMA);
    if (salvo === "escuro" || salvo === "claro") temaLocal = salvo;
    temaLocalEm = Number(localStorage.getItem(CHAVE_TEMA_EM)) || 0;
  } catch (erro) {
    /* sem espelho local */
  }
  if (temaLocal) el.tema.checked = temaLocal === "escuro";

  chrome.storage.local.get([CHAVE_TEMA, CHAVE_TEMA_EM], function (dados) {
    const salvoEm = Number(dados[CHAVE_TEMA_EM]) || 0;
    if (!temaLocal || salvoEm > temaLocalEm) {
      el.tema.checked = dados[CHAVE_TEMA] === "escuro";
    }
  });

  el.tema.addEventListener("change", function () {
    const tema = el.tema.checked ? "escuro" : "claro";
    const agora = Date.now();
    temaLocalEm = agora;
    document.documentElement.dataset.tema = tema;
    // O espelho local é síncrono e deixa o popup já no tema certo mesmo se ele
    // for aberto imediatamente depois do clique; o armazenamento compartilha
    // o valor com as demais páginas da extensão.
    try {
      localStorage.setItem(CHAVE_TEMA, tema);
      localStorage.setItem(CHAVE_TEMA_EM, String(agora));
    } catch (erro) {
      /* o tema continua valendo nesta sessão */
    }
    chrome.storage.local.set({ [CHAVE_TEMA]: tema, [CHAVE_TEMA_EM]: agora });
  });

  el.testar.addEventListener("click", testar);
  el.salvar.addEventListener("click", function () {
    void salvar(false);
  });
  [el.token, el.colaborador, el.departamento].forEach(function (campo) {
    campo.addEventListener("input", function () {
      limparErroCampo(campo);
      atualizarPendente();
    });
    campo.addEventListener("change", function () {
      limparErroCampo(campo);
      atualizarPendente();
    });
  });

  // A lista de departamentos acompanha o código digitado, sem salvar antes.
  el.token.addEventListener("input", agendarAreas);

  // O service worker atualiza o cache periodicamente; a tela acompanha a
  // mudança para refletir na hora uma IA adicionada ou desativada no painel.
  chrome.storage.onChanged.addListener(function (mudancas, area) {
    if (area !== "local") return;
    if (mudancas[CHAVE_TEMA] || mudancas[CHAVE_TEMA_EM]) {
      const novoEm = Number(
        mudancas[CHAVE_TEMA_EM] && mudancas[CHAVE_TEMA_EM].newValue,
      ) || 0;
      // Só aceita o valor compartilhado se ele não for mais antigo que o
      // espelho local; assim uma notificação fora de ordem não faz o
      // interruptor piscar no estado oposto ao do popup.
      if (!novoEm || novoEm >= temaLocalEm) {
        if (novoEm) temaLocalEm = novoEm;
        if (mudancas[CHAVE_TEMA]) {
          el.tema.checked = mudancas[CHAVE_TEMA].newValue === "escuro";
        }
      }
      return;
    }
    if (mudancas.cacheConfig) {
      void carregar();
      return;
    }
    if (mudancas.estadoSincronizacao || mudancas.statusConexao) {
      void (async function () {
        atualizarResumo(await enviar({ tipo: "OBTER_ESTADO" }));
      })();
    }
  });

  // Enquanto um salvamento está em andamento, a tela confere o estado
  // persistido. Se o service worker for interrompido, o indicador sai de
  // "Sincronizando…" sozinho em vez de ficar preso.
  window.setInterval(function () {
    if (!el.estadoSincronizacao || el.estadoSincronizacao.textContent !== "Sincronizando…") {
      return;
    }
    void (async function () {
      atualizarResumo(await enviar({ tipo: "OBTER_ESTADO" }));
    })();
  }, 2000);

  void carregar();
});
