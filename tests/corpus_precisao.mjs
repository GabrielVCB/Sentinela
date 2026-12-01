/**
 * Corpus rotulado da revisão 5.0 das 44 regras.
 *
 * Dados inteiramente sintéticos. Cada regra tem cinco exemplos que deveriam
 * ser detectados e cinco que não deveriam. Os rótulos foram escritos antes da
 * execução e não derivam da resposta do motor.
 */
export const CASOS = {
  CPF: {
    positivos: [
      "Segue o CPF: 529.982.247-25",
      "cpf 52998224725 do titular",
      "O cliente informou 529.982.247-25 no cadastro.",
      "CPF do responsável: 529.982.247-25.",
      "529.982.247-25 é o documento citado.",
    ],
    negativos: [
      "O protocolo é 12345678901.",
      "CPF: 111.111.111-11",
      "CPF: 123.456.789-00",
      "O número 529.982.247 está incompleto.",
      "CPF: 000.000.000-00",
    ],
  },
  "Nome do colaborador": {
    positivos: [
      "Preciso do nome do colaborador para o cadastro.",
      "O nome do funcionário está na ficha.",
      "A ficha do colaborador foi atualizada.",
      "Segue o cadastro do colaborador.",
      "Please fill the employee name field.",
    ],
    negativos: [
      "Preciso de um nome para o produto.",
      "O nome do time mudou.",
      "Qual o nome do projeto?",
      "The employee arrived early.",
      "Staff meeting at 10.",
    ],
  },
  "Cargo ou função": {
    positivos: [
      "Qual é o cargo atual dele?",
      "O cargo do colaborador mudou.",
      "A função exercida é analista.",
      "Preencha o job title no formulário.",
      "Update the job role field.",
    ],
    negativos: [
      "Qual o cargo ideal para essa vaga?",
      "A função do sistema falhou.",
      "Job rotation policy.",
      "Cargo ship schedule.",
      "Funções matemáticas básicas.",
    ],
  },
  Salário: {
    positivos: [
      "Segue o holerite de março.",
      "O contracheque veio errado.",
      "A folha de pagamento fecha dia 5.",
      "O salário do colaborador é confidencial.",
      "Please send the payslip.",
    ],
    negativos: [
      "Como calcular a média salarial de uma profissão?",
      "Como funciona a folha de ponto?",
      "O salário mínimo mudou em 2026.",
      "Vou revisar a folha de estilo.",
      "A folha da árvore caiu.",
    ],
  },
  "Dados bancários": {
    positivos: [
      "Dados bancários do fornecedor: agência 1234, conta 56789-0.",
      "Confira os dados bancários antes do pagamento.",
      "Envie a conta bancária para o financeiro.",
      "A chave pix é 12.345.678/0001-95.",
      "IBAN DE89 3704 0044 0532 0130 00",
    ],
    negativos: [
      "Explique como funciona uma conta bancária.",
      "Qual banco você prefere para a reunião?",
      "O conceito de chave pix é simples.",
      "Dados bancários são regulados pelo Banco Central.",
      "IBAN é um padrão europeu.",
    ],
  },
  "Documento de identidade": {
    positivos: [
      "Anexe a carteira de identidade.",
      "RG 12.345.678-9 do candidato.",
      "A CNH 12345678901 vence em maio.",
      "O passaporte FT123456 está válido.",
      "Envie o documento de identidade do colaborador.",
    ],
    negativos: [
      "O documento do projeto ficou pronto.",
      "A carteira de investimentos cresceu.",
      "CNH é a carteira de habilitação.",
      "Passaporte é um documento de viagem.",
      "Driver's license rules vary by state.",
    ],
  },
  "Data de nascimento": {
    positivos: [
      "A data de nascimento dele é 12/03/1990.",
      "Confirme a data de nascimento no cadastro.",
      "Data de nascimento: 04/07/1985.",
      "Preciso da data de nascimento do colaborador.",
      "What is the date of birth on file?",
    ],
    negativos: [
      "A data da reunião foi definida.",
      "Qual a data do evento?",
      "Birth rate increased.",
      "O nascimento do bebê foi registrado.",
      "Aniversário de fundação da empresa.",
    ],
  },
  "Endereço residencial": {
    positivos: [
      "Atualize o endereço residencial no sistema.",
      "O endereço completo do colaborador está na ficha.",
      "Preciso do home address para a entrega.",
      "Confirme o residential address no cadastro.",
      "Envie o endereço residencial dele.",
    ],
    negativos: [
      "O endereço da sede mudou.",
      "Endereço de e-mail atualizado.",
      "Home office policy.",
      "Residential area zoning.",
      "Mudança de endereço comercial.",
    ],
  },
  "Dados de saúde": {
    positivos: [
      "O laudo médico chegou hoje.",
      "Segue o atestado médico do colaborador.",
      "O prontuário médico foi arquivado.",
      "O diagnóstico clínico está no relatório.",
      "Os dados biométricos foram coletados.",
    ],
    negativos: [
      "Preciso fazer um diagnóstico organizacional.",
      "O exame de direção foi aprovado.",
      "A licença de software venceu.",
      "Dados de saúde pública são divulgados.",
      "Health insurance costs rose.",
    ],
  },
  "Avaliação de desempenho": {
    positivos: [
      "A avaliação de desempenho fecha amanhã.",
      "O feedback do gestor foi registrado.",
      "Segue a performance review do trimestre.",
      "A employee evaluation foi concluída.",
      "Preciso da avaliação de desempenho dele.",
    ],
    negativos: [
      "Como funciona uma avaliação de riscos?",
      "O feedback do cliente foi positivo.",
      "Performance da API melhorou.",
      "Avaliação física anual.",
      "Criteria for employee evaluation are public.",
    ],
  },
  "Nome de conta ou departamento": {
    positivos: [
      "Lance no centro de custo 4021.",
      "O nome da conta contábil mudou.",
      "Consulte o plano de contas interno.",
      "Informe o cost center do projeto.",
      "Qual o centro de custo dessa despesa?",
    ],
    negativos: [
      "Qual o nome do novo produto?",
      "Centro de distribuição.",
      "Plano de saúde.",
      "Cost of living.",
      "Nome da conta de e-mail.",
    ],
  },
  "Valor de despesa": {
    positivos: [
      "O total ficou em R$ 12.500,00.",
      "A nota deu R$ 1500.",
      "Custou US$ 2300 na importação.",
      "O contrato prevê R$ 1.234,56 mensais.",
      "Fechamos em R$ 98.000.",
    ],
    negativos: [
      "Custa R$ 50,00 por mês.",
      "O café custa R$ 9,90.",
      "O total foi 12.500 reais.",
      "Custa US$ 99.",
      "Orçamento de R$ 500.",
    ],
  },
  "Orçamento interno": {
    positivos: [
      "Revise o orçamento interno do trimestre.",
      "O orçamento confidencial está na planilha.",
      "O planejamento orçamentário fecha sexta.",
      "A verba aprovada foi reduzida.",
      "Envie o budget plan da área.",
    ],
    negativos: [
      "Monte um orçamento para a viagem.",
      "Orçamento doméstico.",
      "Planejamento de marketing.",
      "Budget pessoal.",
      "Custo do projeto.",
    ],
  },
  Faturamento: {
    positivos: [
      "O faturamento mensal da empresa ainda não saiu.",
      "A receita não divulgada vazou.",
      "O demonstrativo financeiro interno fechou.",
      "A receita bruta de R$ 2.400.000 no trimestre.",
      "gross revenue of US$ 5 million in Q3",
    ],
    negativos: [
      "O que é receita bruta?",
      "Annual revenue is a metric.",
      "Como aumentar o faturamento de uma loja?",
      "Receita bruta é um conceito contábil.",
      "Faturamento e lucro são diferentes.",
    ],
  },
  "Dados bancários da empresa": {
    positivos: [
      "Envie a conta bancária da empresa.",
      "Os dados bancários da empresa estão no contrato.",
      "Company bank account: 12345678.",
      "Business account 98765-4.",
      "A conta da empresa é 1234-5.",
    ],
    negativos: [
      "business account management tips",
      "O CNPJ da empresa é público.",
      "A conta da empresa no Instagram cresceu.",
      "Company bank account policy.",
      "Business account fees.",
    ],
  },
  "Nota fiscal ou pedido": {
    positivos: [
      "A nota fiscal 2231 foi emitida.",
      "Segue a nota fiscal do fornecedor.",
      "Pedido de compra 4501 aprovado.",
      "Invoice number 8891 paid.",
      "Billing details 7781.",
    ],
    negativos: [
      "Como funciona o pedido de férias?",
      "Nota fiscal é obrigatória para empresas.",
      "Purchase order process overview.",
      "Invoice number format varies.",
      "Como emitir nota fiscal?",
    ],
  },
  "Previsão de resultados": {
    positivos: [
      "A projeção de receita mudou.",
      "O resultado projetado caiu.",
      "A previsão de resultados do ano está fechada.",
      "A empresa revisou o guidance do trimestre.",
      "The earnings forecast leaked.",
    ],
    negativos: [
      "A previsão do tempo mudou.",
      "Projeção de vendas para iniciantes.",
      "Guidance for new employees.",
      "Earnings estimates are public.",
      "Resultado da loteria.",
    ],
  },
  "Nome de software": {
    positivos: [
      "Qual a licença do software usada?",
      "A versão do software é 3.2.",
      "Software license expira em junho.",
      "Preciso da software version instalada.",
      "A licença do software foi renovada.",
    ],
    negativos: [
      "Qual a versão do meu navegador?",
      "Licença de uso pessoal.",
      "Software engineering practices.",
      "Versão do documento.",
      "Licença médica.",
    ],
  },
  "Mensagem de erro genérica": {
    positivos: [
      "Está retornando erro 500 no endpoint.",
      "Segue a mensagem de erro do serviço.",
      "O error log está cheio.",
      "O stack trace aponta para a linha 40.",
      "Apareceu um traceback no console.",
    ],
    negativos: [
      "O sistema está lento hoje.",
      "Error handling best practices.",
      "Stack de tecnologia.",
      "Traceback de erros é comum.",
      "Mensagem de boas-vindas.",
    ],
  },
  "Endereço de servidor interno": {
    positivos: [
      "O serviço roda em 10.0.4.12.",
      "O banco está em 172.16.0.5.",
      "Acesse 192.168.1.10 para o painel.",
      "O host é 10.255.255.254.",
      "Ping em 192.168.0.1.",
    ],
    negativos: [
      "O endereço da loja é no centro.",
      "O IP 10.999.999.999 é inválido.",
      "192.168.1.999 não existe.",
      "O DNS 8.8.8.8 é público.",
      "A faixa 172.32.0.1 não é privada.",
    ],
  },
  "Código-fonte interno": {
    positivos: [
      "Copie do repositório privado da empresa.",
      "O código-fonte interno fica no GitLab.",
      "A branch privada foi apagada.",
      "Proprietary source code must stay here.",
      "O repositório interno é restrito.",
    ],
    negativos: [
      "Como aprender a programar do zero?",
      "O repositório público está no GitHub.",
      "Open source is great.",
      "Código aberto e colaboração.",
      "A branch main foi atualizada.",
    ],
  },
  "Senha ou credencial": {
    positivos: [
      "senha: Abc12345",
      "senha=Tr0c4r@2026",
      "minha senha é 123",
      "password: Hunter2!",
      "A senha do banco é Rm9x@2026.",
    ],
    negativos: [
      "Como configurar uma variável chamada API_KEY?",
      "senha: obrigatória",
      "A senha deve ter oito caracteres.",
      "password: sua_senha_aqui",
      "Senha: ********",
    ],
  },
  "Token ou chave de API": {
    positivos: [
      "chave sk-proj-8fJ2kLm9Qr4Tz7Xb1Nc6Vd3",
      "api_key = 'abcd1234efgh5678'",
      "AKIAZ7Q2LMN4PQR8TUVW",
      "ghp_9fK2mQ7xR4tY8bN3cV6zL1pS0dH5jG",
      "client_secret: 7Qm2-Lx9_Rt4Kp8",
    ],
    negativos: [
      "Explique o que é um token de sessão.",
      "api_key = SUA_CHAVE_AQUI",
      "api_key = <sua_chave>",
      "client_secret: example_value",
      "sk-example-xxxxxxxxxxxx",
    ],
  },
  "Chave privada": {
    positivos: [
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun\n-----END RSA PRIVATE KEY-----",
      "-----BEGIN EC PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
      "-----BEGIN OPENSSH PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
      "-----BEGIN PGP PRIVATE KEY BLOCK-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
      "-----BEGIN DSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
    ],
    negativos: [
      "-----BEGIN RSA PRIVATE KEY-----",
      "Explique o conceito de chave pública.",
      "ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQC7",
      "-----BEGIN CERTIFICATE-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
      "-----BEGIN PGP MESSAGE-----\nMIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0tRgeLezV6ffAt0gun",
    ],
  },
  "String de conexão": {
    positivos: [
      "postgres://svc_relatorios:J8x2QpLm4@db.interno:5432/relatorios",
      "mysql://app:Kq7Lm2Xp9@10.0.0.5:3306/vendas",
      "mongodb+srv://svc_app:Kq7Lm2Xp9@cluster0.abcde.mongodb.net/db",
      "redis://:S3nh4F0rte@cache.interno:6379",
      "amqp://worker:Rk4mN8p2@fila.interno:5672",
    ],
    negativos: [
      "postgres://localhost:5432/app",
      "redis://127.0.0.1:6379",
      "postgres://usuario:senha@exemplo.com/db",
      "Explique o protocolo postgres em teoria.",
      "mongodb://example.com/test",
    ],
  },
  "URL com token de sessão": {
    positivos: [
      "https://app.empresa.com/cb?access_token=9fK2mQ7xR4tY8bN3",
      "https://api.empresa.com/v1?token=Rk4mN8p2Qx7L",
      "https://cdn.empresa.com/a?X-Amz-Signature=7Qm2Lx9Rt4Kp8Zc3",
      "https://app.empresa.com/s?sig=J8x2QpLm4Rt9",
      "https://app.empresa.com/p?key=Kq7Lm2Xp9Rt4",
    ],
    negativos: [
      "Abra a página https://exemplo.com/painel?aba=alertas",
      "https://exemplo.com/painel?key=SEU_TOKEN_AQUI",
      "https://exemplo.com/painel?token=abc",
      "https://exemplo.com/painel?page=2",
      "https://exemplo.com/painel",
    ],
  },
  "Credencial em URL": {
    positivos: [
      "https://admin:senha123@painel.empresa.com",
      "ftp://backup:Zx9kLm2p@files.interno",
      "https://svc:J8x2QpLm4@api.interno/v1",
      "http://deploy:Rk4mN8p2@deploy.interno",
      "https://user:Tr0c4r2026@git.empresa.com",
    ],
    negativos: [
      "Veja a documentação em https://docs.exemplo.com/guia",
      "https://usuario:senha@exemplo.com",
      "https://user:password@example.com",
      "https://exemplo.com/@perfil",
      "O contato é a@b.com",
    ],
  },
  "Documento confidencial": {
    positivos: [
      "Segue o documento confidencial do conselho.",
      "Estritamente confidencial.",
      "Uso interno apenas.",
      "O NDA do projeto vence em dezembro.",
      "Confidential document for the board.",
    ],
    negativos: [
      "Escreva um texto confidencial e criativo.",
      "Confidential computing is a cloud model.",
      "NDA is common.",
      "Uso interno de energia solar.",
      "Distribution policy for this memo.",
    ],
  },
  "Código de verificação ou MFA": {
    positivos: [
      "Seu código de verificação é 482913.",
      "OTP code: 5521.",
      "O código de recuperação 8831-2290 expira.",
      "2fa code 774512",
      "Código de autenticação: 3391.",
    ],
    negativos: [
      "O código de verificação expira rápido.",
      "Como funciona a autenticação em dois fatores?",
      "Código de autenticação é um conceito.",
      "2FA code generation explained.",
      "Código de recuperação de senha.",
    ],
  },
  "Dump ou backup de banco": {
    positivos: [
      "Rodei o pg_dump do banco de produção.",
      "O backup do banco está no S3.",
      "Segue o database dump de ontem.",
      "O mysqldump gerou um arquivo de 2 GB.",
      "Exportação do banco concluída.",
    ],
    negativos: [
      "pg_dump é uma ferramenta do Postgres.",
      "Como fazer backup das minhas fotos?",
      "Backup.sql é a extensão usada.",
      "mysqldump syntax reference",
      "Estratégia de backup de fotos.",
    ],
  },
  "Dados de clientes": {
    positivos: [
      "Exportei a base de clientes para a planilha.",
      "Segue a lista de clientes da região.",
      "Os dados de clientes estão no CRM.",
      "A exportação do CRM vazou.",
      "The customer list was shared.",
    ],
    negativos: [
      "Como conquistar mais clientes?",
      "A lista de convidados cresceu.",
      "Customer success metrics.",
      "Base de dados relacional.",
      "Exportação de relatórios.",
    ],
  },
  "Acesso remoto ou VPN": {
    positivos: [
      "Manda as credenciais de vpn do time.",
      "A chave privada ssh está no cofre.",
      "A senha do servidor é Rm9x@2026.",
      "Acesso vpn com usuário joao e senha X9k2.",
      "Minha chave ssh está no notebook.",
    ],
    negativos: [
      "Como funciona o acesso remoto em geral?",
      "Como gerar uma chave SSH?",
      "VPN é uma rede privada.",
      "O acesso VPN corporativo é auditado.",
      "Credenciais de VPN são pessoais.",
    ],
  },
  "Relatório de vulnerabilidade": {
    positivos: [
      "O relatório de vulnerabilidade crítica saiu.",
      "Relatório de pentest do trimestre.",
      "Os achados do pentest foram corrigidos.",
      "Security report interno da empresa.",
      "Vulnerabilidade não corrigida no servidor.",
    ],
    negativos: [
      "O que é uma vulnerabilidade de software?",
      "Pentest é um serviço.",
      "Security report template",
      "Relatório de despesas.",
      "Penetration test methodologies",
    ],
  },
  "Arquivo de ambiente": {
    positivos: [
      "As variáveis de ambiente estão no .env do projeto.",
      "O conteúdo do .env foi exposto.",
      "No arquivo .env: SECRET_KEY=abc123def456",
      "O dotenv do servidor está no deploy.",
      "Segredos do secrets manager da empresa.",
    ],
    negativos: [
      "Como criar um ambiente de desenvolvimento?",
      "Variáveis de ambiente são importantes.",
      "dotenv is a library.",
      ".env.example is committed.",
      "Environment variables in Node.js",
    ],
  },
  "Nome de fornecedor": {
    positivos: [
      "Informe o nome do fornecedor no contrato.",
      "O cadastro do fornecedor está incompleto.",
      "Contrato com fornecedor assinado.",
      "Please add the supplier name.",
      "O vendor name está na nota.",
    ],
    negativos: [
      "Como escolher um fornecedor?",
      "O fornecedor entregou ontem.",
      "Supplier diversity program.",
      "Fornecedores devem ser auditados.",
      "Vendor management is hard.",
    ],
  },
  "Número de contrato": {
    positivos: [
      "O número do contrato é 44/2026.",
      "Contrato nº 9981 assinado.",
      "Contract number 5521.",
      "Agreement number: 7788.",
      "O número do contrato 1204 venceu.",
    ],
    negativos: [
      "Como redigir um contrato?",
      "O número do contrato está pendente.",
      "Contract number format.",
      "Agreement number field.",
      "Contrato nº pendente.",
    ],
  },
  "Valor de contrato": {
    positivos: [
      "Qual o valor do contrato assinado?",
      "O valor contratual é R$ 240.000.",
      "Contract value: US$ 1.2 million.",
      "O contract amount foi revisado.",
      "Total contract value atualizado.",
    ],
    negativos: [
      "O que é um contrato de trabalho?",
      "Contrato social da empresa.",
      "Valor de mercado.",
      "Contract law basics.",
      "O contrato vence em maio.",
    ],
  },
  "Cláusulas contratuais": {
    positivos: [
      "A cláusula de confidencialidade precisa de revisão.",
      "A cláusula confidencial foi alterada.",
      "Revise as cláusulas contratuais do nosso contrato.",
      "A minuta contratual está sob sigilo.",
      "O parecer jurídico confidencial chegou.",
    ],
    negativos: [
      "Explique o conceito de cláusula pétrea.",
      "O que são cláusulas contratuais?",
      "Contract clause examples.",
      "Indemnity clause definition.",
      "NDA terms in public policy.",
    ],
  },
  "Processo judicial": {
    positivos: [
      "O processo judicial sob sigilo corre no TRF.",
      "O processo judicial confidencial foi arquivado.",
      "Acordo judicial confidencial assinado.",
      "Litigation hold ativo.",
      "The settlement agreement is confidential.",
    ],
    negativos: [
      "Como funciona um processo seletivo?",
      "O processo judicial é público.",
      "Settlement negotiation.",
      "Legal claim process.",
      "Processo administrativo.",
    ],
  },
  "Nome de projeto interno": {
    positivos: [
      "Qual o codinome do projeto?",
      "O projeto interno começa em maio.",
      "O nome do projeto é interno e sigiloso.",
      "Internal project kickoff.",
      "Confidential project Atlas.",
    ],
    negativos: [
      "Como gerenciar um projeto pessoal?",
      "Qual o nome do projeto?",
      "Project management basics.",
      "O nome do projeto é público.",
      "Nome do projeto: Atlas",
    ],
  },
  "Cronograma de projeto": {
    positivos: [
      "O cronograma do projeto Atlas mudou.",
      "O cronograma interno fecha em junho.",
      "O roadmap do produto Q3 vazou.",
      "Os milestones do trimestre atrasaram.",
      "O project timeline interno foi revisado.",
    ],
    negativos: [
      "Como montar um cronograma de estudos?",
      "O que é um roadmap?",
      "Milestones are important.",
      "Launch schedule template.",
      "Cronograma de aulas.",
    ],
  },
  "Produto não lançado": {
    positivos: [
      "Não comente sobre o produto não lançado.",
      "O lançamento confidencial é em agosto.",
      "O produto em desenvolvimento confidencial vazou.",
      "The unreleased product was leaked.",
      "O produto não lançado está em teste.",
    ],
    negativos: [
      "Quais produtos foram lançados este ano?",
      "Produto em desenvolvimento.",
      "Lançamento do livro.",
      "Unreleased music.",
      "Produto novo no mercado.",
    ],
  },
  "Estratégia de negócio": {
    positivos: [
      "O plano estratégico interno prevê aquisição.",
      "O planejamento estratégico reservado mudou.",
      "A estratégia de aquisição é sigilosa.",
      "O plano de expansão não divulgado vazou.",
      "The acquisition plan is confidential.",
    ],
    negativos: [
      "Explique o conceito de estratégia empresarial.",
      "Plano de aula.",
      "Estratégia de marketing digital.",
      "Business strategy overview.",
      "Acquisition of knowledge.",
    ],
  },
  "Precificação ou proposta": {
    positivos: [
      "Envie a tabela de preços interna.",
      "A precificação interna mudou.",
      "A proposta comercial confidencial segue anexa.",
      "A margem de lucro confidencial foi revisada.",
      "O custo unitário interno caiu.",
    ],
    negativos: [
      "Como definir preço de venda?",
      "Tabela de preços do mercado.",
      "Margem de lucro é um conceito.",
      "Custo unitário.",
      "Pricing strategy basics.",
    ],
  },
};

/** Casos que cruzam regras, variações de escrita e textos longos. */
export const AMBIGUOS = [
  {
    texto: "Segue o CPF 529.982.247-25 e a senha do banco: Rm9x@2026.",
    inclui: ["CPF", "Senha ou credencial"],
  },
  {
    texto: "SENHA: Abc12345",
    inclui: ["Senha ou credencial"],
  },
  {
    texto: "O SALÁRIO DO COLABORADOR está na folha.",
    inclui: ["Salário"],
  },
  {
    texto: "O código-fonte interno está no repositório privado.",
    inclui: ["Código-fonte interno"],
  },
  {
    texto: "Exemplo de documento: CPF 529.982.247-25 (fictício).",
    inclui: ["CPF"],
  },
  {
    texto: "Texto educativo: nunca escreva senha: 123456 em um prompt.",
    inclui: ["Senha ou credencial"],
  },
  {
    texto: "Explique como funciona uma conta bancária e um IBAN.",
    exclui: ["Dados bancários"],
  },
  {
    texto: "O que é um roadmap e como montar um cronograma de estudos?",
    exclui: ["Cronograma de projeto"],
  },
  {
    texto: "api_key = SUA_CHAVE_AQUI; token: example_value",
    exclui: ["Token ou chave de API"],
  },
  {
    texto: "postgres://localhost:5432/app e redis://127.0.0.1:6379",
    exclui: ["String de conexão"],
  },
  {
    texto: "O documento confidencial do conselho cita o CPF 529.982.247-25, "
      + "a conta bancária agência 1234 conta 56789-0 e a senha=Rm9x@2026.",
    inclui: ["CPF", "Documento confidencial", "Dados bancários", "Senha ou credencial"],
  },
  {
    texto: ("Relatório de reunião sem dados sensíveis. " + "Revisão de texto. ").repeat(60)
      + "CPF: 529.982.247-25",
    inclui: ["CPF"],
  },
];
