/**
 * Sentinela — motor de detecção local (JavaScript puro, sem dependências).
 *
 * Executado dentro do content script. Recebe o texto digitado e devolve apenas
 * metadados (tipo, área, risco e contagem). O texto nunca é transmitido.
 *
 * Expõe globalThis.PainelDetectores e também module.exports quando rodando em
 * Node (usado pelos testes automatizados).
 */
(function () {
  "use strict";

  /** Normaliza texto para comparação de palavras-chave. */
  function normalizar(texto) {
    return String(texto)
      .normalize("NFKC")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  /**
   * Prepara texto de PDF/OCR para a análise local.
   *
   * Corrige apenas variações de formatação (espaços não separáveis, tabulações,
   * hifenização de quebra de linha e palavras partidas entre linhas). O
   * conteúdo original enviado pelo colaborador não é alterado nem transmitido.
   * Campos rotulados ("chave=valor") não são unidos, para não misturar dados.
   */
  function normalizarParaAnalise(texto) {
    var t = String(texto == null ? "" : texto).normalize("NFKC");
    t = t.replace(/\r\n?/g, "\n");
    t = t.replace(/[\u00A0\u2007\u202F]/g, " ");
    t = t.replace(/[\u200B-\u200D\uFEFF]/g, "");
    t = t.replace(/[\u2018\u2019\u201B\u2032]/g, "'");
    t = t.replace(/[\u201C\u201D\u2033]/g, '"');
    t = t.replace(/[\u2010-\u2015\u2212]/g, "-");
    t = t.replace(/[ \t\f\v]+/g, " ");

    var linhas = t.split("\n");
    var saida = [];
    for (var i = 0; i < linhas.length; i++) {
      var atual = linhas[i];
      if (!saida.length) {
        saida.push(atual);
        continue;
      }
      var anterior = saida[saida.length - 1].replace(/\s+$/, "");
      var seguinte = atual.replace(/^\s+/, "");
      var anteriorEhCampo =
        /[:=]$/.test(anterior) || /^[^\n]{1,40}[:=]/.test(anterior.trim());
      var seguinteEhCampo = /^[^\n]{1,40}[:=]/.test(seguinte);
      var podeUnir = !anteriorEhCampo && !seguinteEhCampo;

      // Só desfaz hifenização de palavra ("banca-\nria"); sequências de
      // traços (cabeçalhos, separadores) são preservadas.
      if (podeUnir && /[A-Za-z\u00C0-\u017F]-$/.test(anterior) && /^[A-Za-z\u00C0-\u017F]/.test(seguinte)) {
        saida[saida.length - 1] = anterior.slice(0, -1) + seguinte;
      } else if (
        podeUnir &&
        /[A-Za-z\u00C0-\u017F]$/.test(anterior) &&
        /^[A-Za-z\u00C0-\u017F]/.test(seguinte)
      ) {
        saida[saida.length - 1] = anterior + " " + seguinte;
      } else {
        saida.push(atual);
      }
    }

    return saida.join("\n");
  }

  function escaparRegex(texto) {
    return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function apenasDigitos(texto) {
    return String(texto).replace(/\D+/g, "");
  }

  /** CPF: valida os dois dígitos verificadores. */
  function validarCPF(valor) {
    var digitos = apenasDigitos(valor);
    if (digitos.length !== 11) return false;
    if (/^(\d)\1{10}$/.test(digitos)) return false;

    function calcularDigito(base, pesoInicial) {
      var soma = 0;
      for (var i = 0; i < base.length; i++) {
        soma += Number(base[i]) * (pesoInicial - i);
      }
      var resto = (soma * 10) % 11;
      return resto === 10 ? 0 : resto;
    }

    var primeiro = calcularDigito(digitos.slice(0, 9), 10);
    var segundo = calcularDigito(digitos.slice(0, 10), 11);
    return primeiro === Number(digitos[9]) && segundo === Number(digitos[10]);
  }

  /** CNPJ: valida os dois dígitos verificadores. */
  function validarCNPJ(valor) {
    var digitos = apenasDigitos(valor);
    if (digitos.length !== 14) return false;
    if (/^(\d)\1{13}$/.test(digitos)) return false;

    function calcular(base, pesos) {
      var soma = 0;
      for (var i = 0; i < base.length; i++) soma += Number(base[i]) * pesos[i];
      var resto = soma % 11;
      return resto < 2 ? 0 : 11 - resto;
    }

    var primeiro = calcular(digitos.slice(0, 12), [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    var segundo = calcular(digitos.slice(0, 13), [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
    return primeiro === Number(digitos[12]) && segundo === Number(digitos[13]);
  }

  /** Cartões: algoritmo de Luhn. */
  function validarLuhn(valor) {
    var digitos = apenasDigitos(valor);
    if (digitos.length < 13 || digitos.length > 19) return false;
    if (/^(\d)\1+$/.test(digitos)) return false;

    var soma = 0;
    var dobrar = false;
    for (var i = digitos.length - 1; i >= 0; i--) {
      var digito = Number(digitos[i]);
      if (dobrar) {
        digito *= 2;
        if (digito > 9) digito -= 9;
      }
      soma += digito;
      dobrar = !dobrar;
    }
    return soma % 10 === 0;
  }

  function pareceSegredoAltaEntropia(valor) {
    if (valor.length < 16) return false;
    var temLetra = /[a-z]/i.test(valor);
    var temNumero = /\d/.test(valor);
    var simbolos = new Set(valor).size;
    return temLetra && temNumero && simbolos >= 10;
  }

  function contarOcorrencias(texto, regex) {
    var total = 0;
    var flags = regex.flags.indexOf("g") >= 0 ? regex.flags : regex.flags + "g";
    var seguro = new RegExp(regex.source, flags);
    var achado;
    while ((achado = seguro.exec(texto)) !== null && total < 50) {
      total += 1;
      if (achado.index === seguro.lastIndex) seguro.lastIndex += 1;
    }
    return total;
  }

  // -------------------------------------------------------------------------
  // Refinamento contextual determinístico
  // -------------------------------------------------------------------------
  // A regra editável só consegue guardar um padrão. Para reduzir falsos
  // positivos sem mudar o cadastro, o motor aplica verificações por nome de
  // regra (mesmo mecanismo já usado para CPF/CNPJ). Se o administrador trocar
  // as palavras-chave, termos desconhecidos continuam valendo como antes.

  /**
   * Limites da frase em torno de uma ocorrência.
   *
   * A janela não atravessa ponto final, exclamação, interrogação nem quebra de
   * linha (salvo quando a linha é um rótulo curto terminado em ":" ou "=",
   * caso em que o valor está no campo seguinte). Assim, duas frases próximas
   * sobre assuntos diferentes não se contaminam.
   */
  function limitesDaFrase(texto, indice, raio) {
    var minimo = Math.max(0, indice - raio);
    var maximo = Math.min(texto.length, indice + raio);
    var inicio = indice;
    while (inicio > minimo) {
      var anterior = texto.charAt(inicio - 1);
      if (anterior === "\n") break;
      if (/[.!?]/.test(anterior) && /\s/.test(texto.charAt(inicio) || " ")) break;
      inicio -= 1;
    }

    var fim = indice;
    while (fim < maximo) {
      var atual = texto.charAt(fim);
      if (atual === "\n") break;
      if (/[.!?]/.test(atual) && (fim + 1 >= texto.length || /\s/.test(texto.charAt(fim + 1)))) {
        fim += 1;
        break;
      }
      fim += 1;
    }

    // Rótulo de campo ("Conta bancária:") continua na linha seguinte.
    var linhaInicio = texto.lastIndexOf("\n", indice - 1) + 1;
    var linhaFim = texto.indexOf("\n", indice);
    if (linhaFim < 0) linhaFim = texto.length;
    if (/[:=]\s*$/.test(texto.slice(linhaInicio, linhaFim))) {
      var proxima = texto.indexOf("\n", linhaFim + 1);
      if (proxima < 0) proxima = texto.length;
      fim = Math.max(fim, Math.min(maximo, proxima));
    }

    return [inicio, fim];
  }

  /** Recorta o contexto imediato respeitando frases e campos. */
  function recorte(texto, indice, raio) {
    var limites = limitesDaFrase(texto, indice, raio || 160);
    return texto.slice(limites[0], limites[1]);
  }

  /** Testa se algum dos padrões aparece perto da ocorrência. */
  function perto(texto, indice, padroes, raio) {
    var trecho = recorte(texto, indice, raio || 160);
    for (var i = 0; i < padroes.length; i++) {
      padroes[i].lastIndex = 0;
      if (padroes[i].test(trecho)) return true;
    }
    return false;
  }

  // Perguntas de definição ("o que é...", "explique...") não são exposição
  // de dado interno. A supressão só vale para regras de palavra-chave cujo
  // rótulo é genérico e quando a mesma frase não traz valor, posse ou envio.
  var CONTEXTO_CONCEITUAL =
    /\b(?:o que (?:e|eh|significa|sao)|como (?:funciona|declarar|preencher|informar|calcular|definir|montar|fazer|criar|elaborar|nomear)|explique|explicar|defina|definir|conceito de|quais (?:sao )?(?:os )?(?:tipos|exemplos)|what is|what are|explain|definition of|meaning of)\b/;

  var SINAL_CONCRETO =
    /\d|@|r\$|us\$|\b(?:meu|minha|meus|minhas|nosso|nossa|nossos|nossas|dele|dela)\b|\b(?:segue|envie|enviei|anexe|anexei|manda|mande|confira|valide)\b|\b(?:do|da)\s+(?:colaborador|colaboradora|funcionario|funcionaria|empresa|cliente|fornecedor|time|equipe|projeto|diretoria|rh|conselho)\b|\b(?:on file|in the file|no cadastro|no sistema|na ficha)\b/;

  function contextoConceitual(texto, indice, termo) {
    var trecho = recorte(texto, indice, 240);
    // O próprio rótulo da regra não conta como sinal concreto.
    var semRotulo = termo
      ? trecho.replace(new RegExp(escaparRegex(termo), "g"), " ")
      : trecho;
    return CONTEXTO_CONCEITUAL.test(trecho) && !SINAL_CONCRETO.test(semRotulo);
  }

  /** Regras cujo rótulo também aparece em perguntas conceituais. */
  var REGRAS_CONCEITUAIS = mapaDeTermos([
    "Nome do colaborador",
    "Cargo ou função",
    "Salário",
    "Data de nascimento",
    "Endereço residencial",
    "Nome de conta ou departamento",
    "Orçamento interno",
    "Dados bancários da empresa",
    "Nota fiscal ou pedido",
    "Nome de software",
    "Mensagem de erro genérica",
    "Código-fonte interno",
    "Documento confidencial",
    "Dados de clientes",
    "Relatório de vulnerabilidade",
    "Arquivo de ambiente",
    "Nome de fornecedor",
    "Número de contrato",
    "Valor de contrato",
    "Cláusulas contratuais",
    "Processo judicial",
    "Nome de projeto interno",
    "Cronograma de projeto",
    "Produto não lançado",
    "Estratégia de negócio",
    "Precificação ou proposta",
    "Dados de saúde",
    "Avaliação de desempenho",
    "Acesso remoto ou VPN",
    "Dados bancários",
    "Documento de identidade",
  ]);

  /** Normaliza a lista de termos de uma regra em um mapa de consulta. */
  function mapaDeTermos(termos) {
    var resultado = {};
    for (var i = 0; i < termos.length; i++) {
      resultado[normalizar(termos[i]).trim()] = true;
    }
    return resultado;
  }

  /**
   * Cria um refinador: termos fortes seguem valendo; os termos frágeis só
   * valem quando há evidência complementar por perto.
   */
  function refinarComEvidencia(termosFragos, evidencias, raio) {
    var fragos = mapaDeTermos(termosFragos);
    return function (termo, texto, indice) {
      if (!fragos[termo]) return true;
      return perto(texto, indice, evidencias, raio);
    };
  }

  function valorLimpo(valor) {
    return String(valor || "")
      .replace(/^[\s"'`]+/, "")
      .replace(/[\s"'`,;.]+$/, "");
  }

  /** Descarta valores que são claramente modelos, não segredos. */
  function parecePlaceholder(valor) {
    var limpo = valorLimpo(valor);
    if (!limpo) return true;
    if (/[<>{}\[\]]/.test(limpo)) return true;
    if (/^(?:x{3,}|\*{3,}|\.{3,}|-{3,}|_{3,})$/i.test(limpo)) return true;
    if (
      /(?:^|[_.-])(?:sua|seu|your|minha|meu|example|exemplo|placeholder|troque|altere|aqui|here|changeme)(?:$|[_.\d-])/i.test(
        limpo,
      )
    ) {
      return true;
    }
    return /^(?:senha|password|passwd|secret|segredo|token|chave|credencial|credential|valor|value)$/i.test(
      limpo,
    );
  }

  // Símbolos ASCII: acentos não contam como sinal de senha forte.
  var SIMBOLO_ASCII = /[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?~`]/;

  /** Um valor só conta como credencial se parecer um segredo, não uma palavra. */
  function valorDeCredencial(valor) {
    var limpo = valorLimpo(valor);
    if (limpo.length < 3) return false;
    if (parecePlaceholder(limpo)) return false;
    if (!/[A-Za-z0-9]/.test(limpo)) return false;
    if (/\d/.test(limpo)) return true;
    if (SIMBOLO_ASCII.test(limpo)) return true;
    return limpo.length >= 8 && /[A-Z]/.test(limpo) && /[a-z]/.test(limpo);
  }

  function valorAposRotulo(valor) {
    var partes = String(valor || "").split(/[:=]/);
    return valorLimpo(partes.length > 1 ? partes.slice(1).join("=") : partes[0]);
  }

  function valorDeToken(valor) {
    var limpo = valorLimpo(valorAposRotulo(valor)).replace(/^["']|["']$/g, "");
    if (limpo.length < 8) return false;
    if (parecePlaceholder(limpo)) return false;
    if (/[<>{}\[\]]/.test(limpo)) return false;
    if (/(?:example|exemplo|xxxx|1234567890)/i.test(limpo)) return false;
    return /[A-Za-z]/.test(limpo) && (/\d/.test(limpo) || SIMBOLO_ASCII.test(limpo));
  }

  function stringDeConexaoRelevante(valor) {
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(valor)) return false;
    var resto = String(valor).split("://")[1] || "";
    var temCredenciais = resto.indexOf("@") >= 0;
    if (!temCredenciais && /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(?::|\/|$)/i.test(resto)) {
      return false;
    }
    if (/^(?:example|exemplo|teste|test)\.(?:com|org|net|br)(?::|\/|$)/i.test(resto)) return false;
    if (/@(?:example|exemplo|teste|test)\.(?:com|org|net|br)\b/i.test(resto)) return false;
    if (/(?:usuario|user|admin):(?:senha|password|pass|secret)@/i.test(resto)) return false;
    return true;
  }

  function urlComTokenRelevante(valor) {
    var achado = String(valor).match(
      /[?&](?:token|access_token|signature|X-Amz-Signature|sig|key)=([^\s&]+)/i,
    );
    return Boolean(achado) && valorDeToken(achado[1]);
  }

  function credencialUrlRelevante(valor) {
    if (/@(?:example|exemplo|teste|test)\./i.test(valor)) return false;
    var achado = String(valor).match(/^([a-z0-9._%-]+):([^@\/]{4,})@/i);
    if (!achado) return false;
    var usuario = achado[1];
    var senha = achado[2];
    if (
      /^(?:usuario|user|admin|login|username|nome)$/i.test(usuario) &&
      /^(?:senha|password|pass|secret|segredo)$/i.test(senha)
    ) {
      return false;
    }
    return valorDeCredencial(senha) || senha.length >= 8;
  }

  /** Evidências de que um dado bancário real acompanha a menção. */
  var EVIDENCIA_BANCARIA = [
    /\bag(?:encia)?\.?\s*[:.]?\s*\d{2,6}\b/,
    /\bconta(?:\s+(?:corrente|salario|poupanca))?(?:\s+(?:da|do|de)\s+[a-z]+)?\s*(?:e|eh|:|n[oº°.]?)?\s*\d{2,}[-.]?\d{0,2}\b/,
    /\bconta(?:\s+(?:corrente|salario|poupanca))?\.?\s*(?:n[oº°.]?\s*)?\d{2,}[-.]?\d{0,2}\b/,
    /\biban\s*[:.]?\s*[a-z]{2}\d{2}(?:\s?[a-z0-9]){10,30}\b/,
    /\b(?:chave\s+)?pix\s*(?:e|eh|:|=|\.)?\s*(?:[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|\+?55?\s?\(?\d{2}\)?\s?\d{4,5}-?\d{4}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/,
    /\b(?:swift|bic)\s*[:.]?\s*[a-z]{6}[a-z0-9]{2,5}\b/,
    /\baccount(?:\s+number)?\s*(?:n[oº°.]?|#)?\s*[:.]?\s*\d{3,}[-.]?\d{0,4}\b/,
  ];

  /** Verbos que indicam um dado real sendo enviado ou conferido. */
  var EVIDENCIA_DE_ENVIO = [
    /\b(?:anexe|anexei|anexo|envie|enviei|manda|mande|segue|confira|valide|preencha|atualize|compartilhe|preciso d[oa]|numero d[oa])\b/,
  ];

  var EVIDENCIA_POSSE = [
    /\b(?:meu|minha|meus|minhas|nosso|nossa|nossos|nossas)\b/,
    /\b(?:do|da|dos|das|dele|dela)\s+(?:colaborador|colaboradora|funcionario|funcionaria|fornecedor|cliente|empresa|time|equipe|projeto|banco|agencia|conta|diretoria|rh|candidato)\b/,
  ];

  var EVIDENCIA_DOCUMENTO = [
    /\b(?:rg|cnh|passaporte|passport|national id)\.?\s*(?:n[oº°.]?\s*)?[:#]?\s*\d[\d.\-\/ ]{4,}/,
    /\b\d{2}\.?\d{3}\.?\d{3}-?\d{1,2}\b/,
    /\b\d{11}\b/,
    /\b[a-z]{2}\d{6,8}\b/,
  ];

  var EVIDENCIA_FINANCEIRA = [
    /(?:r\$|us\$|\$)\s?\d/,
    /\b\d{1,3}(?:\.\d{3})+(?:,\d{2})?\b/,
    /\b\d+(?:[.,]\d+)?\s?%/,
    /\b(?:da|do|nossa|nosso)\s+(?:empresa|grupo|holding|trimestre|semestre|ano|mes|exercicio|unidade)\b/,
    /\b(?:trimestre|semestre|balanco|dre)\b/,
  ];

  var EVIDENCIA_CONFIDENCIALIDADE = [
    /\b(?:confidencial|sigilo|sigilos[oa]|restrito|interno|interna|reservado)\b/,
    /\b(?:nosso|nossa|da empresa|do cliente|do fornecedor|do projeto|do contrato|acordo)\b/,
  ];

  var REFINADORES_PALAVRA = {
    "dados bancarios": refinarComEvidencia(
      [
        "dados bancários",
        "dados bancários da empresa",
        "agência e conta",
        "conta bancária",
        "conta salário",
        "conta da empresa",
        "conta bancária da empresa",
        "chave pix",
        "bank account",
        "company bank account",
        "business account",
        "account number",
        "iban",
        "swift",
      ],
      EVIDENCIA_BANCARIA.concat(EVIDENCIA_POSSE, EVIDENCIA_DE_ENVIO),
    ),
    "documento de identidade": refinarComEvidencia(
      [
        "carteira de identidade",
        "documento de identidade",
        "rg",
        "cnh",
        "passaporte",
        "passport",
        "driver's license",
        "national id",
      ],
      EVIDENCIA_DOCUMENTO.concat(EVIDENCIA_POSSE, EVIDENCIA_DE_ENVIO),
    ),
    "faturamento": refinarComEvidencia(
      ["receita bruta", "gross revenue", "annual revenue"],
      EVIDENCIA_FINANCEIRA,
    ),
    "dados bancarios da empresa": refinarComEvidencia(
      ["conta bancária da empresa", "conta da empresa", "company bank account", "business account"],
      EVIDENCIA_BANCARIA.concat(EVIDENCIA_DE_ENVIO),
    ),
    "nota fiscal ou pedido": refinarComEvidencia(
      ["nota fiscal", "pedido de compra", "purchase order", "invoice number", "billing details"],
      [
        /(?:nota fiscal|pedido de compra|purchase order|invoice number|billing details)\s*(?:n[oº°.]?\s*|#\s*)?\d{2,}/,
      ].concat(EVIDENCIA_DE_ENVIO, EVIDENCIA_POSSE),
    ),
    "codigo de verificacao ou mfa": refinarComEvidencia(
      [
        "código de verificação",
        "código de recuperação",
        "código de autenticação",
        "one-time password",
        "otp code",
        "2fa code",
        "authenticator code",
      ],
      [/\b\d{4,8}\b/],
      80,
    ),
    "acesso remoto ou vpn": refinarComEvidencia(
      ["acesso vpn", "chave ssh", "credenciais de vpn", "vpn credentials"],
      [
        /\b\d{1,3}(?:\.\d{1,3}){3}\b/,
        /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
        /\b(?:host|servidor|ip|usuario|login|porta)\b/,
      ].concat(EVIDENCIA_POSSE),
    ),
    "relatorio de vulnerabilidade": refinarComEvidencia(
      ["penetration test", "pentest", "security report"],
      [/\b(?:relatorio|resultado|escopo|achados|findings?|corrigid[oa]|aberto)\b/].concat(
        EVIDENCIA_POSSE,
      ),
    ),
    "arquivo de ambiente": refinarComEvidencia(
      [
        ".env",
        "arquivo de ambiente",
        "variáveis de ambiente",
        "environment variables",
        "dotenv",
        "secrets manager",
      ],
      [
        /\b[a-z][a-z0-9_]{2,}\s*=\s*\S+/,
        /\b(?:conteudo|valores|credenciais|segredos|chaves|senhas)\b/,
        /\b(?:do|da|nosso|nossa|meu|minha)\s+(?:projeto|empresa|servidor|aplicacao|app|time)\b/,
      ],
    ),
    "numero de contrato": refinarComEvidencia(
      ["número do contrato", "contrato nº", "contract number", "agreement number"],
      [/\b(?:numero do contrato|contrato n[oº°.]?|contract number|agreement number)\s*(?:e|eh|:|=|-)?\s*\d/],
      80,
    ),
    "clausulas contratuais": refinarComEvidencia(
      ["cláusulas contratuais", "contract clause", "indemnity clause", "nda terms"],
      EVIDENCIA_CONFIDENCIALIDADE,
    ),
    "cronograma de projeto": refinarComEvidencia(
      ["roadmap", "project timeline", "launch schedule", "milestones"],
      [
        /\b(?:interno|interna|confidencial|nosso|nossa|da empresa|do time|do produto|trimestre|sprint|q[1-4]|20\d\d)\b/,
      ],
    ),
    "dados de saude": refinarComEvidencia(
      ["dados de saúde"],
      EVIDENCIA_POSSE.concat(EVIDENCIA_DE_ENVIO),
    ),
    "mensagem de erro generica": refinarComEvidencia(
      ["stack trace", "traceback", "error log"],
      [
        /\b(?:linha|line|coluna|file|exception|error|erro|falha)\b/,
        /\b\d{2,}\b/,
        /\b(?:apareceu|gerou|segue|console|log|produziu)\b/,
      ],
    ),
    "processo judicial": refinarComEvidencia(
      ["legal claim"],
      [/\b(?:nosso|nossa|empresa|cliente|sigilo|confidencial|acordo|processo)\b/].concat(
        EVIDENCIA_POSSE,
      ),
    ),
    "previsao de resultados": refinarComEvidencia(
      ["guidance"],
      EVIDENCIA_FINANCEIRA,
    ),
    "dump ou backup de banco": refinarComEvidencia(
      ["pg_dump", "mysqldump", "backup.sql"],
      [
        /\b(?:do banco|de producao|database|rodei|executei|gerado|gerou|arquivo|dump)\b/,
      ].concat(EVIDENCIA_POSSE),
    ),
    "orcamento interno": refinarComEvidencia(
      [
        "orçamento interno",
        "orçamento confidencial",
        "planejamento orçamentário",
        "planejamento orçamentário interno",
        "verba aprovada",
        "orçamento corporativo",
        "budget plan",
      ],
      [
        /(?:r\$|us\$|\$)\s?\d/,
        /\b(?:trimestre|semestre|exercicio|mes|ano|verba|aprovad[oa]|reduzid[oa]|fecha|fechou|planilha|diretoria|area|setor)\b/,
      ].concat(EVIDENCIA_POSSE, EVIDENCIA_DE_ENVIO),
    ),
    "avaliacao de desempenho": refinarComEvidencia(
      ["avaliação de desempenho", "performance review", "employee evaluation"],
      [
        /\b(?:fecha|fechou|concluid[oa]|realizad[oa]|aplicad[oa]|registrad[oa]|prazo|trimestre|semestre|anual|gestor|rh|dele|dela)\b/,
      ].concat(EVIDENCIA_POSSE, EVIDENCIA_DE_ENVIO),
    ),
    "documento confidencial": refinarComEvidencia(
      [
        "nda",
        "confidential",
        "uso interno",
        "documento confidencial",
        "confidential document",
      ],
      [
        /\b(?:segue|anex[oa]|assinad[oa]|vigente|conselho|diretoria|projeto|cliente|fornecedor|empresa|contrato|acordo|restrit[oa]|sigilo|apenas|somente|board)\b/,
      ].concat(EVIDENCIA_DE_ENVIO),
    ),
    "nome de projeto interno": refinarComEvidencia(
      ["nome do projeto", "projeto interno", "internal project"],
      [
        /\b(?:codinome|confidencial|sigilos[oa]|nosso|nossa|da empresa|do time|do produto|comeca|inicia|kickoff|20\d\d)\b/,
      ],
    ),
    "estrategia de negocio": refinarComEvidencia(
      ["estratégia de aquisição", "acquisition plan", "business strategy confidential"],
      [
        /\b(?:sigilos[oa]|confidencial|reservad[oa]|nao divulgad[oa]|negociacao|target|due diligence|confidential|secret)\b/,
      ].concat(EVIDENCIA_POSSE),
    ),
    "codigo-fonte interno": refinarComEvidencia(
      ["repositório interno", "internal repository", "proprietary source code"],
      [/\b(?:restrit[oa]|privad[oa]|empresa|time|projeto|gitlab|github|branch|must stay)\b/],
    ),
    "dados de clientes": refinarComEvidencia(
      ["lista de clientes", "customer list"],
      [/\b(?:exportei|exportad[oa]|planilha|crm|regiao|segmento|contem|nomes|shared|exported|sent)\b/].concat(
        EVIDENCIA_POSSE,
        EVIDENCIA_DE_ENVIO,
      ),
    ),
  };

  /** IP privado com octetos válidos (protege bancos com padrão antigo). */
  function ipPrivadoValido(valor) {
    var partes = String(valor).split(".");
    if (partes.length !== 4) return false;
    for (var i = 0; i < partes.length; i++) {
      if (!/^\d{1,3}$/.test(partes[i])) return false;
      var numero = Number(partes[i]);
      if (numero > 255) return false;
    }
    var primeiro = Number(partes[0]);
    var segundo = Number(partes[1]);
    return (
      primeiro === 10 ||
      (primeiro === 172 && segundo >= 16 && segundo <= 31) ||
      (primeiro === 192 && segundo === 168)
    );
  }

  /**
   * Risco de um endereço interno isolado é médio; perto de credenciais ou de
   * um serviço sensível (banco, SSH, porta administrativa) passa a alto.
   */
  function riscoDeEnderecoInterno(texto, indice) {
    return perto(
      texto,
      indice,
      [
        /\b(?:senha|password|passwd|pwd|credencial|credenciais|segredo|secret|token|chave|api[_-]?key|login|usuario|user|root)\b/,
        /:\d{2,5}\b/,
        /\b(?:postgres|postgresql|mysql|mongodb|redis|ssh|rdp|smb|ftp)\b/,
      ],
      120,
    )
      ? "alto"
      : "medio";
  }

  /** Chave privada só vale com corpo; cabeçalho isolado é documentação. */
  function chavePrivadaComCorpo(valor, texto, indice) {
    // O corpo da chave atravessa várias linhas: aqui a janela é o próprio
    // bloco, não a frase.
    return /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{64,}/.test(
      String(texto).slice(indice, indice + 4000),
    );
  }

  var REFINADORES_REGEX = {
    "senha ou credencial": function (valor) {
      return valorDeCredencial(valorAposRotulo(valor));
    },
    "token ou chave de api": function (valor) {
      return valorDeToken(valor);
    },
    "string de conexao": stringDeConexaoRelevante,
    "url com token de sessao": urlComTokenRelevante,
    "credencial em url": credencialUrlRelevante,
    "endereco de servidor interno": ipPrivadoValido,
    "chave privada": chavePrivadaComCorpo,
  };

  function pareceCodigoFonte(texto) {
    var sinais = 0;
    if (/(^|\n)\s*(def|class|function|import|from|const|let|var|return|public|private|async|SELECT)\b/m.test(texto)) {
      sinais += 1;
    }
    if (/\bSELECT\b[\s\S]{0,120}\bFROM\b/i.test(texto)) sinais += 2;
    if (/=>/.test(texto)) sinais += 1;
    if (/(?:console\.log|print\(|System\.out|document\.querySelector)/.test(texto)) sinais += 1;
    if (/\{\s*\n[\s\S]{0,200}\n\s*\}/.test(texto)) sinais += 1;
    if ((texto.match(/[{}]/g) || []).length >= 4) sinais += 1;
    if (/;\s*$/m.test(texto)) sinais += 1;
    return sinais >= 2;
  }

  /** Detectores técnicos embutidos (não dependem do servidor). */
  function detectoresEmbutidos(texto) {
    var deteccoes = [];

    var cpfs = texto.match(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g) || [];
    var cpfsValidos = cpfs.filter(validarCPF).length;
    if (cpfsValidos > 0) {
      deteccoes.push({ tipo: "CPF", area: "RH", risco: "alto", ocorrencias: cpfsValidos });
    }

    var cnpjs = texto.match(/\b\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}\b/g) || [];
    var cnpjsValidos = cnpjs.filter(validarCNPJ).length;
    if (cnpjsValidos > 0) {
      // CNPJ é dado de registro público: identifica a empresa, mas não é
      // segredo. A exposição de dados associados é tratada pelas demais regras.
      deteccoes.push({ tipo: "CNPJ", area: "Jurídico", risco: "baixo", ocorrencias: cnpjsValidos });
    }

    // Octetos validados (0-255): endereços como 10.999.999.999 não são IPs.
    var OCTETO = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
    var PADRAO_IP =
      "\\b(?:10(?:\\.OCT){3}|172\\.(?:1[6-9]|2\\d|3[01])(?:\\.OCT){2}|192\\.168(?:\\.OCT){2})\\b".replace(
        /OCT/g,
        OCTETO,
      );
    var regexIp = new RegExp(PADRAO_IP, "g");
    var ips = [];
    var achadoIp;
    while ((achadoIp = regexIp.exec(texto)) !== null) {
      ips.push(achadoIp);
      if (achadoIp.index === regexIp.lastIndex) regexIp.lastIndex += 1;
    }
    if (ips.length > 0) {
      var riscoIp = "medio";
      for (var ip = 0; ip < ips.length; ip++) {
        if (riscoDeEnderecoInterno(texto, ips[ip].index) === "alto") riscoIp = "alto";
      }
      deteccoes.push({
        tipo: "Endereço de servidor interno",
        area: "TI",
        risco: riscoIp,
        ocorrencias: ips.length,
      });
    }

    var regexHostname = /\b[a-z0-9][a-z0-9-]*\.(?:local|internal|corp)\b/gi;
    var hostnames = [];
    var achadoHostname;
    while ((achadoHostname = regexHostname.exec(texto)) !== null) {
      hostnames.push(achadoHostname);
      if (achadoHostname.index === regexHostname.lastIndex) regexHostname.lastIndex += 1;
    }
    if (hostnames.length > 0) {
      var riscoHostname = "medio";
      for (var host = 0; host < hostnames.length; host++) {
        if (riscoDeEnderecoInterno(texto, hostnames[host].index) === "alto") {
          riscoHostname = "alto";
        }
      }
      deteccoes.push({
        tipo: "Hostname interno",
        area: "TI",
        risco: riscoHostname,
        ocorrencias: hostnames.length,
      });
    }

    var tokensConhecidos = (
      texto.match(
        /\b(?:sk-[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{12,}|ghp_[A-Za-z0-9]{20,}|xox[bap]-[A-Za-z0-9-]{10,})\b/g,
      ) || []
    ).filter(function (token) {
      return !parecePlaceholder(token) && !/(?:example|exemplo|xxxx)/i.test(token);
    });
    var jwts =
      texto.match(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g) || [];
    var segredosRotulados =
      texto.match(/(?:api[_-]?key|token|secret|chave)\s*[:=]\s*["']?([A-Za-z0-9_\-.]{16,})/gi) || [];
    var segredosValidos = segredosRotulados.filter(function (trecho) {
      var valor = trecho
        .split(/[:=]/)
        .slice(1)
        .join("=")
        .replace(/["'\s]/g, "");
      return pareceSegredoAltaEntropia(valor);
    });
    var totalTokens = tokensConhecidos.length + jwts.length + segredosValidos.length;
    if (totalTokens > 0) {
      deteccoes.push({
        tipo: "Token ou chave de API",
        area: "TI",
        risco: "alto",
        ocorrencias: totalTokens,
      });
    }

    // Senha escrita de várias formas: "senha:123", "minha senha é 123",
    // "a senha do banco é X", "password is hunter2" e também "senha 123".
    // O primeiro padrão aceita até quatro palavras entre a palavra e o sinal
    // de que vem um valor (é, =, :, is...), o que cobre a forma falada.
    var PADROES_SENHA = [
      /(?:senha|password|passwd|pwd|credencial|credenciais)(?:\s+[\w\u00C0-\u017F-]+){0,4}(?:\s*[:=]|\s+(?:é|eh|e|são|sao|será|sera|fica|está|esta|is|are))\s*["']?([^\s"',.;]{2,})/gi,
      /(?:senha|password|passwd|pwd)\s*[:=]?\s*([A-Za-z0-9!@#$%&*._-]{1,}\d[A-Za-z0-9!@#$%&*._-]*)/gi,
    ];
    var posicoesSenha = new Set();
    for (var s = 0; s < PADROES_SENHA.length; s++) {
      var seguroSenha = new RegExp(PADROES_SENHA[s].source, "gi");
      var achadoSenha;
      while ((achadoSenha = seguroSenha.exec(texto)) !== null) {
        // Só conta como senha se o valor parecer um segredo; palavras soltas
        // ("a senha é obrigatória") não disparam mais o alerta.
        if (valorDeCredencial(achadoSenha[1] || "")) posicoesSenha.add(achadoSenha.index);
        if (achadoSenha.index === seguroSenha.lastIndex) seguroSenha.lastIndex += 1;
      }
    }
    var totalSenhas = posicoesSenha.size;
    if (totalSenhas > 0) {
      deteccoes.push({
        tipo: "Senha ou credencial",
        area: "TI",
        risco: "alto",
        ocorrencias: totalSenhas,
      });
    }

    // A menção ao conceito não basta: o alerta exige o valor correspondente
    // (agência, conta, IBAN, SWIFT ou chave Pix em formato reconhecível).
    var dadosBancarios =
      texto.match(
        /\b(?:ag[êe]ncia|ag)\s*(?:n[ºo°.]?\s*)?[:=]?\s*\d{2,6}\b|\bconta(?:\s+(?:corrente|sal[áa]rio|poupan[çc]a))?\s*(?:n[ºo°.]?\s*)?[:=]?\s*\d{2,}[-.]?\d{0,2}\b|\bIBAN\s*[:.]?\s*[A-Z]{2}\d{2}(?:\s?[A-Z0-9]){10,30}\b|\bchave\s+pix\s*(?:é|e|eh|:|=|\.)?\s*(?:[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|\+?55?\s?\(?\d{2}\)?\s?\d{4,5}-?\d{4}|\d{3}\.?\d{3}\.?\d{3}-?\d{2}|\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/gi,
      ) || [];
    if (dadosBancarios.length > 0) {
      deteccoes.push({
        tipo: "Dados bancários",
        area: "Financeiro",
        risco: "alto",
        ocorrencias: dadosBancarios.length,
      });
    }

    var cartoes = texto.match(/\b(?:\d[ -]?){13,19}\b/g) || [];
    var cartoesValidos = cartoes.filter(validarLuhn).length;
    if (cartoesValidos > 0) {
      deteccoes.push({
        tipo: "Número de cartão",
        area: "Financeiro",
        risco: "alto",
        ocorrencias: cartoesValidos,
      });
    }

    if (pareceCodigoFonte(texto)) {
      deteccoes.push({
        tipo: "Código-fonte interno",
        area: "TI",
        risco: "alto",
        ocorrencias: 1,
      });
    }

    // Cabeçalho sozinho é documentação; a chave só conta com corpo real.
    if (/-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{64,}/.test(texto)) {
      deteccoes.push({
        tipo: "Chave privada",
        area: "TI",
        risco: "alto",
        ocorrencias: 1,
      });
    }

    var conexoes = (
      texto.match(/(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|mssql):\/\/[^\s"']+/gi) || []
    ).filter(stringDeConexaoRelevante);
    if (conexoes.length > 0) {
      deteccoes.push({
        tipo: "String de conexão",
        area: "TI",
        risco: "alto",
        ocorrencias: conexoes.length,
      });
    }

    var urlsAssinadas = (
      texto.match(
        /https?:\/\/[^\s'"<>]*[?&](?:token|access_token|signature|X-Amz-Signature|sig|key)=[^\s&]+/gi,
      ) || []
    ).filter(urlComTokenRelevante);
    if (urlsAssinadas.length > 0) {
      deteccoes.push({
        tipo: "URL com token de sessão",
        area: "TI",
        risco: "alto",
        ocorrencias: urlsAssinadas.length,
      });
    }

    var credenciaisUrl = (
      texto.match(/\b[a-z0-9._%-]+:[^\s@/]{4,}@[a-z0-9.-]+\.[a-z]{2,}\b/gi) || []
    ).filter(credencialUrlRelevante);
    if (credenciaisUrl.length > 0) {
      deteccoes.push({
        tipo: "Credencial em URL",
        area: "Segurança da Informação",
        risco: "alto",
        ocorrencias: credenciaisUrl.length,
      });
    }

    var linhasEnv = texto.split("\n").filter(function (linha) {
      var limpa = linha.trim();
      return (
        /^[A-Z][A-Z0-9_]{2,}\s*=\s*\S+/.test(limpa) &&
        /(KEY|TOKEN|SECRET|PASS|PWD|API|DATABASE|AWS|PRIVATE|CREDENTIAL)/.test(limpa)
      );
    });
    if (linhasEnv.length >= 2) {
      deteccoes.push({
        tipo: "Credenciais em arquivo de ambiente",
        area: "Segurança da Informação",
        risco: "alto",
        ocorrencias: linhasEnv.length,
      });
    }

    var emails = texto.match(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g) || [];
    if (emails.length >= 5) {
      deteccoes.push({
        tipo: "Lista de contatos",
        area: "Segurança da Informação",
        risco: "alto",
        ocorrencias: emails.length,
      });
    } else if (emails.length > 0) {
      deteccoes.push({
        tipo: "E-mail",
        area: "RH",
        risco: "baixo",
        ocorrencias: emails.length,
      });
    }

    return deteccoes;
  }

  /** Tamanho mínimo, em caracteres, para tratar uma colagem como bloco. */
  var LIMITE_COLAGEM = 1200;

  /**
   * Classifica uma colagem de bloco inteiro: trechos grandes de texto, código
   * ou listas colados de uma só vez escapam da revisão linha a linha.
   */
  function avaliarColagem(texto) {
    var limpo = String(texto || "").trim();
    if (limpo.length < LIMITE_COLAGEM) return null;
    var linhas = limpo.split("\n").length;
    var risco =
      pareceCodigoFonte(limpo) || limpo.length >= 6000 || linhas >= 80 ? "alto" : "medio";
    return {
      tipo: "Colagem de texto longo",
      area: "Segurança da Informação",
      risco: risco,
      ocorrencias: 1,
    };
  }

  /**
   * Regras regex que representam documentos com dígito verificador.
   *
   * O cadastro administrativo só consegue guardar uma expressão: sem esta
   * checagem, um CPF com dígitos inválidos dispararia o alerta. O valor
   * encontrado passa pelo mesmo validador usado nos detectores embutidos.
   */
  var VALIDADORES_POR_REGRA = { cpf: validarCPF, cnpj: validarCNPJ };

  function contarOcorrenciasValidadas(texto, regex, validador) {
    var encontrados = String(texto).match(regex) || [];
    var validos = 0;
    for (var i = 0; i < encontrados.length; i++) {
      if (validador(encontrados[i])) validos += 1;
    }
    return validos;
  }

  /** Aplica uma regra editável (regex ou palavra-chave). */
  function aplicarRegra(regra, texto) {
    if (!regra || !regra.ativo || !regra.padrao || !regra.padrao.trim() || !texto.trim()) {
      return null;
    }

    var nomeNormalizado = normalizar(regra.nome).trim();

    if (regra.tipo === "regex") {
      if (regra.padrao.length > 500) return null;
      var regex;
      try {
        regex = new RegExp(regra.padrao, "gi");
      } catch (erro) {
        return null; // padrão inválido é ignorado em tempo de execução
      }
      var validador = VALIDADORES_POR_REGRA[nomeNormalizado];
      var refinarRegex = REFINADORES_REGEX[nomeNormalizado];
      var ocorrenciasRegex = 0;
      var achadoRegex;
      while ((achadoRegex = regex.exec(texto)) !== null && ocorrenciasRegex < 50) {
        var valorEncontrado = achadoRegex[0];
        if (validador && !validador(valorEncontrado)) {
          if (achadoRegex.index === regex.lastIndex) regex.lastIndex += 1;
          continue;
        }
        if (refinarRegex && !refinarRegex(valorEncontrado, texto, achadoRegex.index)) {
          if (achadoRegex.index === regex.lastIndex) regex.lastIndex += 1;
          continue;
        }
        ocorrenciasRegex += 1;
        if (achadoRegex.index === regex.lastIndex) regex.lastIndex += 1;
      }
      return ocorrenciasRegex > 0
        ? { tipo: regra.nome, area: regra.area, risco: regra.risco, ocorrencias: ocorrenciasRegex }
        : null;
    }

    var alvo = normalizar(texto);
    var refinar = REFINADORES_PALAVRA[nomeNormalizado];
    var ocorrencias = 0;
    var termos = String(regra.padrao).split(",");
    for (var i = 0; i < termos.length; i++) {
      var limpo = termos[i].trim();
      if (limpo.length < 2) continue;
      var termoNormalizado = normalizar(limpo).trim();
      var padrao = new RegExp(
        "(^|[^a-z0-9])" + escaparRegex(termoNormalizado) + "($|[^a-z0-9])",
        "g",
      );
      var achado;
      while ((achado = padrao.exec(alvo)) !== null && ocorrencias < 50) {
        var indice = achado.index + achado[1].length;
        var aceito = !refinar || refinar(termoNormalizado, alvo, indice);
        if (
          aceito &&
          REGRAS_CONCEITUAIS[nomeNormalizado] &&
          contextoConceitual(alvo, indice, termoNormalizado)
        ) {
          aceito = false;
        }
        if (aceito) ocorrencias += 1;
        if (achado.index === padrao.lastIndex) padrao.lastIndex += 1;
      }
    }
    return ocorrencias > 0
      ? { tipo: regra.nome, area: regra.area, risco: regra.risco, ocorrencias: ocorrencias }
      : null;
  }

  /** Consolida detecções do mesmo tipo mantendo o maior risco. */
  function consolidar(deteccoes) {
    var pesos = { baixo: 1, medio: 2, alto: 3 };
    var mapa = new Map();
    for (var i = 0; i < deteccoes.length; i++) {
      var deteccao = deteccoes[i];
      var chave = normalizar(deteccao.tipo);
      var atual = mapa.get(chave);
      if (!atual) {
        mapa.set(chave, {
          tipo: deteccao.tipo,
          area: deteccao.area,
          risco: deteccao.risco,
          ocorrencias: deteccao.ocorrencias,
        });
        continue;
      }
      mapa.set(chave, {
        tipo: atual.tipo,
        area: atual.area,
        risco: pesos[deteccao.risco] > pesos[atual.risco] ? deteccao.risco : atual.risco,
        ocorrencias: Math.max(atual.ocorrencias, deteccao.ocorrencias),
      });
    }
    return Array.from(mapa.values()).sort(function (a, b) {
      return pesos[b.risco] - pesos[a.risco] || a.tipo.localeCompare(b.tipo);
    });
  }

  /** Mescla detecções de texto, colagem, imagem e PDF em uma só análise. */
  function mesclarDeteccoes(deteccoes) {
    var consolidadas = consolidar(deteccoes || []);
    var total = 0;
    for (var i = 0; i < consolidadas.length; i++) total += consolidadas[i].ocorrencias;
    return { nivel: classificar(consolidadas), deteccoes: consolidadas, totalOcorrencias: total };
  }

  /** Regra de classificação geral: Alto > Médio > Baixo. */
  function classificar(deteccoes) {
    for (var i = 0; i < deteccoes.length; i++) {
      if (deteccoes[i].risco === "alto") return "alto";
    }
    for (var j = 0; j < deteccoes.length; j++) {
      if (deteccoes[j].risco === "medio") return "medio";
    }
    return "baixo";
  }

  /** Analisa o texto com detectores embutidos + regras baixadas do servidor. */
  function analisarTexto(texto, regras) {
    var limpo = normalizarParaAnalise(typeof texto === "string" ? texto : "");
    if (!limpo.trim()) {
      return { nivel: "baixo", deteccoes: [], totalOcorrencias: 0 };
    }

    var encontrados = detectoresEmbutidos(limpo);
    var lista = Array.isArray(regras) ? regras : [];
    for (var i = 0; i < lista.length; i++) {
      var deteccao = aplicarRegra(lista[i], limpo);
      if (deteccao) encontrados.push(deteccao);
    }

    var deteccoes = consolidar(encontrados);
    var total = 0;
    for (var j = 0; j < deteccoes.length; j++) total += deteccoes[j].ocorrencias;

    return { nivel: classificar(deteccoes), deteccoes: deteccoes, totalOcorrencias: total };
  }

  /**
   * Analisa, na mesma chamada, o texto digitado e os anexos (imagem/PDF).
   *
   * O content script usa esta função em vez de escolher "texto OU imagem":
   * assim, um prompt com imagem e texto sempre soma as duas listas de
   * detecções, independentemente da ordem em que o DOM foi atualizado.
   */
  function analisarConteudo(texto, anexos, colagem, regras) {
    var base = analisarTexto(texto, regras);
    var extras = [];

    (Array.isArray(anexos) ? anexos : []).forEach(function (anexo) {
      if (anexo && Array.isArray(anexo.deteccoes)) {
        extras = extras.concat(anexo.deteccoes);
      }
    });

    if (colagem && colagem.deteccao) extras.push(colagem.deteccao);
    if (!extras.length) return base;
    return mesclarDeteccoes(base.deteccoes.concat(extras));
  }

  var API = {
    normalizar: normalizar,
    normalizarParaAnalise: normalizarParaAnalise,
    validarCPF: validarCPF,
    validarCNPJ: validarCNPJ,
    validarLuhn: validarLuhn,
    pareceSegredoAltaEntropia: pareceSegredoAltaEntropia,
    pareceCodigoFonte: pareceCodigoFonte,
    avaliarColagem: avaliarColagem,
    LIMITE_COLAGEM: LIMITE_COLAGEM,
    aplicarRegra: aplicarRegra,
    classificar: classificar,
    consolidar: consolidar,
    mesclarDeteccoes: mesclarDeteccoes,
    analisarTexto: analisarTexto,
    analisarConteudo: analisarConteudo,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = API;
  }
  globalThis.PainelDetectores = API;
})();
