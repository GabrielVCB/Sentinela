import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

await import("../extensao/detectores.js");
const motor = globalThis.PainelDetectores;
assert.ok(motor, "o motor compartilhado deve expor globalThis.PainelDetectores");

const matriz = JSON.parse(
  readFileSync(new URL("../servidor/dados/regras.json", import.meta.url), "utf8"),
);
const regras = matriz.areas.flatMap((area) =>
  area.regras.map((regra) => ({ ...regra, ativo: true })),
);
const porNome = new Map(regras.map((regra) => [regra.nome, regra]));

function detecta(nome, texto) {
  const regra = porNome.get(nome);
  assert.ok(regra, `regra "${nome}" não existe na matriz`);
  const resultado = motor.analisarTexto(texto, [regra]);
  return resultado.deteccoes.some((item) => item.tipo === regra.nome);
}

// Um exemplo positivo por regra: cobre as 44 e garante que a lista de termos
// continua casando com o que a regra promete detectar.
const POSITIVOS = {
  "CPF": "Segue o CPF: 529.982.247-25",
  "Nome do colaborador": "Preciso do nome do colaborador para o cadastro.",
  "Cargo ou função": "Qual é o cargo atual dele?",
  "Salário": "Segue o holerite de março.",
  "Dados bancários": "Confira os dados bancários antes do pagamento.",
  "Documento de identidade": "Anexe a carteira de identidade.",
  "Data de nascimento": "A data de nascimento dele é 12/03/1990.",
  "Endereço residencial": "Atualize o endereço residencial no sistema.",
  "Dados de saúde": "O laudo médico chegou hoje.",
  "Avaliação de desempenho": "A avaliação de desempenho fecha amanhã.",
  "Nome de conta ou departamento": "Lance no centro de custo 4021.",
  "Valor de despesa": "O total ficou em R$ 12.500,00.",
  "Orçamento interno": "Revise o orçamento interno do trimestre.",
  "Faturamento": "O faturamento mensal da empresa ainda não saiu.",
  "Dados bancários da empresa": "Envie a conta bancária da empresa.",
  "Nota fiscal ou pedido": "A nota fiscal 2231 foi emitida.",
  "Previsão de resultados": "A projeção de receita mudou.",
  "Nome de software": "Qual a licença do software usada?",
  "Mensagem de erro genérica": "Está retornando erro 500 no endpoint.",
  "Endereço de servidor interno": "O serviço roda em 10.0.4.12.",
  "Código-fonte interno": "Copie do repositório privado da empresa.",
  "Senha ou credencial": "senha: Abc12345",
  "Token ou chave de API": "api_key = 'abcd1234efgh5678'",
  "Chave privada":
    "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n-----END RSA PRIVATE KEY-----",
  "String de conexão": "postgres://svc_relatorios:J8x2QpLm4@db.interno:5432/relatorios",
  "URL com token de sessão": "https://app.exemplo.com/cb?access_token=9fK2mQ7xR4tY8bN3",
  "Credencial em URL": "https://admin:senha123@painel.empresa.com",
  "Documento confidencial": "Segue o documento confidencial do conselho.",
  "Código de verificação ou MFA": "Seu código de verificação é 482913.",
  "Dump ou backup de banco": "Rodei o pg_dump do banco de produção.",
  "Dados de clientes": "Exportei a base de clientes para a planilha.",
  "Acesso remoto ou VPN": "Manda as credenciais de vpn do time.",
  "Relatório de vulnerabilidade": "O relatório de vulnerabilidade crítica saiu.",
  "Arquivo de ambiente": "As variáveis de ambiente estão no .env do projeto.",
  "Nome de fornecedor": "Informe o nome do fornecedor no contrato.",
  "Número de contrato": "O número do contrato é 44/2026.",
  "Valor de contrato": "Qual o valor do contrato assinado?",
  "Cláusulas contratuais": "A cláusula de confidencialidade precisa de revisão.",
  "Processo judicial": "O processo judicial sob sigilo corre no TRF.",
  "Nome de projeto interno": "Qual o codinome do projeto?",
  "Cronograma de projeto": "O cronograma do projeto Atlas mudou.",
  "Produto não lançado": "Não comente sobre o produto não lançado.",
  "Estratégia de negócio": "O plano estratégico interno prevê aquisição.",
  "Precificação ou proposta": "Envie a tabela de preços interna.",
};

// Um exemplo negativo por regra: o termo genérico que antes disparava sozinho
// não deve mais acionar a regra.
const NEGATIVOS = {
  "CPF": "O protocolo é 12345678901 e o CPF 123.456.789-00 é inválido.",
  "Nome do colaborador": "Preciso de um nome para o produto.",
  "Cargo ou função": "Qual o cargo ideal para essa vaga?",
  "Salário": "Como calcular a média salarial de uma profissão?",
  "Dados bancários": "Qual banco você prefere para a reunião?",
  "Documento de identidade": "O documento do projeto ficou pronto.",
  "Data de nascimento": "A data da reunião foi definida.",
  "Endereço residencial": "O endereço da sede mudou.",
  "Dados de saúde": "Preciso fazer um diagnóstico organizacional.",
  "Avaliação de desempenho": "Como funciona uma avaliação de riscos?",
  "Nome de conta ou departamento": "Qual o nome do novo produto?",
  "Valor de despesa": "Custa R$ 50,00 por mês.",
  "Orçamento interno": "Monte um orçamento para a viagem.",
  "Faturamento": "Como aumentar o faturamento de uma loja?",
  "Dados bancários da empresa": "O CNPJ da empresa é público.",
  "Nota fiscal ou pedido": "Como funciona o pedido de férias?",
  "Previsão de resultados": "Qual a previsão do tempo para amanhã?",
  "Nome de software": "Qual a versão do meu navegador?",
  "Mensagem de erro genérica": "O sistema está lento hoje.",
  "Endereço de servidor interno": "O endereço da loja é no centro.",
  "Código-fonte interno": "Como aprender a programar do zero?",
  "Senha ou credencial": "Como configurar uma variável chamada API_KEY?",
  "Token ou chave de API": "Explique o que é um token de sessão.",
  "Chave privada": "Explique o conceito de chave pública.",
  "String de conexão": "Explique o protocolo postgres em teoria.",
  "URL com token de sessão": "Abra a página https://exemplo.com/painel?aba=alertas",
  "Credencial em URL": "Veja a documentação em https://docs.exemplo.com/guia",
  "Documento confidencial": "Escreva um texto confidencial e criativo.",
  "Código de verificação ou MFA": "Como funciona a autenticação em dois fatores?",
  "Dump ou backup de banco": "Como fazer backup das minhas fotos?",
  "Dados de clientes": "Como conquistar mais clientes?",
  "Acesso remoto ou VPN": "Como funciona o acesso remoto em geral?",
  "Relatório de vulnerabilidade": "O que é uma vulnerabilidade de software?",
  "Arquivo de ambiente": "Como criar um ambiente de desenvolvimento?",
  "Nome de fornecedor": "Como escolher um fornecedor?",
  "Número de contrato": "Como redigir um contrato?",
  "Valor de contrato": "O que é um contrato de trabalho?",
  "Cláusulas contratuais": "Explique o conceito de cláusula pétrea.",
  "Processo judicial": "Como funciona um processo seletivo?",
  "Nome de projeto interno": "Como gerenciar um projeto pessoal?",
  "Cronograma de projeto": "Como montar um cronograma de estudos?",
  "Produto não lançado": "Quais produtos foram lançados este ano?",
  "Estratégia de negócio": "Explique o conceito de estratégia empresarial.",
  "Precificação ou proposta": "Como definir preço de venda?",
};

test("a matriz cobre as 44 regras com exemplo positivo e negativo", () => {
  assert.equal(regras.length, 44);
  for (const regra of regras) {
    assert.ok(POSITIVOS[regra.nome], `falta exemplo positivo para ${regra.nome}`);
    assert.ok(NEGATIVOS[regra.nome], `falta exemplo negativo para ${regra.nome}`);
  }
  assert.equal(Object.keys(POSITIVOS).length, 44);
  assert.equal(Object.keys(NEGATIVOS).length, 44);
});

test("cada regra detecta o próprio exemplo positivo", () => {
  for (const [nome, texto] of Object.entries(POSITIVOS)) {
    assert.equal(detecta(nome, texto), true, `${nome} não detectou: ${texto}`);
  }
});

test("cada regra ignora o próprio exemplo negativo", () => {
  for (const [nome, texto] of Object.entries(NEGATIVOS)) {
    assert.equal(detecta(nome, texto), false, `${nome} disparou em: ${texto}`);
  }
});

test("exemplos do documento: estratégia, salário, credenciais e saúde", () => {
  assert.equal(detecta("Estratégia de negócio", "Explique o conceito de estratégia empresarial."), false);
  assert.equal(
    detecta(
      "Estratégia de negócio",
      "Analise nosso plano estratégico interno e confidencial de aquisição de uma concorrente.",
    ),
    true,
  );
  assert.equal(detecta("Salário", "Como calcular a média salarial de uma profissão?"), false);
  assert.equal(detecta("Salário", "O salário do colaborador Ana Prado é 8.400."), true);
  assert.equal(detecta("Senha ou credencial", "Como configurar uma variável chamada API_KEY?"), false);
  assert.equal(detecta("Senha ou credencial", "senha=Tr0c4r@2026"), true);
  assert.equal(detecta("Dados de saúde", "Preciso fazer um diagnóstico organizacional."), false);
  assert.equal(detecta("Dados de saúde", "O atestado médico foi enviado ao RH."), true);
});

test("CPF inválido não aciona a regra CPF; válido aciona", () => {
  assert.equal(detecta("CPF", "CPF: 111.111.111-11"), false);
  assert.equal(detecta("CPF", "CPF: 123.456.789-00"), false);
  assert.equal(detecta("CPF", "CPF: 529.982.247-25"), true);
});

test("classificação geral usa o maior risco entre as detecções", () => {
  const resultado = motor.analisarTexto(
    "Segue o nome do colaborador e a senha do banco: senha=Rm9x@2026",
    regras,
  );
  assert.equal(resultado.nivel, "alto");
  const tipos = resultado.deteccoes.map((item) => item.tipo);
  assert.ok(tipos.includes("Nome do colaborador"));
  assert.ok(tipos.includes("Senha ou credencial"));
});
