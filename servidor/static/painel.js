/**
 * Sentinela — painel administrativo (JavaScript puro).
 *
 * Toda saída dinâmica é inserida com textContent/createElement, nunca com
 * innerHTML, para impedir XSS vindo de dados do banco.
 */
"use strict";

const $ = function (id) {
  return document.getElementById(id);
};

// O modo demonstração carrega este mesmo arquivo com base "/demo": todas as
// chamadas passam a bater na API fictícia, nunca na administrativa real.
const PAINEL_DEMO = Boolean(window.SENTINELA_PAINEL && window.SENTINELA_PAINEL.demo);
const BASE_API = (window.SENTINELA_PAINEL && window.SENTINELA_PAINEL.base) || "";

function urlApi(caminho) {
  return BASE_API + caminho;
}

const ICONE_LIXEIRA =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="m6 7 1 13h10l1-13"/><path d="M10 11v5M14 11v5"/></svg>';

function aplicarLixeira(botao, rotulo) {
  botao.innerHTML = ICONE_LIXEIRA;
  botao.setAttribute("aria-label", rotulo);
  botao.title = rotulo;
}

const estado = {
  areas: [],
  regras: [],
  filtros: { de: "", ate: "", departamento: "todos", nivel: "todos" },
  pagina: 1,
  totalPaginas: 1,
  paginaAtividades: 1,
  totalPaginasAtividades: 1,
  alertaAtual: null,
  secao: "visao",
  monitoramento: null,
  sites: [],
  dispositivos: [],
  euSuperadmin: false,
  periodoGrafico: 14,
  secoesCarregadas: {},
  resumoCarregado: false,
  resumoAssinatura: "",
  ultimaAtualizacao: null,
  ultimaFalhaAtualizacao: null,
  gargalos: 0,
};

const CHAVE_FILTROS_ALERTAS = "sentinela-filtros-alertas";

const CHAVE_TEMA = "sentinela-tema";

const ROTULO_NIVEL = {
  baixo: "Baixo",
  medio: "Médio",
  alto: "Alto",
  sem_deteccao: "Sem detecções",
};
const ROTULO_ORIGEM = {
  texto: "Texto digitado",
  colagem: "Colagem de texto longo",
  imagem: "Imagem ou captura de tela",
  pdf: "Arquivo PDF",
  anexo: "Imagem e PDF",
};
const ROTULO_ATIVIDADE = {
  regra: "Regra",
  mensagem: "Mensagem",
  alerta: "Alerta",
  departamento: "Departamento",
  administrador: "Administrador",
  monitoramento: "Monitoramento",
  configuracao: "Configuração",
  ia: "IA monitorada",
  codigo: "Código de conexão",
  dispositivo: "Dispositivo",
};

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------

function marcarAtualizacaoOk() {
  estado.ultimaAtualizacao = new Date();
}

function marcarAtualizacaoFalha() {
  estado.ultimaFalhaAtualizacao = new Date();
}

async function api(caminho, opcoes) {
  const configuracao = opcoes || {};
  const metodo = configuracao.method || "GET";
  let resposta;
  try {
    resposta = await fetch(urlApi(caminho), {
      credentials: "same-origin",
      method: metodo,
      headers: Object.assign({ "Content-Type": "application/json" }, configuracao.headers || {}),
      body: configuracao.body,
    });
  } catch (erro) {
    marcarAtualizacaoFalha();
    throw erro;
  }

  if (resposta.status === 401 && !PAINEL_DEMO) {
    window.location.href = "/login";
    throw new Error("Sessão expirada.");
  }

  let corpo = null;
  try {
    corpo = await resposta.json();
  } catch (erro) {
    corpo = null;
  }

  if (!resposta.ok) {
    marcarAtualizacaoFalha();
    throw new Error((corpo && corpo.erro) || "Erro " + resposta.status + " ao chamar " + caminho);
  }
  // Criar, editar ou excluir invalida o que está em memória: na próxima visita
  // à aba os dados são buscados de novo.
  if (metodo !== "GET") estado.secoesCarregadas = {};
  if (metodo === "GET") marcarAtualizacaoOk();
  return corpo;
}

function criar(tag, classe, texto) {
  const elemento = document.createElement(tag);
  if (classe) elemento.className = classe;
  if (texto !== undefined && texto !== null) elemento.textContent = String(texto);
  return elemento;
}

function limpar(elemento) {
  elemento.replaceChildren();
}

// ---------------------------------------------------------------------------
// Carregamento
// ---------------------------------------------------------------------------

// A tela de carregamento cobre o painel até a primeira carga terminar. Se a
// rede estiver lenta, ela mesma avisa: assim o atraso é lido como conexão da
// máquina, não como painel travado.
const CARREGAMENTO_LENTO = 6000;
const CARREGAMENTO_SEM_RESPOSTA = 20000;
let temporizadoresCarregamento = [];

function encerrarTemporizadoresCarregamento() {
  temporizadoresCarregamento.forEach(function (timer) {
    window.clearTimeout(timer);
  });
  temporizadoresCarregamento = [];
}

function prepararCarregamento() {
  const tela = $("carregando-inicial");
  if (!tela) return;
  const detalhe = $("carregando-detalhe");
  const repetir = $("carregando-repetir");
  tela.hidden = false;
  tela.classList.remove("saindo");

  temporizadoresCarregamento.push(
    window.setTimeout(function () {
      if (!detalhe || tela.hidden) return;
      detalhe.textContent = "Conexão lenta. Continuamos tentando.";
      detalhe.hidden = false;
    }, CARREGAMENTO_LENTO),
  );

  temporizadoresCarregamento.push(
    window.setTimeout(function () {
      if (!detalhe || tela.hidden) return;
      detalhe.textContent = "O servidor não respondeu. Verifique a conexão e tente de novo.";
      detalhe.hidden = false;
      if (repetir) repetir.hidden = false;
    }, CARREGAMENTO_SEM_RESPOSTA),
  );

  if (repetir && !repetir.dataset.ligado) {
    repetir.dataset.ligado = "1";
    repetir.addEventListener("click", function () {
      window.location.reload();
    });
  }
}

function liberarCarregamento() {
  const tela = $("carregando-inicial");
  if (!tela) return;
  encerrarTemporizadoresCarregamento();
  // A tela sai assim que a carga termina, sem espera de transição.
  tela.hidden = true;
  tela.classList.remove("saindo");
}

/**
 * Botão ocupado: troca o rótulo por "Atualizando…" e bloqueia cliques
 * repetidos enquanto a requisição está em andamento.
 */
function marcarBotaoCarregando(botao, ativo) {
  if (!botao) return;
  if (ativo) {
    if (!botao.dataset.rotuloOriginal) {
      botao.dataset.rotuloOriginal = botao.textContent;
    }
    botao.textContent = "Atualizando…";
    botao.disabled = true;
    botao.setAttribute("aria-busy", "true");
    return;
  }
  if (botao.dataset.rotuloOriginal) {
    botao.textContent = botao.dataset.rotuloOriginal;
    delete botao.dataset.rotuloOriginal;
  }
  botao.disabled = false;
  botao.removeAttribute("aria-busy");
}

// Reaproveitamento entre abas: o conteúdo já renderizado continua válido por
// 30 s. Voltar para uma aba nesse intervalo não dispara consulta nem redesenho;
// qualquer alteração (POST, PUT, DELETE) invalida a marcação.
const VALIDADE_SECAO = 30000;

function secaoCarregadaRecentemente(secao) {
  const marca = estado.secoesCarregadas[secao];
  return Boolean(marca) && Date.now() - marca < VALIDADE_SECAO;
}

function marcarSecaoCarregada(secao) {
  estado.secoesCarregadas[secao] = Date.now();
}

// Valor que ainda está sendo consultado: barra neutra em vez de “—”, que
// poderia ser lida como ausência de dado.
function definirValorCarregado(elemento, texto) {
  if (!elemento) return;
  elemento.classList.remove("valor-pendente");
  elemento.textContent = texto;
}

function removerErroCarregamento(secao) {
  const bloco = document.querySelector('[data-painel="' + secao + '"]');
  if (!bloco) return;
  bloco.querySelectorAll(".aviso-erro").forEach(function (aviso) {
    aviso.remove();
  });
}

function mostrarErroCarregamento(secao) {
  const bloco = document.querySelector('[data-painel="' + secao + '"]');
  if (!bloco) return;
  // Sem resposta, o esqueleto e as legendas de espera saem de cena: eles não
  // podem ficar presos na tela nem se confundir com ausência de registros.
  bloco.querySelectorAll(".carregando-esqueleto, .esqueleto-cartao").forEach(function (item) {
    item.remove();
  });
  bloco.querySelectorAll(".grafico-vazio").forEach(function (vazio) {
    if (vazio.textContent.indexOf("Carregando") >= 0) {
      vazio.textContent = "Não foi possível carregar estes dados.";
    }
  });
  ["resumo-listagem", "contador-regras", "atividades-resumo", "resumo-dispositivos"].forEach(
    function (id) {
      const alvo = $(id);
      if (alvo && alvo.textContent.indexOf("Carregando") >= 0) alvo.textContent = "";
    },
  );
  removerErroCarregamento(secao);

  const aviso = criar("div", "aviso-erro");
  aviso.setAttribute("role", "alert");
  aviso.appendChild(criar("p", null, "Não foi possível carregar o conteúdo desta aba."));
  const tentar = criar("button", "botao pequeno", "Tentar de novo");
  tentar.type = "button";
  tentar.addEventListener("click", function () {
    removerErroCarregamento(secao);
    carregarConteudoSecao(secao)
      .then(function () {
        marcarSecaoCarregada(secao);
      })
      .catch(tratarErro);
  });
  aviso.appendChild(tentar);

  const cabecalho = bloco.querySelector(".secao-cabecalho");
  if (cabecalho) cabecalho.after(aviso);
  else bloco.prepend(aviso);
}

function esqueletoLinhas(corpo, quantidade, colunas) {
  limpar(corpo);
  corpo.setAttribute("aria-busy", "true");
  for (let indice = 0; indice < quantidade; indice += 1) {
    const linha = criar("tr", "carregando-esqueleto");
    const celula = document.createElement("td");
    celula.colSpan = colunas;
    celula.appendChild(criar("span"));
    linha.appendChild(celula);
    corpo.appendChild(linha);
  }
}

function esqueletoItens(container, quantidade, tag) {
  limpar(container);
  container.setAttribute("aria-busy", "true");
  for (let indice = 0; indice < quantidade; indice += 1) {
    container.appendChild(criar(tag || "div", "esqueleto-cartao"));
  }
}

function estadoVazio(container, titulo, texto, tag) {
  limpar(container);
  container.setAttribute("aria-busy", "false");
  const bloco = criar(tag || "div", "estado-vazio");
  bloco.appendChild(criar("strong", null, titulo));
  if (texto) bloco.appendChild(criar("p", null, texto));
  container.appendChild(bloco);
}

function estadoVazioTabela(corpo, colunas, titulo, texto) {
  const linha = criar("tr");
  const celula = document.createElement("td");
  celula.colSpan = colunas;
  const bloco = criar("div", "estado-vazio");
  bloco.appendChild(criar("strong", null, titulo));
  if (texto) bloco.appendChild(criar("p", null, texto));
  celula.appendChild(bloco);
  linha.appendChild(celula);
  limpar(corpo);
  corpo.setAttribute("aria-busy", "false");
  corpo.appendChild(linha);
}

/**
 * O servidor manda o horário em UTC, com "Z" no fim. O navegador converte para
 * o relógio da própria máquina, então quem abre o painel no horário de Brasília
 * vê 14:00 quando o alerta foi registrado às 14:00 (e não 17:00).
 */
function quando(iso) {
  if (!iso) return "—";
  const texto = String(iso).replace(" ", "T");
  const comFuso = /(Z|[+-]\d{2}:?\d{2})$/i.test(texto) ? texto : texto + "Z";
  const momento = new Date(comFuso);
  if (Number.isNaN(momento.getTime())) {
    const partes = texto.split("T");
    const data = (partes[0] || "").split("-");
    if (data.length !== 3) return iso;
    return (
      data[2] + "/" + data[1] + "/" + data[0] + (partes[1] ? " " + partes[1].slice(0, 5) : "")
    );
  }
  return momento.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function diaCurto(iso) {
  const partes = String(iso).split("-");
  return partes.length === 3 ? partes[2] + "/" + partes[1] : iso;
}

// Datas do painel são locais (AAAA-MM-DD). O calendário não deve oferecer
// dias futuros: não há alerta registrado depois de hoje.
function hojeLocalISO() {
  const agora = new Date();
  const mes = String(agora.getMonth() + 1).padStart(2, "0");
  const dia = String(agora.getDate()).padStart(2, "0");
  return agora.getFullYear() + "-" + mes + "-" + dia;
}

function limitarDatasAoHoje() {
  const hoje = hojeLocalISO();
  ["filtro-de", "filtro-ate", "periodo-de", "periodo-ate"].forEach(function (id) {
    const campo = $(id);
    if (campo) campo.max = hoje;
  });
}

function numero(valor) {
  return new Intl.NumberFormat("pt-BR").format(Number(valor) || 0);
}

function plural(total, singular, plural) {
  return numero(total) + " " + (Number(total) === 1 ? singular : plural);
}

function percentual(valor) {
  return (
    new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 1 }).format(Number(valor) || 0) + "%"
  );
}

function respeitaMovimentoReduzido() {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function animarMetrica(elemento, destino, formatador) {
  if (!elemento) return;
  const alvo = Number(destino) || 0;
  const anterior = Number(elemento.dataset.valor || 0);
  elemento.dataset.valor = String(alvo);
  if (respeitaMovimentoReduzido()) {
    elemento.textContent = formatador(alvo);
    return;
  }
  const inicio = performance.now();
  const duracao = 480;
  function passo(agora) {
    const progresso = Math.min((agora - inicio) / duracao, 1);
    const suavizado = 1 - Math.pow(1 - progresso, 3);
    elemento.textContent = formatador(anterior + (alvo - anterior) * suavizado);
    if (progresso < 1) requestAnimationFrame(passo);
    else elemento.textContent = formatador(alvo);
  }
  requestAnimationFrame(passo);
}

function variavelCss(_elemento, nome, reserva) {
  // A cor fica ligada à variável CSS, não ao valor calculado no momento do
  // desenho. Assim o SVG acompanha a troca de tema sem precisar ser recriado.
  return "var(" + nome + (reserva ? ", " + reserva : "") + ")";
}

function normalizar(texto) {
  return String(texto)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function badge(nivel) {
  const classe = nivel === "sem_deteccao" ? "sem-deteccao" : nivel;
  const elemento = criar("span", "badge risco-" + classe, ROTULO_NIVEL[nivel] || nivel);
  return elemento;
}

const ROTULO_STATUS_DISPOSITIVO = {
  ativo: "Ativo",
  sem_sinal: "Sem sinal",
  removida: "Removida",
  desatualizada: "Desatualizada",
};

function badgeStatusDispositivo(status) {
  const chave = ROTULO_STATUS_DISPOSITIVO[status] ? status : "sem_sinal";
  return criar(
    "span",
    "badge status-" + chave.replace(/_/g, "-"),
    ROTULO_STATUS_DISPOSITIVO[chave],
  );
}

let timerToast = null;
let popoverGatilho = null;
function avisar(texto, tipo) {
  const toast = $("toast");
  toast.textContent = texto;
  toast.className = "toast " + (tipo || "");
  toast.hidden = false;
  clearTimeout(timerToast);
  timerToast = setTimeout(function () {
    toast.hidden = true;
  }, 3800);
}

function tratarErro(erro) {
  console.error(erro);
  marcarAtualizacaoFalha();
  // Falha de rede não tem mensagem útil do navegador ("Failed to fetch"):
  // o aviso diz o que aconteceu e o que fazer.
  if (erro instanceof TypeError) {
    avisar("Não foi possível conectar. Verifique a conexão e tente de novo.", "erro");
    return;
  }
  avisar(erro instanceof Error ? erro.message : "Erro inesperado.", "erro");
}

function fecharPopoverInfo() {
  const popover = $("popover-info");
  if (!popover) return;
  const devolverFoco = !popover.hidden && popover.contains(document.activeElement);
  popover.hidden = true;
  document.querySelectorAll(".info-aba[aria-expanded='true']").forEach(function (botao) {
    botao.setAttribute("aria-expanded", "false");
  });
  if (devolverFoco && popoverGatilho) popoverGatilho.focus({ preventScroll: true });
  popoverGatilho = null;
}

function abrirPopoverInfo(botao, titulo, texto) {
  const popover = $("popover-info");
  if (!popover) return;
  if (!popover.hidden && botao.getAttribute("aria-expanded") === "true") {
    fecharPopoverInfo();
    return;
  }
  document.querySelectorAll(".info-aba").forEach(function (outro) {
    outro.setAttribute("aria-expanded", "false");
  });
  popover.replaceChildren();
  const cabecalho = criar("div", "popover-info-topo");
  cabecalho.appendChild(criar("strong", "", titulo));
  const fechar = criar("button", "popover-info-fechar", "×");
  fechar.type = "button";
  fechar.setAttribute("aria-label", "Fechar informação");
  fechar.addEventListener("click", fecharPopoverInfo);
  cabecalho.appendChild(fechar);
  popover.appendChild(cabecalho);
  popover.appendChild(criar("p", "", texto));
  popover.hidden = false;
  popoverGatilho = botao;
  botao.setAttribute("aria-expanded", "true");

  posicionarPopoverInfo();
  fechar.focus({ preventScroll: true });
}

/**
 * Mantém o pop-up preso ao botão que o abriu.
 *
 * A posição é recalculada a cada rolagem (inclusive em contêineres internos)
 * e a cada redimensionamento. Se o botão sair da área visível, o pop-up fecha:
 * uma caixa flutuando longe do botão seria lida como informação solta.
 */
function posicionarPopoverInfo() {
  const popover = $("popover-info");
  if (!popover || popover.hidden || !popoverGatilho) return;

  const area = popoverGatilho.getBoundingClientRect();
  const visivel =
    area.width > 0 &&
    area.height > 0 &&
    area.bottom > 0 &&
    area.top < window.innerHeight &&
    area.right > 0 &&
    area.left < window.innerWidth;
  if (!visivel) {
    fecharPopoverInfo();
    return;
  }

  const largura = Math.min(380, window.innerWidth - 24);
  popover.style.width = largura + "px";
  const esquerda = Math.max(12, Math.min(area.left, window.innerWidth - largura - 12));
  const altura = popover.offsetHeight || 180;
  const abaixo = area.bottom + 8;
  const topo = Math.min(
    Math.max(
      12,
      abaixo + altura < window.innerHeight - 12
        ? abaixo
        : area.top - altura - 8,
    ),
    Math.max(12, window.innerHeight - altura - 12),
  );
  popover.style.left = esquerda + "px";
  popover.style.top = topo + "px";
}

let popoverAnimacao = 0;
function agendarPosicaoPopover() {
  if (popoverAnimacao) return;
  popoverAnimacao = window.requestAnimationFrame(function () {
    popoverAnimacao = 0;
    posicionarPopoverInfo();
  });
}

// Confirmação reutilizável (dialog nativo)
let acaoConfirmada = null;
function confirmar(titulo, texto, rotulo, aoConfirmar) {
  $("confirmar-titulo").textContent = titulo;
  $("confirmar-texto").textContent = texto;
  const botao = $("confirmar-ok");
  const rotuloBotao = rotulo || "Excluir";
  // A confirmação é sempre textual: só com o ícone de lixeira o botão ficava
  // sem rótulo e parecia vazio.
  botao.textContent = rotuloBotao;
  botao.removeAttribute("aria-label");
  botao.removeAttribute("title");
  acaoConfirmada = aoConfirmar;
  $("dialogo-confirmar").showModal();
}

// ---------------------------------------------------------------------------
// Navegação
// ---------------------------------------------------------------------------

function atualizarRotuloTema() {
  const atual = document.documentElement.dataset.tema === "escuro" ? "escuro" : "claro";
  document.querySelectorAll("[data-tema-opcao]").forEach(function (opcao) {
    opcao.setAttribute("aria-pressed", String(opcao.dataset.temaOpcao === atual));
  });
}

function definirTema(tema) {
  if (tema !== "claro" && tema !== "escuro") return;
  const atual = document.documentElement.dataset.tema === "escuro" ? "escuro" : "claro";
  if (tema === atual) {
    atualizarRotuloTema();
    return;
  }
  alternarTema();
}

function alternarTema() {
  const escuro = document.documentElement.dataset.tema === "escuro";
  const tema = escuro ? "claro" : "escuro";
  document.documentElement.dataset.tema = tema;
  try {
    localStorage.setItem(CHAVE_TEMA, tema);
  } catch (erro) {
    /* o tema continua valendo nesta sessão */
  }
  atualizarRotuloTema();
  // Os SVGs recebem cores resolvidas no momento do desenho. Ao trocar o tema,
  // redesenha a Visão geral para atualizar o complemento da rosca.
  if (estado.secao === "visao") {
    estado.resumoCarregado = false;
    carregarResumo().catch(tratarErro);
  }
}

function irPara(secao) {
  estado.secao = secao;
  document.querySelectorAll("[data-painel]").forEach(function (bloco) {
    bloco.classList.toggle("ativa", bloco.dataset.painel === secao);
  });
  document.querySelectorAll(".menu-nav [data-ir]").forEach(function (botao) {
    botao.classList.toggle("ativo", botao.dataset.ir === secao);
  });
  window.scrollTo({ top: 0, behavior: "smooth" });

  removerErroCarregamento(secao);
  return carregarSecao(secao).catch(function (erro) {
    mostrarErroCarregamento(secao);
    throw erro;
  });
}

/**
 * Aba já carregada e ainda válida aparece na hora, sem consulta e sem redesenho.
 * Fora disso, apenas a área de conteúdo de cada seção sinaliza a espera.
 */
function carregarSecao(secao) {
  if (secao === "visao") return carregarResumo();
  if (secaoCarregadaRecentemente(secao)) return Promise.resolve();
  return carregarConteudoSecao(secao).then(function (resultado) {
    marcarSecaoCarregada(secao);
    return resultado;
  });
}

function carregarConteudoSecao(secao) {
  if (secao === "regras" || secao === "areas") {
    return Promise.all([carregarAreas(), carregarRegras()]);
  }
  if (secao === "mensagens") {
    return carregarMensagens();
  }
  if (secao === "alertas") {
    return carregarAlertasDaSecao();
  }
  if (secao === "administradores") {
    return Promise.all([carregarAdmins(), carregarAtividades(1)]);
  }
  if (secao === "monitoramento") {
    return Promise.all([
      carregarMonitoramento(),
      carregarDispositivos(),
      carregarInstalacao(),
    ]);
  }
  return Promise.resolve();
}

/**
 * A tabela não espera os departamentos: os dois pedidos saem juntos. Só existe
 * uma segunda consulta se havia um departamento salvo ainda não aplicado.
 */
function carregarAlertasDaSecao() {
  restaurarFiltros();
  const tabela = carregarAlertas(1);
  const filtros = carregarAreas()
    .then(popularFiltroDepartamento)
    .then(function () {
      if ($("filtro-departamento").value !== estado.filtros.departamento) {
        return carregarAlertas(1);
      }
      return null;
    })
    .catch(function () {
      /* sem a lista de departamentos a tabela continua utilizável */
    });
  return Promise.all([tabela, filtros]);
}

// ---------------------------------------------------------------------------
// Visão geral
// ---------------------------------------------------------------------------

function detalheDaTaxaEnvio(dados) {
  // Deixa explícito o conjunto considerado: os alertas do período selecionado,
  // com decisão registrada. É diferente do denominador dos cancelamentos, que
  // olha apenas os níveis médio e alto e cobre todo o histórico.
  return (
    numero(dados.periodo_enviou) +
    " envios de " +
    plural(dados.periodo_total, "alerta", "alertas") +
    " no período"
  );
}

// A tolerância reclassifica os departamentos na hora, sem ida ao servidor:
// o mesmo critério do painel (ao menos 3 alertas e taxa de alto risco acima
// do limite) é reaplicado aos dados já carregados.
function aplicarToleranciaAoVivo(valor) {
  const base = estado.resumoDados;
  if (!base) return;
  const limiar = Math.min(Math.max(Number(valor) || 0, 0), 100);
  const gargalos = (base.por_departamento || []).filter(function (item) {
    return Number(item.total) >= 3 && Number(item.taxa_alto) >= limiar;
  });
  const dados = Object.assign({}, base, { gargalos: gargalos, limiar: limiar });
  desenharLetramento(dados);
  estado.gargalos = gargalos.length;
}

async function carregarResumo() {
  const limiar = Number($("limiar").value) || 30;
  const metricas = $("metricas-resumo");
  if (metricas && !estado.resumoCarregado) metricas.setAttribute("aria-busy", "true");

  try {
    const dados = await api(
      "/api/admin/resumo?limiar=" +
        encodeURIComponent(limiar) +
        "&dias=" +
        encodeURIComponent(estado.periodoGrafico),
    );

    // A atualização automática acontece a cada 15 s. Redesenhar os mesmos
    // números e gráficos reiniciava animações e dava a impressão de que a
    // Visão geral estava piscando. Só há novo desenho quando o conteúdo muda.
    const assinatura = JSON.stringify(dados);
    if (estado.resumoCarregado && assinatura === estado.resumoAssinatura) return;

    // Os três cartões usam a mesma janela do gráfico (últimos N dias). O total
    // histórico aparece como complemento explícito, para não misturar períodos
    // sem avisar.
    const periodo = Number(dados.periodo_dias || dados.periodo || estado.periodoGrafico);
    const totalPeriodo = Number(dados.periodo_total) || 0;
    const altoPeriodo = Number(dados.periodo_alto) || 0;
    animarMetrica($("kpi-total"), totalPeriodo, function (valor) {
      return numero(Math.round(valor));
    });
    if ($("kpi-total-detalhe")) {
      $("kpi-total-detalhe").textContent =
        "últimos " +
        periodo +
        " dias · " +
        numero(dados.total) +
        " total";
    }
    animarMetrica($("kpi-alto"), altoPeriodo, function (valor) {
      return numero(Math.round(valor));
    });
    $("kpi-alto-detalhe").textContent =
      percentual(dados.periodo_taxa_alto) +
      " no período · " +
      numero(dados.total_alto) +
      " total";
    // Sem alertas no período não existe taxa: o indicador fica sem valor em
    // vez de exibir 0%, que seria lido como "ninguém enviou".
    if (totalPeriodo > 0) {
      animarMetrica($("kpi-envio"), dados.periodo_taxa_envio, percentual);
      $("kpi-envio-detalhe").textContent = detalheDaTaxaEnvio(dados);
    } else {
      $("kpi-envio").textContent = "—";
      $("kpi-envio-detalhe").textContent = "sem alertas no período";
    }
    // Os departamentos acima da tolerância continuam sendo calculados (o
    // texto de ajuda da tabela usa a contagem), mas não ocupam mais um cartão
    // superior: a informação já está na tabela por departamento.
    estado.gargalos = (dados.gargalos || []).length;

    $("grafico-periodo").textContent = "Alertas por dia · últimos " + periodo + " dias";
    desenharGrafico(dados.evolucao, periodo);

    desenharCancelamentos(dados.cancelamentos || {});
    desenharMapaCalor(dados.por_departamento || []);
    estado.resumoDados = dados;
    desenharEnvioSemana(dados.por_semana || []);
    desenharOrigem(dados.por_origem || {});
    desenharLetramento(dados);
    desenharUltimos(dados.ultimos);
    estado.resumoAssinatura = assinatura;
  } finally {
    if (metricas) metricas.setAttribute("aria-busy", "false");
    estado.resumoCarregado = true;
  }
}

function desenharGrafico(evolucao, periodo) {
  const container = $("grafico-evolucao");
  limpar(container);

  const dias = Array.isArray(evolucao) ? evolucao : [];
  const totalPeriodo = dias.reduce(function (soma, dia) {
    return soma + (Number(dia.total) || 0);
  }, 0);

  if (!dias.length || !totalPeriodo) {
    container.appendChild(
      criar(
        "p",
        "grafico-vazio",
        "Ainda não existem dados suficientes para apresentar esta evolução. Os registros aparecerão aqui após as primeiras detecções.",
      ),
    );
    return;
  }

  const largura = 780;
  const altura = 254;
  const margem = { topo: 26, direita: 10, baixo: 40, esquerda: 42 };
  const areaLargura = largura - margem.esquerda - margem.direita;
  const areaAltura = altura - margem.topo - margem.baixo;
  const maximoBruto = Math.max.apply(
    null,
    [1].concat(dias.map(function (dia) { return Number(dia.total) || 0; })),
  );
  const passoY = Math.max(1, Math.ceil(maximoBruto / 4));
  const topoValor = passoY * 4;
  const passo = areaLargura / Math.max(dias.length, 1);
  const larguraBarra = Math.max(3, Math.min(30, passo * 0.58));
  const ns = "http://www.w3.org/2000/svg";
  const linhaCor = variavelCss(container, "--linha", "#e0ded8");
  const textoCor = variavelCss(container, "--cinza-claro", "#8a8a84");
  const baixoCor = variavelCss(container, "--baixo", "#0aa77f");
  const medioCor = variavelCss(container, "--medio", "#e5a13d");
  const altoCor = variavelCss(container, "--alto", "#d94b58");
  const baseY = margem.topo + areaAltura;

  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 " + largura + " " + altura);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Alertas por dia nos últimos " + (periodo || dias.length) + " dias");
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  const tituloEixo = document.createElementNS(ns, "text");
  tituloEixo.setAttribute("x", 0);
  tituloEixo.setAttribute("y", 10);
  tituloEixo.setAttribute("font-size", "9");
  tituloEixo.style.fill = textoCor;
  tituloEixo.setAttribute("font-family", "Consolas, monospace");
  tituloEixo.textContent = "alertas";
  svg.appendChild(tituloEixo);

  for (let indice = 0; indice <= 4; indice += 1) {
    const y = margem.topo + areaAltura * (1 - indice / 4);
    const linha = document.createElementNS(ns, "line");
    linha.setAttribute("x1", margem.esquerda);
    linha.setAttribute("x2", largura - margem.direita);
    linha.setAttribute("y1", y);
    linha.setAttribute("y2", y);
    linha.style.stroke = linhaCor;
    linha.style.opacity = indice === 0 ? "0.9" : "0.45";
    svg.appendChild(linha);

    const rotulo = document.createElementNS(ns, "text");
    rotulo.setAttribute("x", margem.esquerda - 10);
    rotulo.setAttribute("y", y + 3);
    rotulo.setAttribute("text-anchor", "end");
    rotulo.setAttribute("font-size", "9");
    rotulo.style.fill = textoCor;
    rotulo.setAttribute("font-family", "Consolas, monospace");
    rotulo.textContent = String(passoY * indice);
    svg.appendChild(rotulo);
  }

  const tooltip = criar("div", "grafico-tooltip");
  tooltip.hidden = true;
  container.appendChild(tooltip);

  function posicionarTooltip(evento) {
    const caixa = container.getBoundingClientRect();
    const x = Math.max(70, Math.min(caixa.width - 70, evento.clientX - caixa.left));
    const y = Math.max(58, evento.clientY - caixa.top);
    tooltip.style.left = x + "px";
    tooltip.style.top = y + "px";
  }

  // Nenhum valor fica escrito sobre as barras: o total e a divisão por risco
  // aparecem só no hover (ou no foco pelo teclado).

  // Faixa clara atrás do dia sob o cursor: ajuda a separar barras vizinhas.
  const bandas = document.createElementNS(ns, "g");
  svg.appendChild(bandas);

  const intervaloRotulos = Math.max(1, Math.ceil(dias.length / 7));
  dias.forEach(function (dia, indice) {
    const centro = margem.esquerda + passo * indice + passo / 2;
    const grupo = document.createElementNS(ns, "g");
    const segmentos = [
      { valor: Number(dia.baixo) || 0, cor: baixoCor },
      { valor: Number(dia.medio) || 0, cor: medioCor },
      { valor: Number(dia.alto) || 0, cor: altoCor },
    ];
    let acumulado = 0;

    const banda = document.createElementNS(ns, "rect");
    banda.setAttribute("x", centro - passo / 2);
    banda.setAttribute("y", margem.topo);
    banda.setAttribute("width", Math.max(passo, 4));
    banda.setAttribute("height", areaAltura);
    banda.setAttribute("rx", "2");
    banda.style.fill = linhaCor;
    banda.style.opacity = "0";
    banda.style.pointerEvents = "none";
    bandas.appendChild(banda);

    segmentos.forEach(function (segmento) {
      if (!segmento.valor) return;
      const alturaSegmento = (segmento.valor / topoValor) * areaAltura;
      const barra = document.createElementNS(ns, "rect");
      barra.setAttribute("x", centro - larguraBarra / 2);
      barra.setAttribute("y", baseY - ((acumulado + segmento.valor) / topoValor) * areaAltura);
      barra.setAttribute("width", larguraBarra);
      barra.setAttribute("height", Math.max(alturaSegmento, 1.5));
      barra.style.fill = segmento.cor;
      barra.setAttribute("rx", "1");
      barra.setAttribute("shape-rendering", "crispEdges");
      grupo.appendChild(barra);
      acumulado += segmento.valor;
    });

    const areaClique = document.createElementNS(ns, "rect");
    areaClique.setAttribute("x", centro - passo / 2);
    areaClique.setAttribute("y", margem.topo);
    areaClique.setAttribute("width", Math.max(passo, 4));
    areaClique.setAttribute("height", areaAltura);
    areaClique.setAttribute("fill", "transparent");
    areaClique.style.cursor = "default";
    areaClique.style.outline = "none";
    areaClique.setAttribute("tabindex", "0");
    areaClique.setAttribute(
      "aria-label",
      diaCurto(dia.data) +
        ": " +
        plural(dia.total, "alerta", "alertas") +
        ". Alto " +
        (dia.alto || 0) +
        ", médio " +
        (dia.medio || 0) +
        ", baixo " +
        (dia.baixo || 0) +
        ".",
    );

    function detalhar(alvo) {
      limpar(alvo);
      const data = criar("strong");
      data.textContent = diaCurto(dia.data);
      alvo.appendChild(data);
      const resumo = criar("span", "grafico-tooltip-total");
      resumo.textContent = plural(dia.total, "alerta", "alertas");
      alvo.appendChild(resumo);
      [
        { rotulo: "Alto", valor: Number(dia.alto) || 0, cor: altoCor },
        { rotulo: "Médio", valor: Number(dia.medio) || 0, cor: medioCor },
        { rotulo: "Baixo", valor: Number(dia.baixo) || 0, cor: baixoCor },
      ].forEach(function (item) {
        const linha = criar("span", "grafico-tooltip-linha");
        const marca = criar("i");
        marca.style.background = item.cor;
        linha.appendChild(marca);
        linha.appendChild(document.createTextNode(item.rotulo));
        const valor = criar("b");
        valor.textContent = String(item.valor);
        linha.appendChild(valor);
        alvo.appendChild(linha);
      });
    }

    function posicionarNaBarra() {
      const caixa = container.getBoundingClientRect();
      const escala = svg.getBoundingClientRect().width / largura || 1;
      const topoBarra = baseY - ((Number(dia.total) || 0) / topoValor) * areaAltura;
      tooltip.style.left = Math.max(70, Math.min(caixa.width - 70, centro * escala)) + "px";
      tooltip.style.top = Math.max(58, topoBarra * escala) + "px";
    }

    areaClique.addEventListener("mouseenter", function (evento) {
      detalhar(tooltip);
      banda.style.opacity = "0.55";
      tooltip.hidden = false;
      posicionarTooltip(evento);
    });
    areaClique.addEventListener("mousemove", posicionarTooltip);
    areaClique.addEventListener("mouseleave", function () {
      banda.style.opacity = "0";
      tooltip.hidden = true;
    });
    areaClique.addEventListener("focus", function () {
      detalhar(tooltip);
      banda.style.opacity = "0.55";
      posicionarNaBarra();
      tooltip.hidden = false;
    });
    areaClique.addEventListener("blur", function () {
      banda.style.opacity = "0";
      tooltip.hidden = true;
    });
    grupo.appendChild(areaClique);

    if (indice % intervaloRotulos === 0 || indice === dias.length - 1) {
      const rotulo = document.createElementNS(ns, "text");
      rotulo.setAttribute("x", centro);
      rotulo.setAttribute("y", altura - 14);
      rotulo.setAttribute("text-anchor", "middle");
      rotulo.setAttribute("font-size", "9.5");
      rotulo.style.fill = variavelCss(container, "--cinza", "#6b6b66");
      rotulo.setAttribute("font-family", "Consolas, monospace");
      rotulo.textContent = diaCurto(dia.data);
      grupo.appendChild(rotulo);
    }

    // Sem <title> nativo: ele abria um balão do navegador junto do cartão de
    // detalhes. A leitura por teclado usa o aria-label da área do dia.
    svg.appendChild(grupo);
  });

  container.appendChild(svg);

  const legenda = criar("div", "legenda-grafico");
  [
    { rotulo: "Baixo", cor: baixoCor },
    { rotulo: "Médio", cor: medioCor },
    { rotulo: "Alto", cor: altoCor },
  ].forEach(function (item) {
    const marca = criar("span");
    const quadrado = criar("i");
    quadrado.style.background = item.cor;
    marca.appendChild(quadrado);
    marca.appendChild(document.createTextNode(item.rotulo));
    legenda.appendChild(marca);
  });
  container.appendChild(legenda);
}

function desenharCancelamentos(dados) {
  const container = $("grafico-cancelamentos");
  limpar(container);

  const niveis = Array.isArray(dados.por_nivel) ? dados.por_nivel : [];
  const total = Number(dados.total) || 0;
  const cancelados = Number(dados.cancelados) || 0;

  if (!total) {
    container.appendChild(
      criar(
        "p",
        "grafico-vazio",
        "Nenhum alerta de risco médio ou alto com decisão registrada no período. Os cancelamentos aparecem aqui após as primeiras detecções.",
      ),
    );
    return;
  }

  // O destaque é a taxa consolidada — ponderada pela quantidade de alertas de
  // cada nível, e não a média simples dos percentuais. Verde quando a maioria
  // dos alertas foi cancelada (acima de 50%) e vermelho quando a maioria
  // seguiu adiante mesmo após o aviso.
  const taxa = Number(dados.taxa_cancelamento) || 0;
  const destaque = criar("div", "cancelamento-destaque");
  const valor = criar("strong", "cancelamento-numero", percentual(dados.taxa_cancelamento));
  valor.style.color = taxa >= 50
    ? variavelCss(container, "--marca", "#0aa77f")
    : variavelCss(container, "--alto", "#d94b58");
  destaque.appendChild(valor);
  destaque.setAttribute(
    "aria-label",
    "Taxa de cancelamento após alertas: " +
      percentual(dados.taxa_cancelamento) +
      ", " +
      numero(cancelados) +
      " de " +
      plural(total, "alerta", "alertas") +
      " de risco médio e alto",
  );
  container.appendChild(destaque);

  const corCancelou = variavelCss(container, "--marca", "#0aa77f");
  const corEnviou = variavelCss(container, "--alto", "#d94b58");

  niveis.forEach(function (item) {
    const linha = criar("div", "cancelamento-item");
    const topo = criar("div", "cancelamento-topo");
    topo.appendChild(criar("span", "cancelamento-rotulo", ROTULO_NIVEL[item.nivel] || item.nivel));
    topo.appendChild(
      criar(
        "strong",
        "cancelamento-valor",
        numero(item.cancelou) + " de " + numero(item.total) + " · " + percentual(item.taxa_cancelamento),
      ),
    );
    linha.appendChild(topo);

    const trilho = criar("div", "cancelamento-trilho");
    trilho.setAttribute("role", "img");
    trilho.setAttribute(
      "aria-label",
      (ROTULO_NIVEL[item.nivel] || item.nivel) +
        ": " +
        plural(item.cancelou, "cancelamento", "cancelamentos") +
        " e " +
        plural(item.enviou, "envio", "envios") +
        " em " +
        plural(item.total, "alerta", "alertas"),
    );
    if (item.cancelou) {
      const cancelou = criar("span", "cancelamento-segmento");
      cancelou.style.width = ((item.cancelou / item.total) * 100).toFixed(1) + "%";
      cancelou.style.background = corCancelou;
      trilho.appendChild(cancelou);
    }
    if (item.enviou) {
      const enviou = criar("span", "cancelamento-segmento");
      enviou.style.width = ((item.enviou / item.total) * 100).toFixed(1) + "%";
      enviou.style.background = corEnviou;
      trilho.appendChild(enviou);
    }
    linha.appendChild(trilho);
    container.appendChild(linha);
  });

  const legenda = criar("div", "legenda-grafico");
  [
    { rotulo: "Cancelou após o alerta", cor: corCancelou },
    { rotulo: "Enviou mesmo assim", cor: corEnviou },
  ].forEach(function (item) {
    const marca = criar("span");
    const quadrado = criar("i");
    quadrado.style.background = item.cor;
    marca.appendChild(quadrado);
    marca.appendChild(document.createTextNode(item.rotulo));
    legenda.appendChild(marca);
  });
  container.appendChild(legenda);
}

function desenharMapaCalor(departamentos) {
  const container = $("mapa-departamentos");
  limpar(container);

  const linhas = (departamentos || []).slice(0, 6);
  if (!linhas.length) {
    container.appendChild(
      criar(
        "p",
        "grafico-vazio",
        "Ainda não há alertas por departamento. O mapa aparece após as primeiras detecções.",
      ),
    );
    return;
  }

  const niveis = [
    { chave: "baixo", rotulo: "Baixo", cor: "--baixo" },
    { chave: "medio", rotulo: "Médio", cor: "--medio" },
    { chave: "alto", rotulo: "Alto", cor: "--alto" },
  ];
  const valores = [];
  linhas.forEach(function (item) {
    niveis.forEach(function (nivel) {
      valores.push(Number(item[nivel.chave]) || 0);
    });
  });
  const maximo = Math.max(1, Math.max.apply(null, valores));

  const tabela = criar("table", "mapa-calor-tabela");
  const cabecalho = criar("thead");
  const linhaCabecalho = criar("tr");
  linhaCabecalho.appendChild(criar("th", null, "Departamento"));
  niveis.forEach(function (nivel) {
    linhaCabecalho.appendChild(criar("th", "centro", nivel.rotulo));
  });
  linhaCabecalho.appendChild(criar("th", "centro", "Total"));
  cabecalho.appendChild(linhaCabecalho);
  tabela.appendChild(cabecalho);

  const corpo = criar("tbody");
  linhas.forEach(function (item) {
    const linha = criar("tr");
    linha.appendChild(criar("td", "mapa-calor-nome", item.departamento));
    niveis.forEach(function (nivel) {
      const valor = Number(item[nivel.chave]) || 0;
      const celula = criar("td", "celula-mapa");
      const bloco = criar("span", "celula-mapa-valor", String(valor));
      const intensidade = valor ? 24 + (valor / maximo) * 69 : 0;
      bloco.style.background = valor
        ? "color-mix(in srgb, var(" +
          nivel.cor +
          ") " +
          Math.round(intensidade) +
          "%, var(--superficie-2))"
        : "var(--superficie-2)";
      if (intensidade >= 60) bloco.style.color = "#fff";
      bloco.title =
        item.departamento + " · " + nivel.rotulo + ": " + plural(valor, "alerta", "alertas");
      celula.appendChild(bloco);
      linha.appendChild(celula);
    });
    const total = criar("td", "mapa-calor-total");
    total.appendChild(
      criar("span", "mapa-calor-total-valor", numero(item.total)),
    );
    total.title = item.departamento + ": " + plural(item.total, "alerta", "alertas");
    linha.appendChild(total);
    corpo.appendChild(linha);
  });
  tabela.appendChild(corpo);
  container.appendChild(tabela);
}

function rotuloDia(iso) {
  const partes = String(iso || "").split("-");
  return partes.length === 3 ? partes[2] + "/" + partes[1] : "";
}

function desenharEnvioSemana(semanas) {
  const container = $("grafico-envio-semana");
  limpar(container);

  const dados = Array.isArray(semanas) ? semanas : [];
  const temDados = dados.some(function (semana) {
    return Number(semana.total) > 0;
  });
  if (!dados.length || !temDados) {
    container.appendChild(
      criar(
        "p",
        "grafico-vazio",
        "Ainda não há semanas com alertas suficientes para mostrar esta evolução.",
      ),
    );
    return;
  }

  const ns = "http://www.w3.org/2000/svg";
  const largura = 460;
  const altura = 208;
  const margem = { topo: 16, direita: 48, baixo: 28, esquerda: 38 };
  const areaLargura = largura - margem.esquerda - margem.direita;
  const areaAltura = altura - margem.topo - margem.baixo;
  const baseY = margem.topo + areaAltura;
  const passo = areaLargura / Math.max(dados.length - 1, 1);
  const corLinha = variavelCss(container, "--marca", "#0aa77f");
  const corTexto = variavelCss(container, "--cinza-claro", "#8a8a84");
  const corGrade = variavelCss(container, "--linha", "#e0ded8");

  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 " + largura + " " + altura);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Taxa de envios depois do aviso, por semana");

  [0, 25, 50, 75, 100].forEach(function (valor) {
    const y = baseY - (valor / 100) * areaAltura;
    const linha = document.createElementNS(ns, "line");
    linha.setAttribute("x1", margem.esquerda);
    linha.setAttribute("x2", largura - margem.direita);
    linha.setAttribute("y1", y);
    linha.setAttribute("y2", y);
    linha.style.stroke = corGrade;
    linha.style.opacity = valor === 0 ? "0.9" : "0.4";
    svg.appendChild(linha);

    const rotulo = document.createElementNS(ns, "text");
    rotulo.setAttribute("x", margem.esquerda - 8);
    rotulo.setAttribute("y", y + 3);
    rotulo.setAttribute("text-anchor", "end");
    rotulo.setAttribute("font-size", "9");
    rotulo.setAttribute("font-family", "Consolas, monospace");
    rotulo.style.fill = corTexto;
    rotulo.textContent = valor + "%";
    svg.appendChild(rotulo);
  });

  // Semana sem alertas não tem taxa de envio: fica fora da linha em vez de
  // aparecer como 0%. Só as semanas com registros entram nos pontos.
  const pontos = dados.map(function (semana, indice) {
    if (!(Number(semana.total) > 0)) return null;
    return {
      x: margem.esquerda + passo * indice,
      y: baseY - ((Number(semana.taxa_envio) || 0) / 100) * areaAltura,
      semana: semana,
    };
  });
  const observados = pontos.filter(Boolean);

  // O caminho é desenhado em trechos contínuos: uma semana sem registros
  // interrompe a linha em vez de criar um ponto em zero.
  const trechos = [];
  let trecho = [];
  pontos.forEach(function (ponto) {
    if (ponto) {
      trecho.push(ponto);
      return;
    }
    if (trecho.length) trechos.push(trecho);
    trecho = [];
  });
  if (trecho.length) trechos.push(trecho);

  trechos.forEach(function (segmento) {
    if (segmento.length < 2) return;
    const caminho = document.createElementNS(ns, "polyline");
    caminho.setAttribute(
      "points",
      segmento
        .map(function (ponto) {
          return ponto.x.toFixed(1) + "," + ponto.y.toFixed(1);
        })
        .join(" "),
    );
    caminho.setAttribute("fill", "none");
    caminho.setAttribute("stroke-width", "2");
    caminho.setAttribute("stroke-linecap", "round");
    caminho.setAttribute("stroke-linejoin", "round");
    caminho.style.stroke = corLinha;
    svg.appendChild(caminho);
  });

  const corSuperficie = variavelCss(container, "--superficie", "#ffffff");
  observados.forEach(function (ponto) {
    const circulo = document.createElementNS(ns, "circle");
    circulo.setAttribute("cx", ponto.x);
    circulo.setAttribute("cy", ponto.y);
    circulo.setAttribute("r", "3.2");
    circulo.setAttribute("stroke-width", "1.5");
    circulo.style.fill = corLinha;
    circulo.style.stroke = corSuperficie;
    const titulo = document.createElementNS(ns, "title");
    const inicio = rotuloDia(ponto.semana.inicio);
    const fim = rotuloDia(ponto.semana.fim);
    titulo.textContent =
      (inicio && fim ? inicio + " a " + fim + ": " : "") +
      percentual(ponto.semana.taxa_envio) +
      " · " +
      plural(ponto.semana.total, "alerta", "alertas");
    circulo.appendChild(titulo);
    svg.appendChild(circulo);
  });

  // Os rótulos das semanas continuam na base, mesmo nas sem registros.
  pontos.forEach(function (ponto, indice) {
    const rotulo = document.createElementNS(ns, "text");
    rotulo.setAttribute("x", margem.esquerda + passo * indice);
    rotulo.setAttribute("y", altura - 10);
    rotulo.setAttribute("text-anchor", "middle");
    rotulo.setAttribute("font-size", "9");
    rotulo.setAttribute("font-family", "Consolas, monospace");
    rotulo.style.fill = corTexto;
    rotulo.textContent = rotuloDia(dados[indice].inicio) || dados[indice].rotulo;
    svg.appendChild(rotulo);
  });

  const ultimo = observados[observados.length - 1];
  if (!ultimo) return;
  const rotuloUltimo = document.createElementNS(ns, "text");
  rotuloUltimo.setAttribute("x", Math.min(ultimo.x + 8, largura - 4));
  rotuloUltimo.setAttribute("y", ultimo.y + 3);
  rotuloUltimo.setAttribute("font-size", "10");
  rotuloUltimo.setAttribute("font-family", "Consolas, monospace");
  rotuloUltimo.style.fill = variavelCss(container, "--tinta", "#1b1b1a");
  rotuloUltimo.textContent = percentual(ultimo.semana.taxa_envio);
  svg.appendChild(rotuloUltimo);

  container.appendChild(svg);
}

function desenharOrigem(porOrigem) {
  const container = $("grafico-origem");
  limpar(container);

  const ordem = ["texto", "colagem", "imagem", "pdf"];
  const itens = ordem.map(function (chave) {
    return {
      chave: chave,
      rotulo: ROTULO_ORIGEM[chave] || chave,
      valor: Number(porOrigem[chave]) || 0,
    };
  });
  const total = itens.reduce(function (soma, item) {
    return soma + item.valor;
  }, 0);

  if (!total) {
    container.appendChild(
      criar(
        "p",
        "grafico-vazio",
        "Ainda não há alertas por origem. O gráfico aparece após as primeiras detecções.",
      ),
    );
    return;
  }

  const maximo = Math.max.apply(
    null,
    [1].concat(itens.map(function (item) { return item.valor; })),
  );

  itens.forEach(function (item) {
    const linha = criar("div", "origem-item");
    const topo = criar("div", "origem-topo");
    topo.appendChild(criar("span", "origem-rotulo", item.rotulo));
    topo.appendChild(criar("strong", "origem-valor", numero(item.valor)));
    linha.appendChild(topo);

    const trilho = criar("div", "origem-trilho");
    const preenchimento = criar("span", "origem-preenchimento");
    preenchimento.style.width = ((item.valor / maximo) * 100).toFixed(1) + "%";
    preenchimento.style.background = preenchimentoBarra(
      container,
      item.valor / maximo,
      "--marca",
    );
    trilho.appendChild(preenchimento);
    linha.appendChild(trilho);

    linha.appendChild(
      criar("span", "origem-percentual", percentual((item.valor / total) * 100)),
    );
    container.appendChild(linha);
  });
}

// Intensidade do preenchimento das barras horizontais de "Origem do conteúdo",
// do mais suave ao mais sólido conforme o percentual cresce.
function preenchimentoBarra(container, fracao, token) {
  const base = variavelCss(container, token || "--envio", "#55524d");
  const intensidade = Math.round(28 + Math.max(0, Math.min(1, fracao)) * 67);
  return "color-mix(in srgb, " + base + " " + intensidade + "%, var(--superficie-2))";
}

function desenharLetramento(dados) {
  const corpo = $("tabela-letramento");
  limpar(corpo);

  if (!dados.por_departamento.length) {
    estadoVazioTabela(
      corpo,
      4,
      "Nenhum alerta por departamento",
      "A taxa de envio após alerta aparece depois das primeiras detecções.",
    );
    return;
  }

  const gargalos = dados.gargalos.map(function (item) { return item.departamento; });

  dados.por_departamento.forEach(function (item) {
    const linha = criar("tr");

    const nome = criar("td");
    nome.appendChild(criar("span", "", item.departamento));
    linha.appendChild(nome);

    const envio = criar("td");
    const barra = criar("div", "barra-envio");
    const trilho = criar("span", "trilho");
    const enviado = criar("span", "enviado");
    const taxa = Math.max(0, Math.min(100, Number(item.taxa_envio) || 0));
    enviado.style.width = taxa + "%";
    trilho.appendChild(enviado);
    barra.appendChild(trilho);
    barra.appendChild(criar("span", "percentual", percentual(item.taxa_envio)));
    envio.appendChild(barra);
    linha.appendChild(envio);

    const alto = criar(
      "td",
      "tabular centro",
      item.alto + " / " + item.total + " · " + percentual(item.taxa_alto),
    );
    linha.appendChild(alto);

    const situacao = criar("td");
    if (gargalos.indexOf(item.departamento) >= 0) {
      situacao.appendChild(criar("span", "status-gargalo", "Crítico"));
    } else if (item.total < 3) {
      situacao.appendChild(criar("span", "status-observacao", "Em observação"));
    } else {
      situacao.appendChild(criar("span", "status-ok", "Normal"));
    }
    linha.appendChild(situacao);

    corpo.appendChild(linha);
  });
}

function desenharUltimos(ultimos) {
  const lista = $("ultimos");
  limpar(lista);

  if (!ultimos.length) {
    estadoVazio(
      lista,
      "Nenhum alerta registrado ainda",
      "Os alertas mais recentes aparecem aqui assim que a extensão detectar conteúdo sensível.",
      "li",
    );
    return;
  }

  ultimos.forEach(function (alerta) {
    const item = criar("li");
    item.appendChild(criar("span", "quando", quando(alerta.data_hora)));
    item.appendChild(
      criar("span", "", alerta.departamento + " · " + alerta.site),
    );
    item.appendChild(badge(alerta.nivel_risco));
    item.appendChild(
      criar(
        "span",
        "acao",
        alerta.acao === "enviou" ? "Enviou" : "Cancelou",
      ),
    );
    lista.appendChild(item);
  });
}

// ---------------------------------------------------------------------------
// Regras
// ---------------------------------------------------------------------------

async function carregarAreas() {
  if (!$("lista-areas").children.length) {
    esqueletoItens($("lista-areas"), 4, "li");
  }
  estado.areas = await api("/api/admin/areas");
  renderizarAreas();
}

function renderizarAreas() {
  const lista = $("lista-areas");
  limpar(lista);

  if (!estado.areas.length) {
    estadoVazio(
      lista,
      "Nenhum departamento cadastrado",
      "Crie um departamento para identificar os colaboradores na extensão e comparar o risco entre as áreas.",
      "li",
    );
    return;
  }

  estado.areas.forEach(function (area) {
    const item = criar("li", "area-item");

    const bloco = criar("div");
    bloco.appendChild(criar("h3", "", area.nome));
    bloco.appendChild(criar("p", "", area.descricao || "Sem descrição cadastrada."));

    bloco.appendChild(
      criar(
        "p",
        "micro",
        plural(area.total_alertas || 0, "alerta registrado", "alertas registrados"),
      ),
    );
    item.appendChild(bloco);

    const acoes = criar("div", "area-acoes");
    const editar = criar("button", "botao pequeno", "Editar");
    editar.type = "button";
    editar.addEventListener("click", function () { abrirArea(area); });

    const excluir = criar("button", "botao pequeno perigo botao-icone");
    excluir.type = "button";
    aplicarLixeira(excluir, "Excluir departamento");
    excluir.addEventListener("click", function () {
      confirmar(
        "Excluir departamento?",
        'O departamento "' + area.nome + '" será excluído. As regras continuam ativas e os alertas históricos permanecem.', 
        "Excluir departamento",
        async function () {
          try {
            const resposta = await api("/api/admin/areas/" + area.id, { method: "DELETE" });
            avisar(
              "Departamento excluído. As regras continuam ativas e os alertas históricos foram mantidos.",
            );
            await carregarAreas();
            await carregarRegras();
          } catch (erro) {
            tratarErro(erro);
          }
        },
      );
    });

    acoes.appendChild(editar);
    acoes.appendChild(excluir);
    item.appendChild(acoes);
    lista.appendChild(item);
  });
}

async function carregarRegras() {
  if (!$("tabela-regras").children.length) {
    esqueletoLinhas($("tabela-regras"), 5, 6);
    $("contador-regras").textContent = "Carregando…";
  }
  estado.regras = await api("/api/admin/regras");
  renderizarRegras();
}

function rotuloTipo(tipo) {
  return tipo === "regex" ? "Regex" : "Palavra-chave";
}

function renderizarRegras() {
  const corpo = $("tabela-regras");
  limpar(corpo);

  const termo = normalizar($("busca-regras").value.trim());
  const categoriaFiltro = $("filtro-categoria-regras").value;
  const statusFiltro = $("filtro-status-regras").value;
  const filtradas = estado.regras.filter(function (regra) {
    if (categoriaFiltro && regra.categoria !== categoriaFiltro) return false;
    if (statusFiltro === "ativas" && !regra.ativo) return false;
    if (statusFiltro === "inativas" && regra.ativo) return false;
    if (!termo) return true;
    return normalizar(
      [regra.nome, regra.categoria_nome, regra.padrao, rotuloTipo(regra.tipo), ROTULO_NIVEL[regra.risco]].join(" "),
    ).indexOf(termo) >= 0;
  });

  $("contador-regras").textContent =
    plural(filtradas.length, "regra", "regras") +
    " · " +
    plural(
      filtradas.filter(function (regra) { return regra.ativo; }).length,
      "ativa",
      "ativas",
    );

  if (!filtradas.length) {
    const filtrando = Boolean(termo || categoriaFiltro || statusFiltro);
    estadoVazioTabela(
      corpo,
      6,
      filtrando ? "Nenhuma regra encontrada" : "Nenhuma regra de detecção",
      filtrando
        ? "Ajuste a busca ou os filtros de categoria e situação."
        : "Crie a primeira regra para que a extensão identifique dados sensíveis antes do envio.",
    );
    return;
  }

  filtradas.forEach(function (regra) {
    const linha = criar("tr");

    const nome = criar("td");
    nome.appendChild(criar("span", "", regra.nome));
    nome.appendChild(criar("code", "", regra.padrao));
    if (regra.validacao_adicional) {
      const validacao = criar(
        "span",
        "nota-validacao",
        "Validação adicional: " + regra.validacao_adicional + ".",
      );
      validacao.title =
        "A extensão combina o padrão configurado com esta checagem antes de gerar o alerta.";
      nome.appendChild(validacao);
    }
    linha.appendChild(nome);

    linha.appendChild(criar("td", "", regra.categoria_nome || "—"));
    linha.appendChild(criar("td", "", rotuloTipo(regra.tipo)));

    const risco = criar("td");
    risco.appendChild(badge(regra.risco));
    linha.appendChild(risco);

    const ativa = criar("td");
    const alternativa = criar("label", "interruptor-regra");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = regra.ativo;
    checkbox.setAttribute("aria-label", "Ativar regra " + regra.nome);
    const textoAtiva = criar(
      "span",
      "interruptor-site-texto",
      checkbox.checked ? "Ativa" : "Inativa",
    );
    checkbox.addEventListener("change", function () {
      textoAtiva.textContent = checkbox.checked ? "Ativa" : "Inativa";
      atualizarAtivo(regra, checkbox.checked, checkbox);
    });
    alternativa.appendChild(checkbox);
    alternativa.appendChild(criar("span", "interruptor-site-trilho", null));
    alternativa.appendChild(textoAtiva);
    ativa.appendChild(alternativa);
    linha.appendChild(ativa);

    const acoes = criar("td", "direita");
    const grupoAcoes = criar("div", "acoes-tabela");
    const editar = criar("button", "botao pequeno", "Editar");
    editar.type = "button";
    editar.addEventListener("click", function () { abrirRegra(regra); });

    const excluir = criar("button", "botao pequeno perigo botao-icone");
    excluir.type = "button";
    aplicarLixeira(excluir, "Excluir regra");
    excluir.addEventListener("click", function () {
      confirmar(
        "Excluir regra?",
        'A regra "' + regra.nome + '" deixará de ser aplicada pela extensão. Esta ação não pode ser desfeita.',
        "Excluir regra",
        async function () {
          try {
            await api("/api/admin/regras/" + regra.id, { method: "DELETE" });
            avisar("Regra excluída.");
            await carregarRegras();
            await carregarAreas();
          } catch (erro) {
            tratarErro(erro);
          }
        },
      );
    });

    grupoAcoes.appendChild(editar);
    grupoAcoes.appendChild(excluir);
    acoes.appendChild(grupoAcoes);
    linha.appendChild(acoes);
    corpo.appendChild(linha);
  });
}

async function atualizarAtivo(regra, ativo, checkbox) {
  try {
    await api("/api/admin/regras/" + regra.id, {
      method: "PUT",
      body: JSON.stringify({
        categoria: regra.categoria,
        nome: regra.nome,
        tipo: regra.tipo,
        padrao: regra.padrao,
        risco: regra.risco,
        ativo: ativo,
      }),
    });
    regra.ativo = ativo;
    avisar(ativo ? "Regra ativada." : "Regra desativada.");
    await carregarRegras();
    await carregarAreas();
  } catch (erro) {
    checkbox.checked = !ativo;
    tratarErro(erro);
  }
}

// Regra aberta no diálogo. O status (ativa/inativa) é alterado pelo interruptor
// da lista e não pelo formulário, então a edição preserva o valor atual.
let regraEmEdicao = null;

function abrirRegra(regra) {
  regraEmEdicao = regra || null;
  $("titulo-regra").textContent = regra ? "Editar regra" : "Nova regra";
  $("regra-id").value = regra ? regra.id : "";
  $("regra-nome").value = regra ? regra.nome : "";
  $("regra-tipo").value = regra ? regra.tipo : "palavra-chave";
  $("regra-padrao").value = regra ? regra.padrao : "";
  $("regra-risco").value = regra ? regra.risco : "medio";
  $("regra-categoria").value = regra && regra.categoria ? regra.categoria : $("regra-categoria").options[0].value;
  $("regra-teste").value = "";
  $("resultado-teste").textContent = "";
  $("resultado-teste").className = "resultado";

  $("dialogo-regra").showModal();
}

function anotarValidacaoAdicional(resultado) {
  if (regraEmEdicao && regraEmEdicao.validacao_adicional) {
    resultado.textContent +=
      " A extensão exige validação adicional (" +
      regraEmEdicao.validacao_adicional +
      ") antes de gerar o alerta.";
  }
}

function testarRegra() {
  const tipo = $("regra-tipo").value;
  const padrao = $("regra-padrao").value;
  const texto = $("regra-teste").value;
  const resultado = $("resultado-teste");

  if (!padrao.trim()) {
    resultado.textContent = "Informe os termos ou a expressão antes de testar.";
    resultado.className = "resultado erro";
    return;
  }
  if (!texto.trim()) {
    resultado.textContent = "Digite um texto de exemplo.";
    resultado.className = "resultado erro";
    return;
  }

  if (tipo === "regex") {
    let regex;
    try {
      regex = new RegExp(padrao, "gi");
    } catch (erro) {
      resultado.textContent = "Expressão inválida: " + erro.message;
      resultado.className = "resultado erro";
      return;
    }
    const encontrados = texto.match(regex);
    const total = encontrados ? encontrados.length : 0;
    resultado.textContent =
      total > 0
        ? plural(total, "correspondência encontrada", "correspondências encontradas") +
          " no texto de exemplo."
        : "Nenhuma correspondência no texto de exemplo.";
    resultado.className = "resultado " + (total > 0 ? "ok" : "erro");
    anotarValidacaoAdicional(resultado);
    return;
  }

  const alvo = normalizar(texto);
  let total = 0;
  padrao.split(",").forEach(function (termo) {
    const limpo = normalizar(termo.trim());
    if (limpo.length < 2) return;
    let posicao = alvo.indexOf(limpo);
    while (posicao >= 0) {
      total += 1;
      posicao = alvo.indexOf(limpo, posicao + limpo.length);
    }
  });

  resultado.textContent =
    total > 0
      ? plural(total, "correspondência encontrada", "correspondências encontradas") +
        " no texto de exemplo."
      : "Nenhuma correspondência no texto de exemplo.";
  resultado.className = "resultado " + (total > 0 ? "ok" : "erro");
  anotarValidacaoAdicional(resultado);
}

async function salvarRegra(evento) {
  evento.preventDefault();
  const id = $("regra-id").value;
  const dados = {
    categoria: $("regra-categoria").value,
    nome: $("regra-nome").value,
    tipo: $("regra-tipo").value,
    padrao: $("regra-padrao").value,
    risco: $("regra-risco").value,
    ativo: id ? Boolean(regraEmEdicao && regraEmEdicao.ativo) : true,
  };

  try {
    if (id) {
      await api("/api/admin/regras/" + id, { method: "PUT", body: JSON.stringify(dados) });
      avisar("Regra atualizada.");
    } else {
      await api("/api/admin/regras", { method: "POST", body: JSON.stringify(dados) });
      avisar("Regra criada.");
    }
    $("dialogo-regra").close();
    await carregarRegras();
    await carregarAreas();
  } catch (erro) {
    tratarErro(erro);
  }
}

// ---------------------------------------------------------------------------
// Áreas
// ---------------------------------------------------------------------------

function abrirArea(area) {
  $("titulo-area").textContent = area ? "Editar departamento" : "Novo departamento";
  $("area-id").value = area ? area.id : "";
  $("area-nome").value = area ? area.nome : "";
  $("area-descricao").value = area ? area.descricao : "";
  $("dialogo-area").showModal();
}

async function salvarArea(evento) {
  evento.preventDefault();
  const id = $("area-id").value;
  const dados = {
    nome: $("area-nome").value,
    descricao: $("area-descricao").value,
  };

  try {
    if (id) {
      await api("/api/admin/areas/" + id, { method: "PUT", body: JSON.stringify(dados) });
      avisar("Departamento atualizado.");
    } else {
      await api("/api/admin/areas", { method: "POST", body: JSON.stringify(dados) });
      avisar("Departamento criado.");
    }
    $("dialogo-area").close();
    await carregarAreas();
    await carregarRegras();
  } catch (erro) {
    tratarErro(erro);
  }
}

// ---------------------------------------------------------------------------
// Mensagens educativas
// ---------------------------------------------------------------------------

async function carregarMensagens() {
  const container = $("mensagens");
  if (!container.children.length) esqueletoItens(container, 4);
  const mensagens = await api("/api/admin/mensagens");
  limpar(container);

  if (!mensagens.length) {
    estadoVazio(
      container,
      "Nenhuma mensagem configurada",
      "As mensagens educativas exibidas no aviso antes do envio aparecem aqui.",
    );
    return;
  }

  mensagens.forEach(function (mensagem) {
    const editor = criar("section", "mensagem-editor");

    const topo = criar("div", "topo-editor");
    const selo = badge(mensagem.nivel);
    if (mensagem.nivel === "baixo") selo.textContent = "Baixo · com detecções";
    topo.appendChild(selo);
    editor.appendChild(topo);

    const rotuloNivel = ROTULO_NIVEL[mensagem.nivel] || mensagem.nivel;
    const campo = document.createElement("textarea");
    campo.value = mensagem.texto;
    campo.maxLength = 600;
    campo.setAttribute("aria-label", "Mensagem educativa: " + rotuloNivel);
    editor.appendChild(campo);

    const rodape = criar("div", "rodape-editor");
    const contador = criar("span", "rotulo", mensagem.texto.length + "/600");
    let textoOriginal = mensagem.texto;
    const pendente = criar("span", "micro alteracao-pendente", "Alterações não salvas");
    pendente.hidden = true;
    campo.addEventListener("input", function () {
      contador.textContent = campo.value.length + "/600";
      pendente.hidden = campo.value === textoOriginal;
    });

    const salvar = criar("button", "botao pequeno primario", "Salvar");
    salvar.type = "button";
    salvar.addEventListener("click", async function () {
      salvar.disabled = true;
      try {
        await api("/api/admin/mensagens/" + mensagem.nivel, {
          method: "PUT",
          body: JSON.stringify({ texto: campo.value }),
        });
        textoOriginal = campo.value;
        pendente.hidden = true;
        avisar("Mensagem de risco " + mensagem.nivel + " salva.");
      } catch (erro) {
        tratarErro(erro);
      } finally {
        salvar.disabled = false;
      }
    });

    rodape.appendChild(contador);
    rodape.appendChild(pendente);
    rodape.appendChild(salvar);
    editor.appendChild(rodape);

    container.appendChild(editor);
  });
}

// ---------------------------------------------------------------------------
// Alertas
// ---------------------------------------------------------------------------

async function popularFiltroDepartamento() {
  const select = $("filtro-departamento");
  const atual = select.value;

  let emUso = [];
  try {
    emUso = await api("/api/admin/departamentos");
  } catch (erro) {
    emUso = [];
  }

  const nomes = [];
  estado.areas.forEach(function (area) {
    if (nomes.indexOf(area.nome) < 0) nomes.push(area.nome);
  });
  emUso.forEach(function (item) {
    if (item.departamento && nomes.indexOf(item.departamento) < 0) {
      nomes.push(item.departamento);
    }
  });
  // Alertas enviados sem departamento preenchido ficam como “Não informado”.
  if (nomes.indexOf("Não informado") < 0) nomes.push("Não informado");
  nomes.sort(function (a, b) {
    return a.localeCompare(b, "pt-BR");
  });

  limpar(select);
  const todas = criar("option", "", "Todos os departamentos");
  todas.value = "todos";
  select.appendChild(todas);

  nomes.forEach(function (nome) {
    const opcao = criar("option", "", nome);
    opcao.value = nome;
    select.appendChild(opcao);
  });

  select.value = atual && (atual === "todos" || nomes.indexOf(atual) >= 0) ? atual : "todos";

  if (departamentoPendente) {
    const retido = departamentoPendente;
    departamentoPendente = "";
    if (nomes.indexOf(retido) >= 0) select.value = retido;
  }
}

function lerFiltros() {
  const select = $("filtro-departamento");
  estado.filtros = {
    de: $("filtro-de").value,
    ate: $("filtro-ate").value,
    departamento: select.value || departamentoPendente || "todos",
    nivel: $("filtro-nivel").value,
  };
  salvarFiltros();
}

function salvarFiltros() {
  try {
    sessionStorage.setItem(CHAVE_FILTROS_ALERTAS, JSON.stringify(estado.filtros));
  } catch (erro) {
    /* a filtragem continua válida nesta página */
  }
}

// O select de departamento só ganha opções quando a lista de áreas chega. Até
// lá o valor salvo fica retido, para ser aplicado sem uma consulta extra.
let departamentoPendente = "";

function restaurarFiltros() {
  departamentoPendente = "";
  try {
    const salvo = JSON.parse(sessionStorage.getItem(CHAVE_FILTROS_ALERTAS) || "{}");
    if (salvo.de) $("filtro-de").value = salvo.de;
    if (salvo.ate) $("filtro-ate").value = salvo.ate;
    if (salvo.departamento) {
      $("filtro-departamento").value = salvo.departamento;
      if ($("filtro-departamento").value !== salvo.departamento) {
        departamentoPendente = salvo.departamento;
      }
    }
    if (salvo.nivel) $("filtro-nivel").value = salvo.nivel;
  } catch (erro) {
    /* critérios padrão */
  }
  lerFiltros();
}

function parametrosFiltros() {
  const parametros = new URLSearchParams();
  if (estado.filtros.de) parametros.set("de", estado.filtros.de);
  if (estado.filtros.ate) parametros.set("ate", estado.filtros.ate);
  if (estado.filtros.departamento && estado.filtros.departamento !== "todos") {
    parametros.set("departamento", estado.filtros.departamento);
  }
  if (estado.filtros.nivel && estado.filtros.nivel !== "todos") {
    parametros.set("nivel", estado.filtros.nivel);
  }
  return parametros;
}

async function carregarAlertas(pagina) {
  lerFiltros();
  const parametros = parametrosFiltros();
  parametros.set("pagina", String(pagina));
  parametros.set("por_pagina", "12");

  if (!$("tabela-alertas").children.length) {
    esqueletoLinhas($("tabela-alertas"), 6, 9);
    $("resumo-listagem").textContent = "Carregando alertas…";
    $("pagina-info").textContent = "—";
  }

  const dados = await api("/api/admin/alertas?" + parametros.toString());
  estado.pagina = dados.pagina;
  estado.totalPaginas = dados.total_paginas;

  const filtrosExportacao = parametrosFiltros().toString();
  if ($("exportar-csv")) $("exportar-csv").href = urlApi("/api/admin/exportar.csv?") + filtrosExportacao;
  if ($("exportar-pdf")) $("exportar-pdf").href = urlApi("/api/admin/exportar.pdf?") + filtrosExportacao;
  $("resumo-listagem").textContent =
    plural(dados.total, "alerta", "alertas") +
    " · página " +
    dados.pagina +
    " de " +
    dados.total_paginas;
  $("pagina-info").textContent = dados.pagina + " de " + dados.total_paginas;
  $("pagina-anterior").disabled = dados.pagina <= 1;
  $("pagina-proxima").disabled = dados.pagina >= dados.total_paginas;

  const corpo = $("tabela-alertas");
  limpar(corpo);

  if (!dados.registros.length) {
    const filtrando = Boolean(
      estado.filtros.de ||
        estado.filtros.ate ||
        (estado.filtros.departamento && estado.filtros.departamento !== "todos") ||
        (estado.filtros.nivel && estado.filtros.nivel !== "todos"),
    );
    estadoVazioTabela(
      corpo,
      9,
      filtrando ? "Nenhum alerta com estes filtros" : "Nenhum alerta registrado",
      filtrando
        ? "Ajuste o período, o departamento ou o nível para ver outros registros."
        : "Os alertas aparecem aqui assim que a extensão detectar conteúdo sensível.",
    );
    return;
  }

  dados.registros.forEach(function (alerta) {
    const linha = criar("tr");

    linha.appendChild(criar("td", "", quando(alerta.data_hora)));
    linha.appendChild(criar("td", "", alerta.departamento));
    linha.appendChild(criar("td", "", alerta.colaborador || "Não informado"));
    linha.appendChild(criar("td", "", alerta.site));
    linha.appendChild(
      criar("td", "origem", ROTULO_ORIGEM[alerta.origem] || "Texto digitado"),
    );

    const nivel = criar("td");
    nivel.appendChild(badge(alerta.nivel_risco));
    linha.appendChild(nivel);

    const acao = criar("td", "", alerta.acao === "enviou" ? "Enviou" : "Cancelou");
    linha.appendChild(acao);

    const tipos = criar("td", "celula-selos");
    if (!alerta.itens.length) {
      tipos.textContent = "—";
    } else {
      const selos = criar("div", "selos-categorias");
      alerta.itens.slice(0, 2).forEach(function (item) {
        selos.appendChild(criar("span", "selo-categoria", item.tipo_detectado));
      });
      if (alerta.itens.length > 2) {
        const restante = criar(
          "span",
          "selo-categoria selo-mais",
          "+" + (alerta.itens.length - 2),
        );
        restante.title = alerta.itens
          .slice(2)
          .map(function (item) { return item.tipo_detectado; })
          .join(" · ");
        selos.appendChild(restante);
      }
      tipos.appendChild(selos);
    }
    linha.appendChild(tipos);

    const acoes = criar("td", "direita");
    const grupoAcoes = criar("div", "acoes-tabela");
    const ver = criar("button", "botao pequeno", "Detalhes");
    ver.type = "button";
    ver.addEventListener("click", function () { abrirDetalhe(alerta.id); });

    const excluir = criar("button", "botao pequeno perigo botao-icone");
    excluir.type = "button";
    aplicarLixeira(excluir, "Excluir alerta");
    excluir.addEventListener("click", function () {
      confirmar(
        "Excluir alerta?",
        "O registro e suas categorias identificadas serão excluídos da auditoria. Esta ação não pode ser desfeita.",
        "Excluir alerta",
        async function () {
          try {
            await api("/api/admin/alertas/" + alerta.id, { method: "DELETE" });
            avisar("Alerta excluído.");
            await carregarAlertas(estado.pagina);
          } catch (erro) {
            tratarErro(erro);
          }
        },
      );
    });

    grupoAcoes.appendChild(ver);
    grupoAcoes.appendChild(excluir);
    acoes.appendChild(grupoAcoes);
    linha.appendChild(acoes);
    corpo.appendChild(linha);
  });
}

async function abrirDetalhe(id) {
  try {
    const alerta = await api("/api/admin/alertas/" + id);
    estado.alertaAtual = alerta;

    $("detalhe-titulo").textContent = alerta.departamento + " · " + alerta.site;
    $("detalhe-sub").textContent = quando(alerta.data_hora);

    const campos = $("detalhe-campos");
    limpar(campos);
    const pares = [
      ["Nível de risco", ROTULO_NIVEL[alerta.nivel_risco]],
      ["Decisão", alerta.acao === "enviou" ? "Enviou" : "Cancelou"],
      ["Colaborador", alerta.colaborador || "Não informado"],
      ["Origem", ROTULO_ORIGEM[alerta.origem] || "Texto digitado"],
    ];
    pares.forEach(function (par) {
      const linha = criar("div");
      linha.appendChild(criar("dt", "", par[0]));
      linha.appendChild(criar("dd", "", par[1]));
      campos.appendChild(linha);
    });

    const lista = $("detalhe-itens");
    limpar(lista);
    if (!alerta.itens.length) {
      lista.appendChild(criar("li", "", "Nenhum tipo registrado."));
    } else {
      alerta.itens.forEach(function (item) {
        const linha = criar("li");
        const bloco = criar("span");
        bloco.appendChild(criar("span", "", item.tipo_detectado));
        // A regra é global: o detalhe mostra só a categoria identificada.
        linha.appendChild(bloco);
        linha.appendChild(badge(item.risco));
        lista.appendChild(linha);
      });
    }

    $("dialogo-alerta").showModal();
  } catch (erro) {
    tratarErro(erro);
  }
}

// ---------------------------------------------------------------------------
// Código de conexão e administradores
// ---------------------------------------------------------------------------

async function carregarInstalacao() {
  const alvo = $("instalacao-token");
  alvo.textContent = "Carregando…";
  $("instalacao-url").textContent = "Carregando…";
  const dados = await api("/api/admin/instalacao");
  estado.euSuperadmin = Boolean(dados.superadmin);
  $("instalacao-url").textContent = dados.url_base;
  // O código de conexão permanece visível para o administrador autorizado.
  const codigo = dados.codigo || dados.token;
  alvo.dataset.valor = codigo;
  alvo.textContent = codigo;
  alvo.setAttribute("aria-label", "Código de conexão");
}

async function carregarDispositivos() {
  const corpo = $("tabela-dispositivos");
  if (!corpo.children.length) {
    esqueletoLinhas(corpo, 4, 6);
    $("resumo-dispositivos").textContent = "Carregando dispositivos…";
  }
  const dados = await api("/api/admin/dispositivos");
  estado.dispositivos = dados.dispositivos || [];
  limpar(corpo);

  const atuais = estado.dispositivos.filter(function (dispositivo) {
    return dispositivo.codigo_atual && dispositivo.status !== "removida";
  }).length;
  const removidos = Number(dados.removidos) || 0;
  $("resumo-dispositivos").textContent =
    plural(dados.total, "dispositivo conectado", "dispositivos conectados") +
    " · " +
    plural(atuais, "com o código atual", "com o código atual") +
    (removidos
      ? " · " + plural(removidos, "removido recentemente", "removidos recentemente")
      : "") +
    ".";
  definirValorCarregado($("monitoramento-dispositivos"), numero(dados.total));

  corpo.setAttribute("aria-busy", "false");
  if (!estado.dispositivos.length) {
    estadoVazioTabela(
      corpo,
      6,
      "Nenhum dispositivo conectado",
      "Instale a extensão e informe o código de conexão para começar a receber alertas.",
    );
    return;
  }

  estado.dispositivos.forEach(function (dispositivo) {
    const linha = criar("tr");

    const colaborador = criar("td");
    colaborador.appendChild(
      criar("strong", "nome-colaborador", dispositivo.colaborador || "Não identificado"),
    );
    linha.appendChild(colaborador);
    linha.appendChild(criar("td", null, dispositivo.setor || "Não informado"));
    linha.appendChild(
      criar(
        "td",
        "tabular centro",
        numero(dispositivo.alertas_emitidos || 0),
      ),
    );

    const status = criar("td");
    status.appendChild(badgeStatusDispositivo(dispositivo.status));
    linha.appendChild(status);
    linha.appendChild(criar("td", "micro", quando(dispositivo.ultimo_visto)));

    const acoes = criar("td", "direita");
    if (dispositivo.status === "removida") {
      acoes.appendChild(criar("span", "micro", "—"));
    } else {
      const desconectar = criar("button", "botao pequeno perigo", "Desconectar");
      desconectar.type = "button";
      desconectar.addEventListener("click", function () {
        confirmar(
          "Desconectar dispositivo?",
          (dispositivo.colaborador || "Este acesso") +
            " deixa de receber regras e de registrar alertas. Se o código for renovado, ele pode " +
            "voltar ao salvar o novo código nas Opções.",
          "Desconectar",
          async function () {
            try {
              await api("/api/admin/dispositivos/" + encodeURIComponent(dispositivo.id), {
                method: "DELETE",
              });
              avisar("Dispositivo desconectado.");
              await Promise.all([carregarDispositivos(), carregarInstalacao()]);
            } catch (erro) {
              tratarErro(erro);
            }
          },
        );
      });
      acoes.appendChild(desconectar);
    }
    linha.appendChild(acoes);
    corpo.appendChild(linha);
  });
}

async function copiarToken() {
  const valor = $("instalacao-token").dataset.valor || $("instalacao-token").textContent;
  if (!valor) return;
  try {
    await navigator.clipboard.writeText(valor);
    avisar("Código completo copiado. Cole em Opções da extensão.");
  } catch (erro) {
    avisar("Não foi possível copiar. Selecione o código manualmente.", "erro");
  }
}

async function renovarToken() {
  try {
    const resposta = await api("/api/admin/instalacao/renovar-token", { method: "POST" });
    avisar(resposta.mensagem || "Código renovado.");
    await Promise.all([carregarInstalacao(), carregarDispositivos()]);
  } catch (erro) {
    tratarErro(erro);
  }
}

async function confirmarRenovacaoToken() {
  try {
    const dados = await api("/api/admin/instalacao");
    const total = Number(dados.dispositivos_vinculados) || 0;
    confirmar(
      "Renovar o código de conexão?",
      total === 0
        ? "Nenhum dispositivo está vinculado ao código atual. As extensões existentes deixarão de registrar alertas até receber o novo valor."
        : "Há " +
            plural(total, "dispositivo ainda vinculado", "dispositivos ainda vinculados") +
            " ao código atual. Todos deixarão de receber regras e registrar alertas até serem reconfigurados.",
      "Renovar código",
      function () { void renovarToken(); },
    );
  } catch (erro) {
    tratarErro(erro);
  }
}

async function carregarAdmins() {
  if (!$("tabela-admins").children.length) {
    esqueletoLinhas($("tabela-admins"), 3, 4);
  }
  const dados = await api("/api/admin/usuarios");
  estado.euSuperadmin = Boolean(dados.superadmin);
  const botaoLimparAtividades = $("limpar-atividades");
  if (botaoLimparAtividades) {
    botaoLimparAtividades.hidden = !estado.euSuperadmin;
  }
  const admins = dados.usuarios || [];
  const corpo = $("tabela-admins");
  corpo.setAttribute("aria-busy", "true");
  limpar(corpo);

  // Em demonstração as contas são ilustrativas: a criação é bloqueada no
  // servidor, então o botão não aparece nem para o superadmin (admin.demo).
  $("novo-admin").hidden = PAINEL_DEMO || !estado.euSuperadmin;

  if (!admins.length) {
    estadoVazioTabela(
      corpo,
      4,
      "Nenhum administrador cadastrado",
      "Crie a primeira conta de acesso ao painel.",
    );
  }

  admins.forEach(function (admin) {
    const linha = criar("tr");

    const usuario = criar("td");
    usuario.appendChild(document.createTextNode(admin.usuario));
    if (admin.atual) {
      const marca = criar("span", "micro", " · você");
      usuario.appendChild(marca);
    }
    linha.appendChild(usuario);

    const perfil = criar("td");
    const selo = criar(
      "span",
      "badge admin-badge",
      admin.superadmin ? "Superadmin" : "Administrador",
    );
    perfil.appendChild(selo);
    linha.appendChild(perfil);
    linha.appendChild(criar("td", "", quando(admin.criado_em)));

    const acoes = criar("td", "direita");
    const grupoAcoes = criar("div", "acoes-tabela");
    // No modo demonstração as contas são ilustrativas: o servidor recusa
    // criação, exclusão e troca de senha, então nenhuma dessas ações aparece.
    const podeTrocarSenha =
      !PAINEL_DEMO && (admin.atual || (estado.euSuperadmin && !admin.superadmin));
    if (podeTrocarSenha) {
      const senha = criar("button", "botao pequeno", "Trocar senha");
      senha.type = "button";
      senha.addEventListener("click", function () { abrirAdmin(admin); });
      grupoAcoes.appendChild(senha);
    }

    if (!PAINEL_DEMO && estado.euSuperadmin && !admin.atual && !admin.superadmin) {
      const excluir = criar("button", "botao pequeno perigo botao-icone");
      excluir.type = "button";
      aplicarLixeira(excluir, "Excluir administrador");
      excluir.addEventListener("click", function () {
        confirmar(
          "Excluir administrador?",
          "A conta de " + admin.usuario + " perde o acesso ao painel. Os alertas já registrados não são afetados.",
          "Excluir",
          async function () {
            try {
              await api("/api/admin/usuarios/" + admin.id, { method: "DELETE" });
              avisar("Administrador excluído.");
              await Promise.all([
                carregarAdmins(),
                carregarAtividades(estado.paginaAtividades),
              ]);
            } catch (erro) {
              tratarErro(erro);
            }
          },
        );
      });
      grupoAcoes.appendChild(excluir);
    }

    if (!grupoAcoes.childNodes.length) {
      grupoAcoes.appendChild(criar("span", "micro", "Protegido"));
    }
    acoes.appendChild(grupoAcoes);
    linha.appendChild(acoes);
    corpo.appendChild(linha);
  });
  corpo.setAttribute("aria-busy", "false");
}

async function carregarAtividades(pagina) {
  const alvo = Math.max(1, Number(pagina) || 1);
  if (!$("lista-atividades").children.length) {
    esqueletoItens($("lista-atividades"), 4, "li");
    $("atividades-resumo").textContent = "Carregando histórico…";
  }
  const dados = await api(
    "/api/admin/atividades?pagina=" + alvo + "&por_pagina=8",
  );
  estado.paginaAtividades = dados.pagina || 1;
  estado.totalPaginasAtividades = dados.total_paginas || 1;

  $("atividades-resumo").textContent =
    "Página " + estado.paginaAtividades + " de " + estado.totalPaginasAtividades;
  $("atividades-pagina-info").textContent =
    estado.paginaAtividades + " de " + estado.totalPaginasAtividades;
  $("atividades-pagina-anterior").disabled = estado.paginaAtividades <= 1;
  $("atividades-pagina-proxima").disabled =
    estado.paginaAtividades >= estado.totalPaginasAtividades;

  const lista = $("lista-atividades");
  const atividades = dados.atividades || [];
  limpar(lista);
  lista.setAttribute("aria-busy", "false");

  if (!atividades.length) {
    estadoVazio(
      lista,
      "Nenhuma atividade registrada",
      "Criações, edições e exclusões feitas no painel aparecem aqui.",
      "li",
    );
    return;
  }

  atividades.forEach(function (atividade) {
    const item = criar("li", "atividade");
    const conteudo = criar("div", "atividade-conteudo");
    const frase = criar("p");
    frase.appendChild(criar("strong", null, atividade.usuario || "admin"));
    frase.appendChild(document.createTextNode(" " + (atividade.descricao || "")));
    conteudo.appendChild(frase);

    const meta = criar("div", "atividade-meta");
    const tipo = ROTULO_ATIVIDADE[atividade.entidade] || atividade.entidade || "Alteração";
    meta.appendChild(criar("span", "atividade-tipo", tipo));
    meta.appendChild(criar("span", "atividade-separador", "·"));
    const horario = document.createElement("time");
    horario.dateTime = atividade.criado_em || "";
    horario.textContent = quando(atividade.criado_em);
    meta.appendChild(horario);
    conteudo.appendChild(meta);

    item.appendChild(conteudo);
    lista.appendChild(item);
  });
}

function abrirAdmin(admin) {
  const editando = Boolean(admin);
  $("titulo-admin").textContent = editando ? "Trocar senha" : "Novo administrador";
  $("admin-id").value = editando ? String(admin.id) : "";
  $("admin-usuario").value = editando ? admin.usuario : "";
  $("admin-usuario").disabled = editando;
  $("admin-senha").value = "";
  $("admin-senha-atual").value = "";
  $("campo-senha-atual").hidden = !editando;
  $("admin-senha-atual").required = editando;
  $("dialogo-admin").showModal();
  if (!editando) $("admin-usuario").focus();
}

async function salvarAdmin(evento) {
  evento.preventDefault();
  const id = $("admin-id").value;
  const senha = $("admin-senha").value;

  try {
    if (id) {
      await api("/api/admin/usuarios/" + id + "/senha", {
        method: "PUT",
        body: JSON.stringify({
          senha: senha,
          senha_atual: $("admin-senha-atual").value,
        }),
      });
      avisar("Senha atualizada.");
    } else {
      await api("/api/admin/usuarios", {
        method: "POST",
        body: JSON.stringify({ usuario: $("admin-usuario").value.trim(), senha: senha }),
      });
      avisar("Administrador criado.");
    }
    $("dialogo-admin").close();
    await Promise.all([carregarAdmins(), carregarAtividades(1)]);
  } catch (erro) {
    tratarErro(erro);
  }
}

// ---------------------------------------------------------------------------
// Monitoramento
// ---------------------------------------------------------------------------

function urlsDoSite(site) {
  return (site.hosts || []).map(function (host) {
    return "https://" + host;
  });
}

function atualizarRemocaoUrls() {
  const linhas = document.querySelectorAll("#site-urls .linha-url");
  linhas.forEach(function (linha) {
    const remover = linha.querySelector(".remover-url");
    if (remover) remover.hidden = linhas.length <= 1;
  });
  const adicionar = $("adicionar-url");
  if (adicionar) adicionar.disabled = linhas.length >= 10;
}

function adicionarLinhaUrl(valor) {
  const container = $("site-urls");
  if (!container || container.children.length >= 10) return;

  const linha = criar("div", "linha-url");
  const campo = document.createElement("input");
  campo.type = "url";
  campo.placeholder = "https://ia.exemplo.com";
  campo.value = valor || "";
  campo.setAttribute("aria-label", "URL da IA");

  const remover = criar("button", "remover-url", "×");
  remover.type = "button";
  remover.setAttribute("aria-label", "Remover URL");
  remover.hidden = container.children.length === 0;
  remover.addEventListener("click", function () {
    if (container.children.length <= 1) return;
    linha.remove();
    atualizarRemocaoUrls();
  });

  linha.appendChild(campo);
  linha.appendChild(remover);
  container.appendChild(linha);
  atualizarRemocaoUrls();
}

function atualizarInterruptorMonitoramento() {
  const ativo = Boolean(estado.monitoramento && estado.monitoramento.monitoramento_ativo);
  $("monitoramento-ativo").checked = ativo;
  $("monitoramento-ativo-texto").textContent = ativo ? "Ativo" : "Desativado";
}

function atualizarEstadoMonitoramento() {
  const geralAtivo = Boolean(
    estado.monitoramento && estado.monitoramento.monitoramento_ativo,
  );
  const ativos = geralAtivo
    ? document.querySelectorAll("#sites-monitorados .site-toggle:checked").length
    : 0;
  atualizarInterruptorMonitoramento();
  definirValorCarregado($("monitoramento-chats-ativas"), String(ativos));
  definirValorCarregado($("monitoramento-chats-total"), String(estado.sites.length));
  const kpis = $("monitoramento-kpis");
  if (kpis) kpis.setAttribute("aria-busy", "false");
}

function desenharSitesMonitorados(disponiveis, ativos) {
  const container = $("sites-monitorados");
  limpar(container);
  const selecionados = new Set(Array.isArray(ativos) ? ativos : []);
  estado.sites = Array.isArray(disponiveis) ? disponiveis.slice() : [];

  if (!estado.sites.length) {
    estadoVazio(
      container,
      "Nenhuma IA cadastrada",
      "Adicione uma IA para que a extensão analise o conteúdo antes do envio.",
    );
    return;
  }

  estado.sites.forEach(function (site) {
    const card = criar("article", "site-card" + (selecionados.has(site.id) ? " site-card-ativo" : ""));

    const topo = criar("div", "site-card-topo");
    const identidade = criar("div", "site-identidade");
    identidade.appendChild(criar("h3", null, site.nome || site.id));
    identidade.appendChild(criar("p", "site-url", urlsDoSite(site).join(" · ")));
    topo.appendChild(identidade);
    card.appendChild(topo);

    const rodape = criar("div", "site-card-rodape");
    const alternativa = criar("label", "interruptor-site");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "site-toggle";
    checkbox.value = site.id;
    checkbox.checked = selecionados.has(site.id);
    checkbox.setAttribute("aria-label", "Ativar " + (site.nome || site.id));
    const textoInterruptor = criar(
      "span",
      "interruptor-site-texto",
      checkbox.checked ? "Ativa" : "Inativa",
    );
    checkbox.addEventListener("change", function () {
      if (
        !checkbox.checked &&
        $("monitoramento-ativo").checked &&
        !document.querySelector("#sites-monitorados .site-toggle:checked")
      ) {
        checkbox.checked = true;
        avisar("Mantenha ao menos uma IA ativa ou pause o monitoramento geral.", "erro");
        return;
      }
      card.classList.toggle("site-card-ativo", checkbox.checked);
      textoInterruptor.textContent = checkbox.checked ? "Ativa" : "Inativa";
      atualizarEstadoMonitoramento();
      // Desativar precisa chegar à extensão sem o atraso do agrupamento de
      // cliques. Ativar continua usando o pequeno debounce para evitar uma
      // sequência de gravações quando o administrador ajusta várias IAs.
      if (!checkbox.checked) {
        clearTimeout(timerPoliticaMonitoramento);
        void salvarPoliticaMonitoramento();
      } else {
        agendarPoliticaMonitoramento();
      }
    });
    alternativa.appendChild(checkbox);
    alternativa.appendChild(criar("span", "interruptor-site-trilho", null));
    alternativa.appendChild(textoInterruptor);
    rodape.appendChild(alternativa);

    const acoes = criar("div", "site-card-acoes");
    const editar = criar("button", "botao pequeno", "Editar");
    editar.type = "button";
    editar.addEventListener("click", function () { abrirSite(site); });
    acoes.appendChild(editar);

    const excluir = criar("button", "botao pequeno perigo botao-icone");
    excluir.type = "button";
    aplicarLixeira(excluir, "Excluir IA monitorada");
    excluir.addEventListener("click", function () { removerSite(site); });
    acoes.appendChild(excluir);
    rodape.appendChild(acoes);
    card.appendChild(rodape);
    container.appendChild(card);
  });
}

async function carregarMonitoramento() {
  if (!$("sites-monitorados").children.length) {
    esqueletoItens($("sites-monitorados"), 3);
  }
  const dados = await api("/api/admin/configuracoes");
  estado.monitoramento = dados;
  desenharSitesMonitorados(dados.sites_disponiveis, dados.sites_ativos);
  atualizarEstadoMonitoramento();
}

function abrirSite(site) {
  $("site-id").value = site ? site.id : "";
  $("site-nome").value = site ? site.nome : "";
  limpar($("site-urls"));
  const urls = site ? urlsDoSite(site) : [""];
  urls.forEach(function (url) {
    adicionarLinhaUrl(url);
  });
  if (!urls.length) adicionarLinhaUrl("");
  $("titulo-site").textContent = site ? "Editar IA" : "Adicionar IA";
  $("dialogo-site").showModal();
  setTimeout(function () { $("site-nome").focus(); }, 30);
}

async function salvarSite(evento) {
  evento.preventDefault();
  const id = $("site-id").value.trim();
  const urls = Array.from(document.querySelectorAll("#site-urls .linha-url input"))
    .map(function (campo) { return campo.value.trim(); })
    .filter(Boolean);
  if (!urls.length) {
    avisar("Informe ao menos uma URL da IA.", "erro");
    return;
  }
  const corpo = JSON.stringify({ nome: $("site-nome").value.trim(), urls: urls });
  try {
    await api(id ? "/api/admin/sites/" + encodeURIComponent(id) : "/api/admin/sites", {
      method: id ? "PUT" : "POST",
      body: corpo,
    });
    $("dialogo-site").close();
    avisar(id ? "IA atualizada." : "IA adicionada.");
    await carregarMonitoramento();
  } catch (erro) {
    tratarErro(erro);
  }
}

function removerSite(site) {
  confirmar(
    "Excluir IA monitorada?",
    "A IA " + site.nome + " sai do catálogo. A extensão deixará de analisar esse domínio.",
    "Excluir IA",
    async function () {
      try {
        await api("/api/admin/sites/" + encodeURIComponent(site.id), { method: "DELETE" });
        avisar("IA excluída.");
        await carregarMonitoramento();
      } catch (erro) {
        tratarErro(erro);
      }
    },
  );
}

let timerPoliticaMonitoramento = null;
let salvandoPoliticaMonitoramento = false;
let politicaMonitoramentoPendente = null;

function politicaMonitoramentoDaTela() {
  return {
    monitoramento_ativo: $("monitoramento-ativo").checked,
    sites_ativos: Array.from(
      document.querySelectorAll("#sites-monitorados .site-toggle:checked"),
    ).map(function (checkbox) {
      return checkbox.value;
    }),
  };
}

function agendarPoliticaMonitoramento() {
  clearTimeout(timerPoliticaMonitoramento);
  timerPoliticaMonitoramento = setTimeout(function () {
    void salvarPoliticaMonitoramento();
  }, 250);
}

async function aplicarPoliticaMonitoramento(politica) {
  const dados = await api("/api/admin/configuracoes", {
    method: "PUT",
    body: JSON.stringify(politica),
  });
  estado.monitoramento = Object.assign({}, estado.monitoramento, {
    monitoramento_ativo: dados.monitoramento_ativo,
    sites_ativos: dados.sites_ativos,
    sites_disponiveis: dados.sites_disponiveis,
  });
  atualizarEstadoMonitoramento();
  avisar("Monitoramento atualizado.");
}

async function salvarPoliticaMonitoramento() {
  const politica = politicaMonitoramentoDaTela();
  if (politica.monitoramento_ativo && !politica.sites_ativos.length) {
    avisar("Selecione ao menos uma IA ou pause o monitoramento.", "erro");
    await carregarMonitoramento();
    return;
  }

  // Uma desativação pode disparar outra antes de a primeira gravação
  // terminar. A fila mantém a ordem e garante que a última escolha da tela
  // seja a política final, sem uma resposta antiga sobrescrever a nova.
  politicaMonitoramentoPendente = politica;
  if (salvandoPoliticaMonitoramento) return;
  salvandoPoliticaMonitoramento = true;
  try {
    while (politicaMonitoramentoPendente) {
      const atual = politicaMonitoramentoPendente;
      politicaMonitoramentoPendente = null;
      try {
        await aplicarPoliticaMonitoramento(atual);
      } catch (erro) {
        tratarErro(erro);
        await carregarMonitoramento();
        break;
      }
    }
  } finally {
    salvandoPoliticaMonitoramento = false;
  }
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

function ligarEventos() {
  document.querySelectorAll("[data-ir]").forEach(function (botao) {
    botao.addEventListener("click", function () {
      irPara(botao.dataset.ir).catch(tratarErro);
    });
  });

  document.querySelectorAll("[data-tema-opcao]").forEach(function (opcao) {
    opcao.addEventListener("click", function () {
      definirTema(opcao.dataset.temaOpcao);
    });
  });

  document.querySelectorAll("[data-periodo]").forEach(function (botao) {
    botao.addEventListener("click", function () {
      const periodo = Number(botao.dataset.periodo);
      if (![7, 14, 30, 90].includes(periodo)) return;
      estado.periodoGrafico = periodo;
      document.querySelectorAll("[data-periodo]").forEach(function (outro) {
        outro.classList.toggle("ativo", outro === botao);
      });
      carregarResumo().catch(tratarErro);
    });
  });

  $("atualizar-resumo").addEventListener("click", function () {
    const botao = $("atualizar-resumo");
    marcarBotaoCarregando(botao, true);
    carregarResumo()
      .catch(tratarErro)
      .finally(function () {
        marcarBotaoCarregando(botao, false);
      });
  });

  // Enquanto o valor muda, a tabela de departamentos acompanha na hora; o
  // botão Aplicar continua sendo o que persiste a tolerância no servidor.
  let temporizadorLimiar = null;
  $("limiar").addEventListener("input", function () {
    const campo = $("limiar");
    clearTimeout(temporizadorLimiar);
    temporizadorLimiar = setTimeout(function () {
      aplicarToleranciaAoVivo(campo.value);
    }, 90);
  });

  $("form-limiar").addEventListener("submit", async function (evento) {
    evento.preventDefault();
    const limiar = Number($("limiar").value);
    try {
      await api("/api/admin/configuracoes", {
        method: "PUT",
        body: JSON.stringify({ limiar_gargalo: limiar }),
      });
      avisar("Tolerância atualizada.");
      await carregarResumo();
    } catch (erro) {
      tratarErro(erro);
    }
  });

  $("monitoramento-ativo").addEventListener("change", function () {
    const checkbox = $("monitoramento-ativo");
    if (
      checkbox.checked &&
      !document.querySelector("#sites-monitorados .site-toggle:checked")
    ) {
      checkbox.checked = false;
      atualizarInterruptorMonitoramento();
      avisar("Ative ao menos uma IA para retomar o monitoramento.", "erro");
      return;
    }
    if (estado.monitoramento) {
      estado.monitoramento.monitoramento_ativo = checkbox.checked;
    }
    atualizarEstadoMonitoramento();
    agendarPoliticaMonitoramento();
  });

  $("adicionar-chat").addEventListener("click", function () { abrirSite(null); });
  $("adicionar-url").addEventListener("click", function () {
    adicionarLinhaUrl("");
    const campos = document.querySelectorAll("#site-urls .linha-url input");
    const ultimo = campos[campos.length - 1];
    if (ultimo) ultimo.focus();
  });
  $("form-site").addEventListener("submit", salvarSite);

  $("nova-regra").addEventListener("click", function () { abrirRegra(null); });
  $("form-regra").addEventListener("submit", salvarRegra);
  $("testar-regra").addEventListener("click", testarRegra);
  $("busca-regras").addEventListener("input", renderizarRegras);
  $("filtro-categoria-regras").addEventListener("change", renderizarRegras);
  $("filtro-status-regras").addEventListener("change", renderizarRegras);

  $("nova-area").addEventListener("click", function () { abrirArea(null); });
  $("form-area").addEventListener("submit", salvarArea);

  $("form-filtros").addEventListener("submit", function (evento) {
    evento.preventDefault();
    carregarAlertas(1).catch(tratarErro);
  });

  $("limpar-filtros").addEventListener("click", function () {
    $("filtro-de").value = "";
    $("filtro-ate").value = "";
    $("filtro-departamento").value = "todos";
    $("filtro-nivel").value = "todos";
    carregarAlertas(1).catch(tratarErro);
  });

  $("pagina-anterior").addEventListener("click", function () {
    if (estado.pagina > 1) carregarAlertas(estado.pagina - 1).catch(tratarErro);
  });

  $("pagina-proxima").addEventListener("click", function () {
    if (estado.pagina < estado.totalPaginas) {
      carregarAlertas(estado.pagina + 1).catch(tratarErro);
    }
  });

  document.querySelectorAll(".exportar-opcoes a").forEach(function (link) {
    link.addEventListener("click", function () {
      const menu = link.closest("details");
      if (menu) menu.open = false;
    });
  });

  // O menu de exportação é um <details>: fecha ao clicar em qualquer outra
  // parte da tela, e não só ao escolher uma das opções.
  document.addEventListener("click", function (evento) {
    document.querySelectorAll(".exportar-menu[open]").forEach(function (menu) {
      if (!menu.contains(evento.target)) menu.open = false;
    });
  });

  // No modo demonstração esses controles existem, mas ficam ocultos: nada
  // sem fio com o sistema real é oferecido ao visitante.
  if ($("copiar-token")) {
    $("copiar-token").addEventListener("click", function () {
      void copiarToken();
    });
  }

  if ($("renovar-token")) {
    $("renovar-token").addEventListener("click", function () {
      void confirmarRenovacaoToken();
    });
  }

  $("atualizar-dispositivos").addEventListener("click", function () {
    const botao = $("atualizar-dispositivos");
    marcarBotaoCarregando(botao, true);
    carregarDispositivos()
      .catch(tratarErro)
      .finally(function () {
        marcarBotaoCarregando(botao, false);
      });
  });

  $("atualizar-atividades").addEventListener("click", function () {
    carregarAtividades(estado.paginaAtividades).catch(tratarErro);
  });

  const botaoLimparAtividades = $("limpar-atividades");
  if (botaoLimparAtividades) {
    botaoLimparAtividades.addEventListener("click", function () {
      confirmar(
        "Excluir todo o histórico de atividades?",
        "Todos os registros de auditoria administrativa serão apagados. Esta ação não pode ser desfeita.",
        "Excluir histórico",
        async function () {
          try {
            const resposta = await api("/api/admin/atividades", { method: "DELETE" });
            const removidos = Number(resposta.removidos) || 0;
            avisar(
              removidos === 0
                ? "O histórico de atividades já estava vazio."
                : plural(removidos, "atividade excluída", "atividades excluídas") +
                    " definitivamente.",
            );
            await carregarAtividades(1);
          } catch (erro) {
            tratarErro(erro);
          }
        },
      );
    });
  }

  $("atividades-pagina-anterior").addEventListener("click", function () {
    if (estado.paginaAtividades > 1) {
      carregarAtividades(estado.paginaAtividades - 1).catch(tratarErro);
    }
  });

  $("atividades-pagina-proxima").addEventListener("click", function () {
    if (estado.paginaAtividades < estado.totalPaginasAtividades) {
      carregarAtividades(estado.paginaAtividades + 1).catch(tratarErro);
    }
  });

  $("novo-admin").addEventListener("click", function () { abrirAdmin(null); });
  $("form-admin").addEventListener("submit", salvarAdmin);

  // Exclusão por período: o botão abre o diálogo, as datas consultam a
  // contagem e só então o botão de excluir é habilitado. Nada é apagado antes
  // de o administrador ver o período e a quantidade afetada.
  // A contagem fica guardada com as datas que a produziram: a confirmação
  // final só usa um número que corresponde exatamente ao período na tela.
  let contagemPeriodo = { de: "", ate: "", total: 0 };

  function dataDoPeriodo(iso) {
    const partes = String(iso).split("-");
    return partes.length === 3 ? partes[2] + "/" + partes[1] + "/" + partes[0] : iso;
  }

  const abrirPeriodo = $("limpar-periodo");
  if (abrirPeriodo) {
    abrirPeriodo.addEventListener("click", function () {
      $("periodo-de").value = "";
      $("periodo-ate").value = "";
      $("periodo-contagem").textContent = "";
      $("periodo-confirmar").disabled = true;
      contagemPeriodo = { de: "", ate: "", total: 0 };
      $("dialogo-periodo").showModal();
      $("periodo-de").focus();
    });
  }

  async function atualizarContagemPeriodo() {
    const de = $("periodo-de").value;
    const ate = $("periodo-ate").value;
    const contagem = $("periodo-contagem");
    const confirmar = $("periodo-confirmar");
    contagemPeriodo = { de: de, ate: ate, total: 0 };
    if (!de || !ate) {
      contagem.textContent = "";
      confirmar.disabled = true;
      return;
    }
    if (de > ate) {
      contagem.textContent = "A data inicial não pode ser posterior à data final.";
      confirmar.disabled = true;
      return;
    }
    if (ate > hojeLocalISO() || de > hojeLocalISO()) {
      contagem.textContent = "A data final não pode ser posterior a hoje.";
      confirmar.disabled = true;
      return;
    }
    contagem.textContent = "Contando alertas do período…";
    confirmar.disabled = true;
    try {
      const resposta = await api(
        "/api/admin/alertas/contagem?de=" +
          encodeURIComponent(de) +
          "&ate=" +
          encodeURIComponent(ate),
      );
      const total = Number(resposta.total) || 0;
      // Uma resposta antiga não pode habilitar a exclusão de outro período.
      if ($("periodo-de").value !== de || $("periodo-ate").value !== ate) return;
      contagemPeriodo = { de: de, ate: ate, total: total };
      contagem.textContent =
        total === 0
          ? "Nenhum alerta encontrado nesse período. Nada será excluído."
          : plural(total, "alerta será excluído", "alertas serão excluídos") + ".";
      confirmar.disabled = total === 0;
    } catch (erro) {
      contagem.textContent = "Não foi possível contar os alertas do período.";
      confirmar.disabled = true;
      tratarErro(erro);
    }
  }

  ["periodo-de", "periodo-ate"].forEach(function (id) {
    const campo = $(id);
    if (campo) {
      campo.addEventListener("change", atualizarContagemPeriodo);
      campo.addEventListener("input", atualizarContagemPeriodo);
    }
  });

  $("form-periodo").addEventListener("submit", async function (evento) {
    evento.preventDefault();
    const de = $("periodo-de").value;
    const ate = $("periodo-ate").value;
    if (!de || !ate) {
      avisar("Informe as duas datas do período.");
      return;
    }
    if (de > ate) {
      avisar("A data inicial não pode ser posterior à data final.");
      return;
    }
    if (ate > hojeLocalISO() || de > hojeLocalISO()) {
      avisar("A data final não pode ser posterior a hoje.");
      return;
    }
    if ($("periodo-confirmar").disabled) return;

    // Confirmação final: o período e a quantidade voltam à tela antes de
    // qualquer exclusão definitiva.
    if (contagemPeriodo.de !== de || contagemPeriodo.ate !== ate) {
      await atualizarContagemPeriodo();
      if ($("periodo-confirmar").disabled) return;
      if (contagemPeriodo.de !== de || contagemPeriodo.ate !== ate) return;
    }
    const total = contagemPeriodo.total;
    confirmar(
      "Excluir alertas do período?",
      plural(total, "alerta", "alertas") +
        " entre " +
        dataDoPeriodo(de) +
        " e " +
        dataDoPeriodo(ate) +
        (total === 1 ? " será excluído" : " serão excluídos") +
        " definitivamente. Esta ação não pode ser desfeita.",
      "Excluir alertas",
      async function () {
        try {
          const resposta = await api("/api/admin/alertas/limpar-periodo", {
            method: "POST",
            body: JSON.stringify({ de: de, ate: ate }),
          });
          $("dialogo-periodo").close();
          avisar(
            resposta.removidos === 0
              ? "Nenhum alerta encontrado no período."
              : plural(resposta.removidos, "alerta excluído", "alertas excluídos") + ".",
          );
          await carregarAlertas(1);
          // Os indicadores da Visão geral também refletem a exclusão.
          estado.resumoCarregado = false;
          estado.resumoAssinatura = "";
          await carregarResumo();
        } catch (erro) {
          tratarErro(erro);
        }
      },
    );
  });

  const limparTudo = $("limpar-tudo");
  if (limparTudo) limparTudo.addEventListener("click", function () {
    confirmar(
      "Excluir todos os alertas?",
      "Toda a base de auditoria será apagada, inclusive os itens detectados. Esta ação não pode ser desfeita.",
      "Excluir todos os alertas",
      async function () {
        try {
          const resposta = await api("/api/admin/alertas", { method: "DELETE" });
          avisar(
            plural(resposta.removidos, "alerta excluído", "alertas excluídos") +
              " definitivamente.",
          );
          await carregarAlertas(1);
        } catch (erro) {
          tratarErro(erro);
        }
      },
    );
  });

  $("confirmar-cancelar").addEventListener("click", function () {
    acaoConfirmada = null;
    $("dialogo-confirmar").close();
  });

  $("confirmar-ok").addEventListener("click", function () {
    const acao = acaoConfirmada;
    acaoConfirmada = null;
    $("dialogo-confirmar").close();
    if (acao) acao();
  });

  $("detalhe-excluir").addEventListener("click", function () {
    if (!estado.alertaAtual) return;
    const id = estado.alertaAtual.id;
    confirmar(
      "Excluir alerta?",
      "O registro e suas categorias identificadas serão excluídos da auditoria.",
      "Excluir alerta",
      async function () {
        try {
          await api("/api/admin/alertas/" + id, { method: "DELETE" });
          $("dialogo-alerta").close();
          estado.alertaAtual = null;
          avisar("Alerta excluído.");
          await carregarAlertas(estado.pagina);
        } catch (erro) {
          tratarErro(erro);
        }
      },
    );
  });

  const INFORMACOES_ABAS = {
    visao:
      "Resume o que os alertas do período mostram: quantos foram gerados, em quais níveis de risco, quais departamentos concentram o risco, quais categorias foram identificadas e qual foi o comportamento dos colaboradores após o aviso. É também nesta tela que se define a tolerância usada para classificar departamentos na tabela de comportamento.",
    cancelamentos:
      "Este indicador apresenta a proporção de cancelamentos após alertas de risco médio e alto. O percentual é calculado dividindo o número de cancelamentos pelo total de alertas desses níveis com decisão registrada, multiplicado por 100. O resultado consolidado considera a quantidade de registros de cada nível, e não a média simples dos percentuais. O cancelamento indica que o envio não foi realizado após o alerta, mas não comprova, isoladamente, que um vazamento teria ocorrido.",
    mapa:
      "Cada célula conta os alertas do departamento naquele nível de risco. A cor identifica o nível e a intensidade cresce com a quantidade, para comparar as células de relance. A coluna Total soma os alertas do departamento.",
    tendencia:
      "Envios após o aviso, por semana: mostra se o aviso muda o comportamento ao longo do tempo. Cada ponto é uma semana com alertas; semanas sem registros ficam como lacuna, sem taxa. Tendência da taxa de envio: comparação entre o período atual e o anterior.",
    tolerancia:
      "Percentual de alertas de risco alto a partir do qual um departamento é marcado como crítico. Vale para departamentos com ao menos 3 alertas; abaixo disso, ficam em observação.",
    alertas:
      "Registra cada aviso exibido nas extensões, com a IA usada, o departamento, o colaborador, a origem (texto, imagem ou PDF), o nível de risco, as categorias identificadas e a decisão de enviar ou cancelar. O conteúdo da conversa não é guardado. Os registros podem ser filtrados por data, departamento e nível, exportados em CSV ou PDF e mantidos pelo período de retenção definido aqui.",
    regras:
      "Reúne as regras que a extensão usa para identificar dados sensíveis. As regras são globais: valem para todos os colaboradores, independentemente do departamento. Cada regra tem uma categoria de informação, um nível de risco (baixo, médio ou alto) e um padrão de busca, que pode ser uma palavra-chave ou uma expressão regular. As regras podem ser criadas, editadas, ativadas, desativadas e excluídas, e as mudanças chegam às extensões automaticamente.",
    areas:
      "Lista os departamentos da empresa. O painel é a fonte oficial da lista: o que é criado, renomeado ou excluído aqui chega às Opções da extensão na próxima sincronização. O departamento identifica onde cada colaborador trabalha, já que ele escolhe a área na extensão, e permite comparar risco e letramento entre as áreas. As regras não pertencem a departamentos. Ao excluir, os alertas anteriores mantêm o nome do departamento como registro histórico.",
    mensagens:
      "Define os textos que o colaborador lê no aviso exibido antes do envio, com uma mensagem para cada situação: risco baixo, quando há detecções de baixo risco; sem detecções, quando nada sensível é encontrado e o aviso exibe o selo de verificação; risco médio; e risco alto. Como o nível e as categorias identificadas já aparecem no próprio aviso, as mensagens trazem apenas a orientação, com limite de caracteres para manter o aviso curto. As alterações chegam às extensões automaticamente.",
    monitoramento:
      "Define como as extensões se comportam em toda a empresa: se o monitoramento está ativo e quais IAs são acompanhadas. O estado exibido reflete a política real do servidor e o contato dos dispositivos; a ausência de alertas no período não é usada como prova de que o monitoramento esteja funcionando. O monitoramento geral e os interruptores de cada IA são salvos automaticamente. A lista mostra colaborador, departamento, alertas emitidos e status: Ativo (contato recente e código atual), Desatualizada (contato recente, mas com código antigo), Sem sinal (sem contato há mais de 24 horas; inclui computador desligado, sem rede ou extensão desativada/removida sem aviso) e Removida (desconectada pelo painel; fica visível por 30 dias). Aqui ficam ainda o código de conexão e o download da extensão.",
    efetividade: function () {
      return (
        "A taxa considera os alertas em que o colaborador escolheu enviar, divididos pelo total de alertas do departamento. A situação usa a tolerância de risco alto e só classifica departamentos com pelo menos 3 alertas. Departamentos que ultrapassaram a tolerância permitem identificar rapidamente onde a taxa de envio após alerta supera o limite estabelecido. " +
        plural(estado.gargalos || 0, "departamento crítico", "departamentos críticos") +
        " nesta seleção."
      );
    },
    administradores:
      "Gerencia as contas que acessam o painel. O superadmin, primeiro administrador criado, não pode ser excluído e é o único que cria e exclui outras contas. As demais contas usam o painel e podem trocar a própria senha. O histórico de atividades mostra quem fez cada alteração, com navegação por páginas; apenas o superadmin pode apagar todo esse histórico.",
    codigo:
      "Conecta a extensão ao painel e autoriza o envio de alertas ao painel.",
  };

  document.querySelectorAll(".info-aba").forEach(function (botao) {
    botao.setAttribute("aria-haspopup", "dialog");
    botao.setAttribute("aria-controls", "popover-info");
    botao.setAttribute("aria-expanded", "false");
    botao.addEventListener("click", function (evento) {
      evento.stopPropagation();
      const titulo = botao.getAttribute("aria-label").replace("Sobre ", "");
      const conteudo = INFORMACOES_ABAS[botao.dataset.info];
      abrirPopoverInfo(
        botao,
        titulo,
        typeof conteudo === "function" ? conteudo() : conteudo || "",
      );
    });
  });

  document.addEventListener("click", function (evento) {
    const popover = $("popover-info");
    if (!popover || popover.hidden) return;
    if (!popover.contains(evento.target) && !evento.target.closest(".info-aba")) {
      fecharPopoverInfo();
    }
  });

  document.addEventListener("keydown", function (evento) {
    if (evento.key === "Escape") fecharPopoverInfo();
  });

  // O pop-up acompanha o botão na rolagem (da página e de contêineres
  // internos) e no redimensionamento; sai de cena quando o botão desaparece.
  document.addEventListener("scroll", agendarPosicaoPopover, true);
  window.addEventListener("resize", agendarPosicaoPopover);

  document.querySelectorAll("[data-fecha]").forEach(function (botao) {
    botao.addEventListener("click", function () {
      const dialogo = $(botao.dataset.fecha);
      if (dialogo) dialogo.close();
    });
  });

  document.querySelectorAll(".dialogo").forEach(function (dialogo) {
    dialogo.addEventListener("click", function (evento) {
      if (evento.target === dialogo) dialogo.close();
    });
  });
}

/**
 * Atualização automática: um alerta registrado pela extensão aparece no painel
 * em poucos segundos, sem precisar recarregar a página. Fica parada quando a
 * aba está escondida e não mexe nas seções de cadastro.
 */
const INTERVALO_ATUALIZACAO = 15000;

function iniciarAtualizacaoAutomatica() {
  window.setInterval(function () {
    if (document.hidden) return;
    if (document.querySelector("dialog[open]")) return;
    if (estado.secao === "visao") {
      carregarResumo().catch(function () {
        /* erro já aparece no toast da próxima ação */
      });
    } else if (estado.secao === "alertas") {
      carregarAlertas(estado.pagina).catch(function () {
        /* mantém a lista atual se a rede falhar */
      });
    } else if (estado.secao === "monitoramento") {
      carregarDispositivos().catch(function () {
        /* mantém os dispositivos atuais se a rede falhar */
      });
    }
  }, INTERVALO_ATUALIZACAO);
}

document.addEventListener("DOMContentLoaded", function () {
  prepararCarregamento();
  limitarDatasAoHoje();
  atualizarRotuloTema();
  ligarEventos();
  Promise.resolve(irPara("visao"))
    .catch(tratarErro)
    .finally(liberarCarregamento);
  iniciarAtualizacaoAutomatica();
});
