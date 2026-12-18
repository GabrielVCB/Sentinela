<div align="center">

<img src="./public/logo.png" width="112" alt="Logo Sentinela" />

# Sentinela

**Detecção local de dados sensíveis antes do envio a ferramentas de IA públicas**

Desenvolvido por **Gabriel Vera Cruz de Brito**

Versão do servidor **5.0.6** · Extensão **5.0.6** para Chrome e Edge (Manifest V3) · Flask · PostgreSQL

[Baixar a extensão](./public/sentinela-extensao.zip)

</div>

---

## Sobre o projeto

Sentinela é um projeto de portfólio formado por três peças que trabalham juntas: uma extensão de navegador que analisa o conteúdo digitado em chats de IA, um servidor Flask que distribui a matriz de regras e recebe os alertas, e um painel administrativo que audita e agrega esses registros. O painel traz ainda uma demonstração fictícia em `/demo/`, com dados próprios em memória, que não lê nem grava no banco real.

A análise acontece inteiramente no navegador. O servidor recebe apenas metadados do alerta — site, departamento, colaborador, nível de risco, tipos detectados, origem e decisão. O texto, a imagem e o PDF analisados nunca são transmitidos nem armazenados.

O repositório reúne o código da extensão (`extensao/`), do servidor e do painel (`servidor/`), a matriz inicial de regras (`servidor/dados/regras.json`) e os testes automatizados (`tests/`).

## Arquitetura do sistema

```mermaid
flowchart LR
    subgraph NAV["Navegador do colaborador"]
        CS["Content script<br/>análise local"]
        OFF["Documento offscreen<br/>OCR e extração de PDF"]
        SW["Service worker<br/>fila, sincronização e envio"]
        OPT["Opções<br/>código, departamento e colaborador"]
    end

    CS -->|"imagem ou PDF"| OFF
    OFF -->|"texto extraído"| CS
    CS -->|"metadados do alerta"| SW
    OPT --> SW
    SW <-->|"X-API-Token e X-Device-ID"| API["Flask<br/>API, painel e landing"]
    API --> DB[("PostgreSQL")]
    API -->|"/detectores.js"| CS
```

| Componente | Responsabilidade | Código |
| --- | --- | --- |
| Content script | Lê o campo de texto, chama o motor de detecção, exibe o aviso e intercepta o envio | `extensao/content.js` |
| Popup | Resume monitoramento, conexão, departamento, colaborador e regras ativas; testa a conexão e avisa quando o compositor não foi encontrado | `extensao/popup.js` |
| Service worker | Sincroniza configuração, mantém a fila de alertas e fala com o servidor | `extensao/background.js` |
| Documento offscreen | Executa Tesseract.js (OCR) e pdf.js fora da página, ambos empacotados | `extensao/offscreen.js` |
| Opções | Código de conexão, departamento, colaborador e teste de conexão | `extensao/options.js` |
| Motor de detecção | Detectores embutidos e aplicação das regras vindas do servidor | `extensao/detectores.js` |
| Servidor Flask | Landing, painel, API da extensão e exportações | `servidor/app.py` |
| Persistência | Esquema, migrações, seed da matriz e consultas | `servidor/db.py` |
| Matriz inicial | 44 regras com categoria, risco, tipo e padrão | `servidor/dados/regras.json` |

O Flask é o único processo do sistema: serve a landing, o painel, os estáticos e a API da extensão. Não há fila externa nem worker — a fila de reenvio vive no `chrome.storage.local` da extensão. O esquema do banco é criado na inicialização e evoluído por migrações idempotentes registradas em `schema_migrations` (`servidor/db.py`).

```mermaid
sequenceDiagram
    participant C as Colaborador
    participant CS as Content script
    participant SW as Service worker
    participant F as Flask
    participant DB as PostgreSQL

    C->>CS: digita ou cola conteúdo
    CS->>CS: aplica detectores e regras (local)
    alt risco médio ou alto
        CS->>C: aviso com nível e categorias
        C->>CS: envia mesmo assim ou cancela
    end
    CS->>SW: REGISTRAR_ALERTA (metadados)
    SW->>F: POST /api/alertas
    F->>DB: INSERT alertas + alerta_itens
    F-->>SW: id do alerta
```

## Tecnologias utilizadas

| Camada | Tecnologia |
| --- | --- |
| Extensão | Manifest V3, JavaScript puro sem etapa de build, Shadow DOM, `chrome.storage.local`, `chrome.alarms`, `chrome.scripting`, `chrome.offscreen` |
| Extração local | Tesseract.js (OCR, modelos `por` e `eng`) e pdf.js, ambos embarcados em `extensao/vendor/` |
| Servidor | Python 3.12, Flask, Jinja, Gunicorn (WSGI), psycopg 3, Flask-CORS, ProxyFix |
| Banco de dados | PostgreSQL (Neon ou Supabase) |
| Interface do painel | HTML, CSS e JavaScript sem framework, com cache-busting por versão nos estáticos |
| Testes e CI | `node --test` para o motor compartilhado, `unittest` para a matriz, GitHub Actions |

## Motor de detecção e organização das 44 regras

O motor fica em `extensao/detectores.js` e roda dentro do content script. Ele recebe o texto digitado (inclusive o que foi colado) e os anexos já extraídos, e devolve somente metadados: tipo detectado, área, risco e número de ocorrências.

A análise combina duas camadas:

- **Detectores embutidos**, que não dependem de configuração: CPF e CNPJ com validação dos dígitos verificadores, cartões pelo algoritmo de Luhn, segredos de alta entropia, trechos de código-fonte e colagens extensas.
- **Regras editáveis**, baixadas do servidor em `/api/config`, aplicadas apenas quando estão ativas e com padrão preenchido.

### Palavras-chave e expressões regulares

| Tipo | Como é aplicado |
| --- | --- |
| `palavra-chave` | O padrão é uma lista de termos separados por vírgula. Texto e termos passam por normalização (sem acentos, minúsculas) e cada termo só conta quando aparece isolado, entre limites de palavra. Termos com menos de dois caracteres são ignorados. |
| `regex` | O padrão é compilado como `RegExp` com flags `gi`, limitado a 500 caracteres. Uma expressão inválida é ignorada em tempo de execução, e o cadastro no painel recusa regex inválida antes de gravar. |

Regras com nome `cpf` ou `cnpj` passam por um validador adicional: a expressão encontra o candidato e o dígito verificador decide se ele conta como ocorrência, o que evita alertas com números inválidos. A contagem por regra é limitada a 50 ocorrências.

### Organização da matriz

A matriz inicial tem 44 regras, distribuídas em sete categorias de informação:

| Categoria | Regras |
| --- | --- |
| Dados pessoais (`dados-pessoais`) | 10 |
| Dados pessoais sensíveis (`dados-sensiveis`) | 1 |
| Informações financeiras e comerciais (`financeiro`) | 7 |
| Documentos jurídicos (`juridico`) | 6 |
| Estratégia e projetos (`estrategia`) | 5 |
| Credenciais e acessos (`credenciais`) | 9 |
| Código e infraestrutura (`infraestrutura`) | 6 |

Na matriz inicial, 35 regras usam palavras-chave e 9 usam expressões regulares; 27 são de risco alto, 12 médio e 5 baixo. A categoria descreve a natureza do dado e serve para organizar o painel e os relatórios — ela não restringe onde a regra é aplicada.

As regras são **globais**: valem para todos os colaboradores, qualquer que seja o departamento. O vínculo com área é opcional (`area_id` anulável, com `ON DELETE SET NULL`) e existe apenas para a leitura ilustrativa da matriz na landing. O arquivo `servidor/dados/regras.json` mantém seis áreas de exemplo — RH, Financeiro, TI, Segurança da Informação, Jurídico e Projetos e Estratégias — sem que isso condicione a detecção.

### Classificação de risco

Cada regra tem um risco: **baixo**, **médio** ou **alto**. As detecções do mesmo tipo são consolidadas mantendo o maior risco e a maior contagem. O nível do alerta é sempre a **maior gravidade encontrada** entre tudo o que foi detectado no conteúdo — se houver uma detecção alta e várias médias, o alerta é alto.

O servidor não confia no nível enviado pela extensão: ele recalcula o nível final a partir dos itens recebidos em `alerta_itens` (`nivel_por_itens`, em `servidor/app.py`).

O comportamento na interface segue o nível:

| Nível | Comportamento |
| --- | --- |
| Baixo | O envio não é interrompido; havendo detecções, o alerta é registrado no momento do envio. |
| Médio e alto | O envio é interceptado e o colaborador decide entre enviar mesmo assim ou cancelar. O Sentinela orienta; não impede a decisão. |

Enquanto um print ou PDF ainda está sendo lido, o envio fica retido até a extração terminar. Se o anexo aparece no compositor mas os bytes não puderam ser obtidos, o envio espera até 10 s; depois disso o aviso declara **anexo não verificado** — nunca “sem risco” — e o colaborador decide. Falha ou timeout de OCR/PDF também aparece como não verificado, e um anexo não analisado não é somado como ausência de detecção. Com o monitoramento desligado no painel, a extensão não analisa, não avisa e não intercepta.

Os testes cobrem o motor com 44 casos positivos e 44 negativos, um par por regra (`tests/precisao_regras.test.mjs`), casos adicionais de precisão e normalização (`tests/detectores.test.mjs` e `tests/revisao2.test.mjs`), a captura de anexos com DOM e eventos simulados das quatro ferramentas (`tests/anexos.test.mjs`, jsdom) e a integridade da matriz, do catálogo público e do catálogo de sites em Python (`tests/test_regras.py` e `tests/test_sites.py`): são 40 testes em Node e 10 em Python, executados no CI em push para a `main` e em pull requests.

## Funcionamento da extensão

1. O content script localiza o campo de composição do chat a partir de seletores declarados por site (`SITES`, em `extensao/content.js`).
2. Edições no campo disparam a análise com debounce; imagens e PDFs anexados vão para o documento offscreen, que devolve o texto extraído.
3. O motor aplica detectores embutidos e as regras ativas e devolve nível, tipos e contagem — sem reter o conteúdo.
4. Com risco baixo, o aviso é apenas informativo. Com risco médio ou alto, o clique no botão de envio é interceptado e um diálogo aparece; a decisão do colaborador é registrada.
5. O alerta é entregue ao service worker, que o enfileira e envia ao servidor.

O aviso é renderizado em Shadow DOM, então o CSS da página não interfere nele. A extensão também se reinjeta em abas já abertas quando a política muda, e uma instância órfã (após atualização da extensão) é substituída em vez de deixar a aba sem proteção.

O **popup** mostra o estado resumido da extensão (monitoramento, situação da conexão, departamento, colaborador, regras ativas e última sincronização), permite **Testar conexão** e abre as Opções. Ele também consulta a aba ativa e exibe um aviso quando a página é uma IA monitorada mas o campo de composição não foi identificado.

### Localização do compositor (5.0.6)

Cada site de IA declara seus próprios seletores de campo e de botão de envio (`SITES`, em `extensao/content.js`, espelhado em `servidor/dados/sites.json`). Como esses DOMs mudam com frequência, a versão **5.0.6** tornou a localização do compositor tolerante a falhas:

- A visibilidade é medida subindo até oito ancestrais, e o primeiro ancestral oculto invalida o candidato — evita aceitar um editor com `0×0` dentro de um contêiner recolhido.
- Quando nenhum seletor serve, uma reserva estrutural procura o botão de envio visível e sobe pelos ancestrais dele em busca do campo, inclusive dentro de Shadow DOM.
- Se ainda assim houver mais de um candidato, a escolha usa pontuação (sinais de prompt, posição, visibilidade e tamanho) em vez de casos fixos.
- Com o campo ausente, o console registra `[Sentinela] compositor não encontrado …` com a lista de áreas editáveis e o motivo de cada descarte, o que permite corrigir o seletor sem adivinhar.

<<<<<<< HEAD
### Captura de imagens e PDFs (5.0.6)

Um único gerenciador central representa a composição atual; não existe histórico acumulativo.

- O adaptador lê o DOM do compositor e descreve um item por anexo lógico: miniatura e nome do mesmo arquivo são uma coisa só; dois chips são dois anexos. O cartão é a unidade de identidade: uma segunda imagem no mesmo cartão (prévia ampliada) e a prévia da primeira página de um PDF são representações do anexo já registrado, nunca arquivos novos.
Um cartão pode desenhar a miniatura e o nome em ramos irmãos (ChatGPT). O cartão real é o ancestral que tem exatamente um nome de arquivo **e um único controle de remover** — a faixa com dois chips tem dois botões e nunca absorve o cartão de um deles.

#### Adaptadores por plataforma

O núcleo (contagem, risco, remoção, análise) é um só. Cada ferramenta tem um **adaptador** próprio, que descreve apenas a integração:

| Integração | O que o adaptador resolve |
| --- | --- |
| ChatGPT | Nome do arquivo em ramo irmão da miniatura: o tipo vem do cartão (nome + um remover), então a prévia de PDF não vira um segundo anexo. |
| Gemini | Faixa de anexos desenhada fora do bloco do editor e bytes da prévia servida por `https` (canvas contaminado não serve): tenta a própria URL da imagem e, se falhar, o canvas; sem bytes, o anexo termina em **não verificado**, nunca em silêncio. |
| Claude | Referência funcional: miniatura, nome e remover no mesmo cartão. Não usa desvio nenhum. |
| Copilot | Faixa em portal/Shadow DOM: entra na região lida e na área protegida do aviso; leitura de bytes presa termina em falha declarada. |

O contrato é `regioesDeAnexos`, `ajustarObservacao`, `bytesDaMiniatura` e `protegerAlemDaRegiao` (além de `id`, `nome` e `hosts`). Nenhum adaptador classifica risco, conta anexos ou decide remoção; nenhum ponto do núcleo conhece seletor de plataforma. Uma ferramenta nova é um objeto na lista `ADAPTADORES`.

Um segundo sintoma de duplicação foi corrigido junto: a prévia de um PDF (uma `<img>` com tipo `pdf`) não pode ser capturada como imagem enquanto o PDF ainda não tem registro. Ela fica como pendência e é vinculada ao registro do PDF.

No build **5.0.6-fix5** o gerenciador passou a tratar os três resíduos da validação real:

- **Gemini, imagem não analisada.** A faixa de anexos do Gemini fica no bloco da conversa, fora do contêiner do editor, e o veto de "região de mensagem" descartava a prévia antes da captura. Uma faixa apontada pelo adaptador agora é lida como área de anexos, sem esse veto. A prévia também pode ser pintada como `background-image` (sem `<img>`): a URL do fundo é lida e serve de origem para os bytes. Uma captura que falha antes de a prévia ou a permissão de rede estarem prontas é tentada de novo até três vezes antes de ficar bloqueada.
- **Copilot, alerta que não sumia.** O clique no controle de remover da ferramenta é ouvido no documento e em cada raiz de Shadow DOM conhecida; o registro mais próximo do controle sai na hora, mesmo com o cartão ainda montado, e o arquivo removido é marcado para não voltar pela releitura do input.
- **Gemini, alerta do PDF sumindo com o anexo presente.** Cartões sem nome legível (ícone de PDF com nome truncado) contam como representação do anexo e impedem que ele seja considerado ausente.
- **ChatGPT, anexo duplicado.** A releitura do input não cria um segundo registro quando o `File` relido é o mesmo arquivo já registrado (impressão `nome|tamanho|lastModified|tipo`); duas escolhas explícitas do usuário com o mesmo nome continuam sendo dois anexos.

No build **5.0.6-fix6** a validação manual apontou correções direcionadas, sem reconstrução:

- **ChatGPT, identidade dos anexos.** O `File` original tem prioridade absoluta: se a miniatura já criou um registro genérico (`imagem-anexada.png`), o `File` verdadeiro assume esse mesmo registro (nome, tipo e bytes originais) em vez de gerar um segundo anexo. A prévia de um arquivo cujo `File` já está registrado é vinculada a ele (PASSO 4b do gerenciador) e a captura da miniatura só cria registro novo quando não existe original. O adaptador do ChatGPT também aproveita o nome do cartão quando a miniatura está em ramo irmão, inclusive para imagens. A mesma origem visual só casa um registro do MESMO tipo: uma prévia repetida no cartão de outro arquivo não ressuscita um anexo removido.
- **Gemini, imagem.** A miniatura pode ser trocada enquanto os bytes são buscados; o registro nasce com os bytes legítimos e se liga ao cartão atual na leitura seguinte. A captura também considera prévias com `background-image` (inline) mesmo sem classe conhecida, e o resultado permanece depois do carregamento completo da imagem. Falha de captura continua terminando em **não verificado**, nunca em "Nenhuma detecção".
- **Gemini, PDF.** Ciclo preservado: um anexo por PDF, resultado estável com o cartão presente, remoção nativa remove só as suas detecções e reanexação inicia nova análise.
- **Textos extensos.** A extração lê o texto integral (`value`, `innerText` ou `textContent`) e a análise é feita em passada única sobre todo o conteúdo, sem corte: nenhum gatilho do início, meio ou fim fica de fora. O vigia de 1 s voltou a agendar análise quando o texto muda sem evento de teclado (o temporizador não ficava mais preso) e eventos sucessivos não adiam a análise por mais de 1,2 s. Eventos técnicos `TEXTO_ANALISE` registram caracteres recebidos/analisados, blocos, duração e estado — nunca o conteúdo. Se o motor falhar, o aviso declara "Conteúdo não verificado" em vez de "Nenhuma detecção".
- **Interface.** O aviso fica a 8 px do contêiner do compositor; se o prompt ocupar a janela inteira, o aviso permanece dentro dos limites visíveis, com rolagem interna.
- **Opções e popup.** "Alterações locais" foi retirado: o estado de sincronização usa o mesmo desenho de "Situação da conexão" (ponto + texto) e mostra "Alterações não salvas" enquanto o formulário difere do que está gravado. O rótulo "Diagnóstico de anexos" saiu do popup; o botão **Copiar diagnóstico** permanece.

A análise tem prazo real por tipo (25 s imagem, 40 s PDF) e dois vigias com relógio próprio, independentes do DOM: análise sem resposta e leitura de bytes sem fim (20 s) terminam em falha declarada ("tempo esgotado"), nunca em "analisando…" ou "lendo…".

O diagnóstico traz também o **censo do compositor**: quantas `<img>` a região lida contém (tamanho, esquema da URL — só `data`, `blob` ou `http`, nunca a URL), quantos nomes de arquivo foram reconhecidos e quais elementos com cara de prévia ficaram **fora** da região lida. É o que responde "por que este anexo não foi visto?" sem expor conteúdo.

- Um cartão pode desenhar a prévia de um PDF como `<img>`. Se o nome do cartão traz a extensão, o tipo vem do nome; se a interface trunca o nome (sem extensão), a prévia é vinculada ao registro do PDF como representação visual. Em nenhum dos casos a prévia vai ao OCR.
- `change`, `paste` e `drop` alimentam o mesmo gerenciador. A seleção por input entra na composição; colagem e arraste só valem quando a ferramenta desenha o chip — o evento não é prova de anexação.
- Cada anexo tem identidade própria e estado explícito (`aguardando`, `lendo`, `analisando`, `pronto`, `vazio`, `erro`), com prazo real por tipo (25 s para imagem, 40 s para PDF). Texto e anexos presentes são consolidados em uma única classificação.
- Remover o arquivo pelo controle nativo da ferramenta retira o registro e suas detecções imediatamente: o clique no botão de remover é evidência direta e não depende de o cartão desmontar do DOM (é o que faltava no Copilot) nem de uma queda de contagem. O arquivo removido também não volta pela releitura do input, que costuma manter o `File` depois da remoção; o cartão que sobrevive ao clique não é recapturado como anexo novo. Um re-render que troca o nó, o nome ou a URL da miniatura mantém a contagem e **não** descarta resultado nenhum; a nova representação é religada ao mesmo registro. Um resultado atrasado da extração é descartado pela identidade da operação e pela presença do registro na composição. O aviso não tem botão de exclusão de anexo.
- O aviso é posicionado acima ou abaixo da área interativa do compositor, que inclui miniaturas, chips, o botão nativo de remover e o envio; ele nunca cobre a composição.

O build de diagnóstico aparece no console ao carregar a página (`[Sentinela] anexos · build 5.0.6-fix6`); a resposta de `DIAGNOSTICO_ANEXOS` traz também o `adaptador` em uso. O botão **Copiar diagnóstico** do popup recolhe o anel de eventos da aba ativa e copia o JSON — sem depender do console de desenvolvedor.

Diagnóstico sem conteúdo: com `diagnosticoAnexos` ligado em `chrome.storage.local`, o console mostra `[Sentinela][anexos]` com ferramenta, identificador técnico do anexo, tipo, estado anterior e novo, operação, geração da composição, motivo da transição e duração. As transições usam nomes estáveis — `ATTACH_DETECTED`, `FILE_CAPTURED`, `ANALYSIS_STARTED`, `ANALYSIS_COMPLETED`, `RESULT_APPLIED`, `RESULT_DISCARDED`, `ANALYSIS_FAILED` e `ATTACHMENT_REMOVED` —, além dos eventos da integração (`PREVIA_HTTP`, `REGIAO_ADAPTADOR`, `OBSERVACAO_AJUSTADA`, `BYTES_ESTRATEGIA`), e o mesmo anel de 200 eventos é devolvido pela mensagem `DIAGNOSTICO_ANEXOS`. Nenhum nome de arquivo, texto extraído, prompt ou URL entra nesses registros.

Nas **Opções** o colaborador informa o código de conexão, o departamento (escolhido na lista devolvida pelo servidor) e o identificador do colaborador — os três obrigatórios para sincronizar — e usa **Testar conexão**. O departamento é guardado também pelo `id`, então renomear uma área no painel não desvincula quem já estava configurado. Os domínios de IAs adicionadas no painel são autorizados na mesma gravação, via permissões opcionais de host.

=======
>>>>>>> 17700bdae11df52a23c83ea004d5a18fc7472289
## Comunicação e sincronização

| Rota | Uso |
| --- | --- |
| `GET /api/config/versao` | Consulta leve: versão da configuração e versão do código de conexão. |
| `GET /api/config` | Matriz de regras ativas, mensagens educativas, departamentos, IAs autorizadas e política de monitoramento. |
| `POST /api/alertas` | Registro do alerta (apenas metadados) com `evento_id` para idempotência. |
| `POST /api/dispositivos/registrar` | Contato da instalação: colaborador, departamento, versão da extensão. |
| `GET /detectores.js` | Entrega o mesmo motor usado pela extensão, servido do repositório. |

A extensão envia dois cabeçalhos: `X-API-Token` (código de conexão) e `X-Device-ID` (identificador aleatório da instalação). O CORS é restrito à origem `chrome-extension://` e a origens web declaradas explicitamente em `SENTINELA_CORS_ORIGINS`; `*` é descartado.

**Sincronização.** Um alarme de 1 minuto consulta `/api/config/versao`. Toda alteração relevante no painel (regra, departamento, mensagem, IA autorizada, monitoramento) grava uma nova versão em `configuracoes.config_versao`, com timestamp em nanossegundos. Só quando o valor muda a extensão baixa `/api/config` completo e atualiza o cache em `chrome.storage.local` — o poll normal trafega poucos bytes. O servidor mantém um cache curto da resposta (5 segundos por padrão, ajustável em `SENTINELA_CONFIG_CACHE`) e o invalida a cada gravação.

**Fila de alertas.** Se o servidor estiver indisponível, o alerta fica no `chrome.storage.local` e um segundo alarme tenta reenviar a cada minuto. Cada alerta carrega um `evento_id`; o servidor recusa a duplicação consultando o identificador e tratando violação de integridade, então uma retentativa não cria duas linhas na auditoria. Antes de enfileirar, a extensão sanea o payload (até 20 tipos detectados, campos com tamanho limitado).

**Dispositivos.** O painel classifica cada instalação como ativa, desatualizada (código de conexão anterior), sem sinal (24 horas sem contato) ou removida. Um dispositivo desconectado recebe `403` nas rotas autenticadas; ao salvar o código novo nas Opções, ele volta a ser aceito sem reinstalar a extensão, porque o servidor compara a versão do código.

## Tratamento dos dados e controle de acesso

**O que não é armazenado.** O conteúdo analisado (texto, colagem, imagem, PDF) permanece no navegador, é usado apenas para classificar e é descartado. Não existe tabela, campo ou log com o conteúdo enviado.

**Exportações.** O CSV é gerado em lotes e transmite todos os registros que correspondem aos filtros, sem limite fixo. O PDF, que precisa montar todas as páginas em memória, usa um teto de 20.000 registros e informa no próprio arquivo quando esse limite é atingido, indicando o CSV para a base completa.

**O que é armazenado.**

| Tabela | Conteúdo |
| --- | --- |
| `alertas` | `evento_id`, origem (`texto`, `colagem`, `imagem`, `pdf`, `anexo`), data e hora em UTC, site, departamento, colaborador, nível e decisão (`enviou` ou `cancelou`). |
| `alerta_itens` | Um registro por tipo detectado, com o risco do item e a área ilustrativa da regra. |
| `areas`, `regras`, `mensagens`, `sites_monitorados` | Configuração distribuída para a extensão. |
| `dispositivos`, `configuracoes` | Instalações conhecidas, código de conexão e versões. |
| `usuarios_admin`, `atividades_admin`, `regras_historico` | Contas do painel e trilha de auditoria administrativa. |

O alerta é associado ao **departamento do colaborador**, definido nas Opções da extensão a partir da lista cadastrada no painel. O identificador do colaborador é obrigatório: sem ele o servidor recusa o registro. A área que aparece nos itens é a da regra na matriz ilustrativa, não o departamento de quem enviou.

**Autenticação do painel.** Login por usuário e senha, com hash `scrypt` no banco (`usuarios_admin.senha_hash`). A sessão é um cookie `HttpOnly`, `SameSite=Lax` (`None` apenas no preview embutido), `Secure` em HTTPS, com validade de 8 horas. Cinco tentativas erradas bloqueiam a conta por 15 minutos, com o bloqueio persistido no Postgres — reiniciar a instância não o zera. O login também tem limite de 20 tentativas por IP a cada 15 minutos. Contas excluídas invalidam imediatamente as sessões abertas, e ações sensíveis exigem o superadmin inicial.

**Código de conexão.** É um par `URL do servidor|token`. O token fica em `configuracoes` (ou em `SENTINELA_API_TOKEN`, que tem prioridade) e é comparado com `hmac.compare_digest`. Ele autoriza apenas as rotas da extensão — não abre o painel, que depende de sessão. Renovar o código incrementa `api_token_versao`, o que marca os dispositivos antigos como desatualizados e permite desconectar uma instalação sem afetar as demais.

**Transporte e cabeçalhos.** `ProxyFix` recupera esquema e IP de origem atrás de proxy, e `SENTINELA_FORCAR_HTTPS` redireciona para HTTPS quando necessário. As respostas enviam `Content-Security-Policy` restritiva, `X-Frame-Options: DENY` fora do preview, `nosniff`, `Referrer-Policy` e HSTS em HTTPS. O limite de requisições cobre login, alertas (120 por minuto por IP) e download do ZIP (30 por minuto por IP).

## Permissões da extensão

| Permissão | Finalidade |
| --- | --- |
| `storage` | Guardar configuração sincronizada, código de conexão, identificação do colaborador e a fila de alertas em `chrome.storage.local`. |
| `offscreen` | Criar uma página isolada para rodar Tesseract.js e pdf.js sem depender do DOM do site. |
| `alarms` | Manter o poll de sincronização e a retentativa da fila a cada minuto, mesmo com a página fechada. |
| `scripting` | Injetar o detector nas IAs adicionadas pelo painel, depois que o domínio é autorizado nas Opções. |
| `optional_host_permissions: https://*/*` | Concedidas sob demanda, não na instalação: cobrem o servidor informado no código de conexão e os domínios das IAs adicionadas no painel, autorizados pelo colaborador ao salvar as Opções. A análise só roda em sites presentes na política do painel. |
| `content_scripts` | Declaração estática dos domínios suportados: ChatGPT, Gemini, Claude e Copilot. |
| `web_accessible_resources` | Disponibiliza apenas `sentinela-logo.svg` para a interface do aviso. |

A política de segurança da extensão (`content_security_policy.extension_pages`) permite `wasm-unsafe-eval`, necessário para o núcleo WebAssembly do Tesseract.js, e mantém `script-src` restrito à própria extensão. Nenhum código remoto é carregado em tempo de execução.

Os quatro chats declarados em `content_scripts` recebem o detector direto pela declaração do manifest, sem permissão ampla de host. Para qualquer outra IA cadastrada no painel, o acesso ao domínio é pedido ao colaborador no momento em que ele salva as Opções — o service worker confere a permissão antes de injetar o script e informa quando ela não foi concedida.

## Instalação da extensão

1. Baixe o ZIP pelo link de download no topo deste documento e extraia o arquivo.
2. Abra `chrome://extensions` (ou `edge://extensions`) e ative o **Modo do desenvolvedor**.
3. Escolha **Carregar sem compactação** e selecione a pasta `extensao` extraída.
4. Abra as **Opções** da extensão e cole o código de conexão fornecido pelo administrador do painel. O código já contém o endereço do servidor, no formato `URL|token`.
5. Escolha o departamento na lista carregada do servidor e informe o identificador do colaborador.
6. Use **Testar conexão** e confirme que a lista de departamentos foi carregada.

Na primeira gravação, os domínios das IAs autorizadas no painel são solicitados como permissões opcionais de host. Depois de autorizar, recarregue as abas dos chats já abertos para que o detector seja injetado. Ao atualizar o código local, recarregue a extensão em `chrome://extensions` para aplicar a nova versão.

## Licença e utilização

Projeto pessoal de portfólio, sem licença formal definida neste repositório. O código é publicado para avaliação técnica; consulte o autor antes de qualquer reutilização comercial.
