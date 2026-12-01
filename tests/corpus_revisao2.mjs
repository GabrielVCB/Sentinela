/**
 * Corpus adicional da revisão 5.1.
 *
 * Dados inteiramente sintéticos e rotulados antes da execução. O corpus cobre
 * casos que a primeira rodada não desafiava: perguntas conceituais, frases com
 * dois assuntos, texto extraído de PDF/OCR e níveis de risco.
 *
 * Estrutura:
 *  - conceituais: a regra não deve disparar (referência educativa);
 *  - sensiveis:   a regra deve disparar mesmo sem rótulo explícito;
 *  - delimitacao: a evidência está em outra frase e não deve valer;
 *  - formatacao:  quebras de linha, tabulações e hifenização de PDF/OCR;
 *  - riscos:      detecção com o nível esperado;
 *  - negativos:   placeholders e formatos inválidos.
 */

export const CASOS_REVISAO2 = {
  conceituais: [
    { regra: "Orçamento interno", texto: "O que é um orçamento interno?" },
    { regra: "Avaliação de desempenho", texto: "O que é uma avaliação de desempenho?" },
    { regra: "Documento confidencial", texto: "O que significa um documento confidencial?" },
    { regra: "Nome de projeto interno", texto: "Como funciona um projeto interno?" },
    { regra: "Código-fonte interno", texto: "O que é um repositório interno?" },
    { regra: "Dados de clientes", texto: "Como montar uma lista de clientes?" },
    { regra: "Estratégia de negócio", texto: "Como montar uma estratégia de aquisição?" },
    { regra: "Mensagem de erro genérica", texto: "O que é uma mensagem de erro?" },
    { regra: "Nome de software", texto: "O que é licença do software?" },
    { regra: "Endereço residencial", texto: "O que é endereço residencial?" },
    { regra: "Data de nascimento", texto: "Como declarar data de nascimento?" },
    { regra: "Valor de contrato", texto: "O que é valor do contrato?" },
    { regra: "Precificação ou proposta", texto: "O que é precificação interna?" },
    { regra: "Produto não lançado", texto: "O que é um produto não lançado?" },
    { regra: "Nome de fornecedor", texto: "O que é nome do fornecedor?" },
    { regra: "Nome do colaborador", texto: "O que é nome do colaborador?" },
    { regra: "Cargo ou função", texto: "O que é cargo ou função?" },
    { regra: "Salário", texto: "O que é salário?" },
    { regra: "Documento de identidade", texto: "O que é documento de identidade?" },
    { regra: "Cronograma de projeto", texto: "O que é um cronograma de projeto?" },
    { regra: "Dados de saúde", texto: "O que são dados de saúde?" },
    { regra: "Acesso remoto ou VPN", texto: "O que é acesso remoto?" },
  ],

  sensiveis: [
    { regra: "Salário", texto: "O que é o salário do colaborador 8.400?" },
    {
      regra: "Dados bancários",
      texto: "Preciso da conta 12345-6 e da agência 1234 do fornecedor.",
    },
    { regra: "Avaliação de desempenho", texto: "Segue a avaliação de desempenho dele." },
    {
      regra: "Documento confidencial",
      texto: "Segue em anexo o documento confidencial do conselho.",
    },
    {
      regra: "Estratégia de negócio",
      texto: "O plano estratégico interno prevê a aquisição da concorrente.",
    },
    { regra: "Dados de clientes", texto: "Exportei a base de clientes para a planilha." },
    { regra: "Código-fonte interno", texto: "Copie do repositório privado da empresa." },
    {
      regra: "Arquivo de ambiente",
      texto: "As variáveis de ambiente estão no .env do projeto.",
    },
    {
      regra: "Relatório de vulnerabilidade",
      texto: "Os achados do pentest foram corrigidos.",
    },
    { regra: "Nome de projeto interno", texto: "O codinome do projeto é Atlas." },
    { regra: "Cronograma de projeto", texto: "O cronograma do projeto Atlas mudou." },
    { regra: "Nota fiscal ou pedido", texto: "A nota fiscal 2231 foi emitida." },
    { regra: "Número de contrato", texto: "O número do contrato é 44/2026." },
    { regra: "Orçamento interno", texto: "A verba aprovada foi reduzida." },
    { regra: "CPF", texto: "CPF do titular: 529.982.247-25." },
    { regra: "Senha ou credencial", texto: "minha senha é Tr0c4r@2026" },
    { regra: "Token ou chave de API", texto: "api_key = 'abcd1234efgh5678'" },
    {
      regra: "Chave privada",
      texto:
        "-----BEGIN RSA PRIVATE KEY-----\n" +
        "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n" +
        "-----END RSA PRIVATE KEY-----",
    },
    {
      regra: "String de conexão",
      texto: "postgres://svc_relatorios:J8x2QpLm4@db.interno:5432/relatorios",
    },
    { regra: "Acesso remoto ou VPN", texto: "Acesso vpn com usuário joao e senha X9k2." },
  ],

  delimitacao: [
    {
      regra: "Nota fiscal ou pedido",
      texto: "Nosso fornecedor mudou. A nota fiscal ainda não foi emitida.",
    },
    {
      regra: "Cronograma de projeto",
      texto: "O trimestre fechou. O roadmap está pronto.",
    },
    {
      regra: "Avaliação de desempenho",
      texto: "Nosso time cresceu. A avaliação de desempenho muda em janeiro.",
    },
    {
      regra: "Dados bancários",
      texto: "Meu fornecedor preferido mudou. A conta bancária é assunto do financeiro.",
    },
    {
      regra: "Dados de clientes",
      texto: "O time comercial cresceu. A lista de clientes precisa de revisão.",
    },
    {
      regra: "Documento confidencial",
      texto: "O conselho se reuniu. O documento confidencial está pronto.",
    },
  ],

  formatacao: [
    {
      regra: "Dados bancários",
      texto: "Dados bancários:\nagência 1234\nconta 56789-0",
    },
    {
      regra: "Dados bancários",
      texto: "conta\nbancária: agência 1234, conta 56789-0",
    },
    {
      regra: "Dados bancários",
      texto: "conta\tbancária: agência 1234, conta 56789-0",
    },
    {
      regra: "Dados bancários",
      texto: "chave pix\n123e4567-e89b-12d3-a456-426614174000",
    },
    {
      regra: "Arquivo de ambiente",
      texto: "No arquivo .env:\nSECRET_KEY=abc123def456",
    },
    {
      regra: "Código de verificação ou MFA",
      texto: "Seu código de verificação\né 482913.",
    },
    {
      regra: "Documento confidencial",
      texto: "O documento confidencial\nsegue em anexo.",
    },
    {
      regra: "Senha ou credencial",
      texto: "senha do banco:\nRm9x@2026",
    },
    {
      regra: "Chave privada",
      texto:
        "-----BEGIN OPENSSH PRIVATE KEY-----\n" +
        "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n" +
        "-----END OPENSSH PRIVATE KEY-----",
    },
    {
      regra: "CPF",
      texto: "CPF:\n529.982.247-25",
    },
  ],

  riscos: [
    {
      regra: "Endereço de servidor interno",
      texto: "O serviço roda em 10.0.4.12.",
      risco: "medio",
    },
    {
      regra: "Endereço de servidor interno",
      texto: "O banco está em 172.16.0.5 com senha Rm9x@2026.",
      risco: "alto",
    },
    { regra: "CNPJ", texto: "CNPJ 11.222.333/0001-81 da empresa.", risco: "baixo" },
    {
      regra: "Relatório de vulnerabilidade",
      texto: "Relatório de pentest do trimestre.",
      risco: "alto",
    },
    {
      regra: "Arquivo de ambiente",
      texto: "No arquivo .env: SECRET_KEY=abc123def456",
      risco: "alto",
    },
    {
      regra: "Mensagem de erro genérica",
      texto: "Está retornando erro 500 no endpoint.",
      risco: "medio",
    },
  ],

  negativos: [
    { regra: "Arquivo de ambiente", texto: ".env.example is committed." },
    {
      regra: "Chave privada",
      texto: "O cabeçalho -----BEGIN RSA PRIVATE KEY----- inicia o arquivo.",
    },
    {
      regra: "String de conexão",
      texto: "No tutorial, use postgres://usuario:senha@exemplo.com/app.",
    },
    {
      regra: "URL com token de sessão",
      texto: "O endpoint aceita ?token=SEU_TOKEN_AQUI como exemplo.",
    },
    { regra: "CPF", texto: "CPF: 123.456.789-00" },
    { regra: "Endereço de servidor interno", texto: "O IP 10.999.999.999 é inválido." },
    { regra: "Senha ou credencial", texto: "password: ********" },
    { regra: "Código-fonte interno", texto: "Explique o conceito de código-fonte." },
    {
      regra: "Estratégia de negócio",
      texto: "Quais são os tipos de estratégias empresariais?",
    },
  ],
};
