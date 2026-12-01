"""
Sentinela — acesso ao banco Postgres (Neon/Supabase).

Cria as tabelas, copia para o banco as regras de `dados/regras.json` (a matriz
do projeto), semeia as mensagens educativas e garante o administrador inicial.

A string de conexão vem de SENTINELA_DB_URL (ou DATABASE_URL), definida nas
variáveis de ambiente do serviço. Sem ela o servidor não inicia: não existe
mais banco local.

Todo acesso é feito com consultas parametrizadas por quem usa este módulo.
"""
import json
import os
import secrets
import time
from datetime import datetime, timedelta
from pathlib import Path

import psycopg
from psycopg.rows import dict_row
from werkzeug.security import generate_password_hash

import regras  # regras.AREAS e a semente vêm de dados/regras.json
import seed

# Banco da nuvem. Aceita também o nome DATABASE_URL, usado por vários painéis
# de hospedagem.
URL_BANCO = (
    os.environ.get("SENTINELA_DB_URL") or os.environ.get("DATABASE_URL") or ""
).strip()

ERROS_INTEGRIDADE = (psycopg.errors.IntegrityError,)


def hash_senha(senha: str) -> str:
    """Gera o hash scrypt da senha; o texto puro nunca vai para o banco."""
    return generate_password_hash(senha, method="scrypt")


def senha_ja_hasheada(valor: str) -> bool:
    """Reconhece os formatos de hash aceitos pelo Werkzeug."""
    return str(valor or "").startswith(("scrypt:", "pbkdf2:", "argon2:"))


NIVEIS = ("baixo", "medio", "alto")
# Mensagens também cobrem o estado sem detecções, que não é um nível de alerta.
NIVEIS_MENSAGEM = ("baixo", "sem_deteccao", "medio", "alto")
ACOES = ("enviou", "cancelou")
TIPOS_REGRA = ("regex", "palavra-chave")
ORIGENS = ("texto", "colagem", "imagem", "pdf", "anexo")

# Versão da matriz. Ao subir a versão, o seed atualiza regras existentes sem
# apagar regras criadas no painel.
VERSAO_MATRIZ = "5.1"

# A fonte da matriz no servidor é `dados/regras.json`; a prévia React usa
# `dados/regras-publicas.json`, somente com nomes e níveis, sem os padrões.
AREAS = regras.AREAS
CAMINHO_MENSAGENS = Path(__file__).resolve().parent / "dados" / "mensagens.json"
CAMINHO_SITES = Path(__file__).resolve().parent / "dados" / "sites.json"

# Texto usado pela versão 2.1. Bancos antigos são atualizados para a mensagem
# nova apenas enquanto o administrador não tiver editado o texto.
MENSAGEM_BAIXO_ANTERIOR = (
    "Não foram identificados os tipos de informações corporativas analisados pelo sistema. "
    "Ainda assim, revise o conteúdo antes de compartilhá-lo."
)

# Textos usados até a versão 2.9. A atualização só ocorre enquanto o texto ainda
# for o padrão; mensagens personalizadas no painel nunca são sobrescritas.
MENSAGENS_DA_VERSAO_ANTERIOR = {
    "baixo": (
        "Nenhum dado de risco médio ou alto foi identificado neste conteúdo. Revise antes de "
        "compartilhar: o envio fica registrado no painel de governança."
    ),
    "medio": (
        "Esta informação contém dados internos que podem apresentar riscos à empresa. Evite "
        "compartilhar informações desnecessárias e verifique as regras de uso de IA da empresa "
        "antes do compartilhamento."
    ),
    "alto": (
        "Esta informação contém dados confidenciais, pessoais, estratégicos ou relacionados à "
        "segurança da empresa. Não compartilhe com uma IA pública. Remova os dados sensíveis ou "
        "utilize uma ferramenta de IA corporativa autorizada."
    ),
}

# Textos usados até a versão 2.9.1. A atualização só ocorre enquanto o texto ainda
# for o padrão; mensagens personalizadas no painel nunca são sobrescritas.
MENSAGENS_DA_VERSAO_2_9 = {
    "baixo": "Foram identificados dados de baixo risco. Revise o conteúdo e compartilhe apenas o necessário.",
    "medio": "Este conteúdo contém dados internos da empresa. Compartilhe apenas o necessário e consulte a política de uso de IA antes de enviar.",
    "alto": "Este conteúdo contém dados confidenciais ou sensíveis. Não envie para uma IA pública. Remova as informações sensíveis ou use uma ferramenta corporativa autorizada.",
}

# Textos usados até a versão 4.0.7. Só são substituídos enquanto ainda forem
# exatamente os padrões antigos, sem tocar em mensagens personalizadas.
MENSAGENS_DA_VERSAO_5 = {
    "baixo": "Vale uma revisão rápida antes de enviar.",
    "sem_deteccao": "Nenhum dado sensível detectado.",
    "medio": "Compartilhe só o necessário e confira a política de uso de IA antes de enviar.",
    "alto": "Remova os dados sensíveis antes de enviar.",
}

# Nomes de regras padrão que mudaram sem alterar o identificador da regra.
# A atualização preserva o histórico e só atinge o nome exato da versão anterior.
RENOMEACOES_DE_REGRAS = {
    "Nome de conta ou setor": "Nome de conta ou departamento",
    "Nome do funcionário": "Nome do colaborador",
}

# Riscos da matriz 5.0, antes da revisão 5.1. A migração de risco usa esta
# lista para reconhecer o que ainda é valor padrão; um nível diferente deste
# foi escolhido no painel e não pode ser sobrescrito pelo seed.
RISCOS_5_0 = {
    "CPF": "alto",
    "Nome do colaborador": "baixo",
    "Cargo ou função": "baixo",
    "Salário": "alto",
    "Dados bancários": "alto",
    "Documento de identidade": "alto",
    "Data de nascimento": "medio",
    "Endereço residencial": "medio",
    "Dados de saúde": "alto",
    "Avaliação de desempenho": "medio",
    "Nome de conta ou departamento": "baixo",
    "Valor de despesa": "medio",
    "Orçamento interno": "medio",
    "Faturamento": "alto",
    "Dados bancários da empresa": "alto",
    "Nota fiscal ou pedido": "medio",
    "Previsão de resultados": "alto",
    "Nome de software": "baixo",
    "Mensagem de erro genérica": "baixo",
    "Endereço de servidor interno": "medio",
    "Código-fonte interno": "alto",
    "Senha ou credencial": "alto",
    "Token ou chave de API": "alto",
    "Chave privada": "alto",
    "String de conexão": "alto",
    "URL com token de sessão": "alto",
    "Credencial em URL": "alto",
    "Documento confidencial": "medio",
    "Código de verificação ou MFA": "alto",
    "Dump ou backup de banco": "alto",
    "Dados de clientes": "alto",
    "Acesso remoto ou VPN": "alto",
    "Relatório de vulnerabilidade": "medio",
    "Arquivo de ambiente": "medio",
    "Nome de fornecedor": "baixo",
    "Número de contrato": "medio",
    "Valor de contrato": "alto",
    "Cláusulas contratuais": "alto",
    "Processo judicial": "alto",
    "Nome de projeto interno": "medio",
    "Cronograma de projeto": "medio",
    "Produto não lançado": "alto",
    "Estratégia de negócio": "alto",
    "Precificação ou proposta": "alto",
}

MENSAGENS_PADRAO = json.loads(CAMINHO_MENSAGENS.read_text(encoding="utf-8"))
SITES_MONITORADOS = json.loads(CAMINHO_SITES.read_text(encoding="utf-8"))["sites"]
SITES_PADRAO = [site["id"] for site in SITES_MONITORADOS]

# Esquema do banco, no dialeto do Postgres. O servidor cria as tabelas sozinho
# no primeiro acesso: não é preciso rodar SQL na mão.
ESQUEMA_POSTGRES = """
CREATE TABLE IF NOT EXISTS areas (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    nome text NOT NULL UNIQUE,
    descricao text
);

CREATE TABLE IF NOT EXISTS regras (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    area_id integer NOT NULL REFERENCES areas(id) ON DELETE CASCADE,
    nome text NOT NULL,
    tipo text NOT NULL CHECK (tipo IN ('regex', 'palavra-chave')),
    padrao text NOT NULL,
    risco text NOT NULL CHECK (risco IN ('baixo', 'medio', 'alto')),
    risco_personalizado integer NOT NULL DEFAULT 0 CHECK (risco_personalizado IN (0, 1)),
    ativo integer NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
    categoria text
);

CREATE INDEX IF NOT EXISTS idx_regras_area ON regras(area_id);

CREATE TABLE IF NOT EXISTS mensagens (
    nivel text PRIMARY KEY CHECK (nivel IN ('baixo', 'sem_deteccao', 'medio', 'alto')),
    texto text NOT NULL
);

CREATE TABLE IF NOT EXISTS alertas (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    evento_id text,
    origem text NOT NULL DEFAULT 'texto',
    data_hora text NOT NULL,
    site text NOT NULL,
    departamento text NOT NULL,
    colaborador text,
    nivel_risco text NOT NULL CHECK (nivel_risco IN ('baixo', 'medio', 'alto')),
    acao text NOT NULL CHECK (acao IN ('enviou', 'cancelou'))
);

CREATE INDEX IF NOT EXISTS idx_alertas_data ON alertas(data_hora DESC);
-- Os filtros do painel combinam departamento ou nível com o período. O índice
-- composto atende os dois critérios e substitui o índice de uma coluna só.
CREATE INDEX IF NOT EXISTS idx_alertas_departamento_data ON alertas(departamento, data_hora DESC);
CREATE INDEX IF NOT EXISTS idx_alertas_nivel_data ON alertas(nivel_risco, data_hora DESC);

CREATE TABLE IF NOT EXISTS alerta_itens (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    alerta_id integer NOT NULL REFERENCES alertas(id) ON DELETE CASCADE,
    tipo_detectado text NOT NULL,
    risco text NOT NULL CHECK (risco IN ('baixo', 'medio', 'alto')),
    area text
);

CREATE INDEX IF NOT EXISTS idx_itens_alerta ON alerta_itens(alerta_id);

CREATE TABLE IF NOT EXISTS usuarios_admin (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    usuario text NOT NULL UNIQUE,
    senha_hash text NOT NULL,
    criado_em text NOT NULL,
    tentativas_falhas integer NOT NULL DEFAULT 0,
    bloqueado_ate text,
    superadmin integer NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS dispositivos (
    id text PRIMARY KEY,
    colaborador text,
    setor text,
    versao text,
    codigo_versao integer NOT NULL DEFAULT 1,
    ativo integer NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
    removido_em text,
    primeiro_visto text NOT NULL,
    ultimo_visto text NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dispositivos_ultimo_visto ON dispositivos(ultimo_visto DESC);
CREATE INDEX IF NOT EXISTS idx_dispositivos_codigo ON dispositivos(codigo_versao);

CREATE TABLE IF NOT EXISTS sites_monitorados (
    id text PRIMARY KEY,
    nome text NOT NULL,
    hosts text NOT NULL,
    campos text NOT NULL,
    enviar text NOT NULL,
    padrao integer NOT NULL DEFAULT 0 CHECK (padrao IN (0, 1)),
    criado_em text NOT NULL,
    atualizado_em text NOT NULL
);

CREATE TABLE IF NOT EXISTS schema_migrations (
    versao text PRIMARY KEY,
    aplicada_em text NOT NULL
);

CREATE TABLE IF NOT EXISTS configuracoes (
    chave text PRIMARY KEY,
    valor text NOT NULL
);

CREATE TABLE IF NOT EXISTS atividades_admin (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    admin_id integer REFERENCES usuarios_admin(id) ON DELETE SET NULL,
    usuario text NOT NULL,
    acao text NOT NULL,
    entidade text NOT NULL,
    descricao text NOT NULL,
    criado_em text NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_atividades_admin_criado
    ON atividades_admin(criado_em DESC);

CREATE TABLE IF NOT EXISTS regras_historico (
    id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
    regra_id integer NOT NULL,
    regra_nome text NOT NULL,
    admin_id integer,
    usuario text NOT NULL,
    acao text NOT NULL,
    antes text,
    depois text,
    criado_em text NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_regras_historico_regra
    ON regras_historico(regra_id, criado_em DESC);
"""


def _traduzir_sql(texto: str, parametros) -> str:
    """Ajusta o SQL do projeto para o dialeto do Postgres.

    Só duas construções precisam de tradução: `GROUP_CONCAT(x, sep)` vira
    `string_agg(x, sep)` e o marcador `?` vira `%s`. Em consultas com
    parâmetros, o sinal `%` literal do texto (por exemplo em um LIKE '%termo%')
    precisa ser duplicado para o psycopg.
    """
    texto = texto.replace("GROUP_CONCAT(", "string_agg(")
    if parametros:
        texto = texto.replace("%", "%%")
    return texto.replace("?", "%s")


class _Cursor:
    """Cursor do psycopg com os métodos usados pelo projeto."""

    def __init__(self, cursor):
        self._cursor = cursor
        self.rowcount = getattr(cursor, "rowcount", -1)

    def fetchone(self):
        return self._cursor.fetchone()

    def fetchall(self):
        return self._cursor.fetchall()

    def __iter__(self):
        return iter(self._cursor)


class _Conexao:
    """Conexão com execute/executemany/commit/rollback/close usados pelo projeto."""

    def __init__(self, conexao):
        self._conexao = conexao

    def execute(self, sql: str, parametros=None) -> _Cursor:
        cursor = self._conexao.cursor()
        consulta = _traduzir_sql(sql, parametros)
        if parametros is None:
            cursor.execute(consulta)
        else:
            cursor.execute(consulta, parametros)
        return _Cursor(cursor)

    def executemany(self, sql: str, sequencia) -> _Cursor:
        cursor = self._conexao.cursor()
        cursor.executemany(_traduzir_sql(sql, sequencia), sequencia)
        return _Cursor(cursor)

    def executescript(self, script: str) -> None:
        # O psycopg executa um comando por vez: o script de criação das tabelas
        # é enviado separado por ponto e vírgula.
        for comando in script.split(";"):
            if comando.strip():
                self.execute(comando)

    def commit(self) -> None:
        self._conexao.commit()

    def rollback(self) -> None:
        self._conexao.rollback()

    def close(self) -> None:
        self._conexao.close()


def conectar() -> _Conexao:
    """Abre a conexão com o Postgres, com as linhas acessíveis por nome."""
    if not URL_BANCO:
        raise RuntimeError(
            "SENTINELA_DB_URL não está definido. Copie a string de conexão do "
            "Postgres (Neon/Supabase) para as variáveis de ambiente do serviço."
        )
    return _Conexao(
        psycopg.connect(
            URL_BANCO,
            row_factory=dict_row,
            connect_timeout=15,
            # O pooler do Supabase (porta 6543) recusa prepared statements.
            prepare_threshold=None,
        )
    )


def inserir_id(conexao_aberta: _Conexao, sql: str, parametros) -> int:
    """Executa um INSERT e devolve o id criado (RETURNING id)."""
    cursor = conexao_aberta.execute(
        sql.rstrip().rstrip(";") + " RETURNING id", parametros
    )
    linha = cursor.fetchone()
    return linha["id"] if linha else None


# Migrações versionadas. O esquema base é idempotente; as seguintes cobrem
# bancos criados por versões anteriores. Nunca edite uma migração já publicada:
# acrescente uma nova.
MIGRACOES = [
    (
        "2026_11_26_regras_globais",
        """
        ALTER TABLE regras ADD COLUMN IF NOT EXISTS categoria text;
        ALTER TABLE regras ALTER COLUMN area_id DROP NOT NULL;
        ALTER TABLE regras DROP CONSTRAINT IF EXISTS regras_area_id_fkey;
        ALTER TABLE regras
            ADD CONSTRAINT regras_area_id_fkey
            FOREIGN KEY (area_id) REFERENCES areas(id) ON DELETE SET NULL;
        """,
    ),
    (
        "002_alertas_evento_origem_ip",
        """
        ALTER TABLE alertas ADD COLUMN IF NOT EXISTS evento_id text;
        ALTER TABLE alertas ADD COLUMN IF NOT EXISTS origem text NOT NULL DEFAULT 'texto';
        ALTER TABLE alertas ADD COLUMN IF NOT EXISTS ip text;
        DELETE FROM alertas a
            USING alertas b
            WHERE a.evento_id IS NOT NULL
              AND a.evento_id = b.evento_id
              AND a.id > b.id;
        CREATE UNIQUE INDEX IF NOT EXISTS idx_alertas_evento ON alertas(evento_id)
            WHERE evento_id IS NOT NULL;
        """,
    ),
    (
        "003_login_lockout",
        """
        ALTER TABLE usuarios_admin ADD COLUMN IF NOT EXISTS tentativas_falhas integer NOT NULL DEFAULT 0;
        ALTER TABLE usuarios_admin ADD COLUMN IF NOT EXISTS bloqueado_ate text;
        """,
    ),
    (
        "004_superadmin_dispositivos_e_versao",
        """
        ALTER TABLE usuarios_admin ADD COLUMN IF NOT EXISTS superadmin integer NOT NULL DEFAULT 0;
        UPDATE usuarios_admin SET superadmin = 1
            WHERE id = (SELECT MIN(id) FROM usuarios_admin)
              AND NOT EXISTS (SELECT 1 FROM usuarios_admin WHERE superadmin = 1);

        CREATE TABLE IF NOT EXISTS dispositivos (
            id text PRIMARY KEY,
            setor text,
            ip text,
            versao text,
            codigo_versao integer NOT NULL DEFAULT 1,
            ativo integer NOT NULL DEFAULT 1 CHECK (ativo IN (0, 1)),
            primeiro_visto text NOT NULL,
            ultimo_visto text NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_dispositivos_ultimo_visto ON dispositivos(ultimo_visto DESC);
        CREATE INDEX IF NOT EXISTS idx_dispositivos_codigo ON dispositivos(codigo_versao);

        INSERT INTO configuracoes (chave, valor) VALUES ('api_token_versao', '1')
            ON CONFLICT(chave) DO NOTHING;
        INSERT INTO configuracoes (chave, valor) VALUES ('config_versao', '1')
            ON CONFLICT(chave) DO NOTHING;
        """,
    ),
    (
        "005_sites_editaveis_e_colaborador_dispositivo",
        """
        ALTER TABLE dispositivos ADD COLUMN IF NOT EXISTS colaborador text;

        CREATE TABLE IF NOT EXISTS sites_monitorados (
            id text PRIMARY KEY,
            nome text NOT NULL,
            hosts text NOT NULL,
            campos text NOT NULL,
            enviar text NOT NULL,
            padrao integer NOT NULL DEFAULT 0 CHECK (padrao IN (0, 1)),
            criado_em text NOT NULL,
            atualizado_em text NOT NULL
        );
        """,
    ),
    (
        "006_mensagem_sem_deteccao",
        """
        ALTER TABLE mensagens DROP CONSTRAINT IF EXISTS mensagens_nivel_check;
        ALTER TABLE mensagens ADD CONSTRAINT mensagens_nivel_check
            CHECK (nivel IN ('baixo', 'sem_deteccao', 'medio', 'alto'));
        """,
    ),
    (
        "007_atividades_admin",
        """
        CREATE TABLE IF NOT EXISTS atividades_admin (
            id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            admin_id integer REFERENCES usuarios_admin(id) ON DELETE SET NULL,
            usuario text NOT NULL,
            acao text NOT NULL,
            entidade text NOT NULL,
            descricao text NOT NULL,
            criado_em text NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_atividades_admin_criado
            ON atividades_admin(criado_em DESC);
        """,
    ),
    (
        "008_status_dispositivos",
        """
        ALTER TABLE dispositivos ADD COLUMN IF NOT EXISTS removido_em text;
        """,
    ),
    (
        "009_remover_ip",
        """
        ALTER TABLE alertas DROP COLUMN IF EXISTS ip;
        ALTER TABLE dispositivos DROP COLUMN IF EXISTS ip;
        """,
    ),
    (
        "010_renomear_regra_endereco_interno",
        """
        UPDATE regras SET nome = 'Endereço de servidor interno'
            WHERE nome = 'IP ou servidor interno';
        """,
    ),
    (
        "011_historico_regras",
        """
        CREATE TABLE IF NOT EXISTS regras_historico (
            id integer GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            regra_id integer NOT NULL,
            regra_nome text NOT NULL,
            admin_id integer,
            usuario text NOT NULL,
            acao text NOT NULL,
            antes text,
            depois text,
            criado_em text NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_regras_historico_regra
            ON regras_historico(regra_id, criado_em DESC);
        """,
    ),
    (
        "010_indices_compostos_alertas",
        """
        -- Consultas reais do painel: listagem/exportação filtram por
        -- departamento ou nível junto com data_hora, e os indicadores varrem
        -- a mesma combinação. Os índices de uma coluna só passam a ser
        -- redundantes (são prefixo dos compostos) e saem para não pesar na
        -- inserção de alertas.
        CREATE INDEX IF NOT EXISTS idx_alertas_departamento_data
            ON alertas(departamento, data_hora DESC);
        CREATE INDEX IF NOT EXISTS idx_alertas_nivel_data
            ON alertas(nivel_risco, data_hora DESC);
        DROP INDEX IF EXISTS idx_alertas_departamento;
        DROP INDEX IF EXISTS idx_alertas_nivel;
        """,
    ),
    (
        "012_risco_personalizado",
        """
        -- Distingue o risco que ainda é o padrão da matriz do risco definido
        -- deliberadamente no painel. O seed da revisão 5.1 só atualiza os
        -- padrões e preserva personalizações.
        ALTER TABLE regras ADD COLUMN IF NOT EXISTS risco_personalizado integer
            NOT NULL DEFAULT 0 CHECK (risco_personalizado IN (0, 1));
        """,
    ),
]


def _aplicar_migracoes(conexao_aberta: _Conexao) -> None:
    """Aplica migrações uma única vez, registrando a versão no banco.

    O esquema base é sempre idempotente; as migrações cobrem colunas que não
    existiam em bancos antigos. A versão 001 é registrada à parte para não
    executar o esquema duas vezes.
    """
    conexao_aberta.executescript(ESQUEMA_POSTGRES)
    base = conexao_aberta.execute(
        "SELECT 1 FROM schema_migrations WHERE versao = ?", ("001_esquema_base",)
    ).fetchone()
    if base is None:
        conexao_aberta.execute(
            "INSERT INTO schema_migrations (versao, aplicada_em) VALUES (?, ?)",
            ("001_esquema_base", datetime.utcnow().isoformat(timespec="seconds")),
        )
    for versao, sql in MIGRACOES:
        existente = conexao_aberta.execute(
            "SELECT 1 FROM schema_migrations WHERE versao = ?", (versao,)
        ).fetchone()
        if existente:
            continue
        conexao_aberta.executescript(sql)
        conexao_aberta.execute(
            "INSERT INTO schema_migrations (versao, aplicada_em) VALUES (?, ?)",
            (versao, datetime.utcnow().isoformat(timespec="seconds")),
        )


def _semear_matriz(conexao_aberta: _Conexao, forcar_atualizacao: bool) -> None:
    """Copia para o banco as áreas e regras que nascem em dados/regras.json.

    A semente é descartada depois da publicação, para o processo não guardar
    uma segunda cópia da matriz: a tabela regras é a fonte única.
    """
    if forcar_atualizacao:
        # Migração única: um risco diferente do padrão 5.0 veio do painel e
        # passa a ser tratado como personalizado. A marca evita repetir a
        # dedução em versões futuras, quando o banco já estará no padrão novo.
        migrada = conexao_aberta.execute(
            "SELECT 1 FROM configuracoes WHERE chave = 'migracao_risco_5_1'"
        ).fetchone()
        if migrada is None:
            for nome, risco_anterior in RISCOS_5_0.items():
                conexao_aberta.execute(
                    "UPDATE regras SET risco_personalizado = 1 WHERE nome = ? AND risco <> ?",
                    (nome, risco_anterior),
                )
            conexao_aberta.execute(
                "INSERT INTO configuracoes (chave, valor) VALUES ('migracao_risco_5_1', '1') "
                "ON CONFLICT(chave) DO NOTHING"
            )

    regras_de_seed = {}
    for regra in seed.listar():
        regras_de_seed.setdefault(regra["area"], []).append(regra)

    for area in AREAS:
        linha = conexao_aberta.execute(
            "SELECT id FROM areas WHERE nome = ?", (area["nome"],)
        ).fetchone()
        if linha is None:
            area_id = inserir_id(
                conexao_aberta,
                "INSERT INTO areas (nome, descricao) VALUES (?, ?)",
                (area["nome"], area["descricao"]),
            )
        else:
            area_id = linha["id"]
            if forcar_atualizacao:
                conexao_aberta.execute(
                    "UPDATE areas SET descricao = ? WHERE id = ?",
                    (area["descricao"], area_id),
                )

        for regra in regras_de_seed.get(area["nome"], []):
            existente = conexao_aberta.execute(
                """
                SELECT id, risco, risco_personalizado, categoria
                FROM regras WHERE area_id = ? AND nome = ?
                """,
                (area_id, regra["nome"]),
            ).fetchone()
            if existente is None:
                conexao_aberta.execute(
                    """
                    INSERT INTO regras
                        (area_id, nome, tipo, padrao, risco, ativo, categoria)
                    VALUES (?, ?, ?, ?, ?, 1, ?)
                    """,
                    (
                        area_id,
                        regra["nome"],
                        regra["tipo"],
                        regra["padrao"],
                        regra["risco"],
                        regra.get("categoria"),
                    ),
                )
            elif forcar_atualizacao:
                # Revisão 5.1: a atualização de versão muda apenas o nível de
                # risco. Tipo, termos e categoria continuam como estão no banco
                # para não desfazer personalizações administrativas.
                conexao_aberta.execute(
                    "UPDATE regras SET risco = ? WHERE id = ? AND risco_personalizado = 0",
                    (regra["risco"], existente["id"]),
                )

            # Bancos criados antes da coluna de categoria ficaram com as regras
            # sem classificação. Preenche apenas o vazio: uma categoria já
            # definida pelo administrador não é sobrescrita.
            if existente is not None and not (existente.get("categoria") or "").strip():
                if regra.get("categoria"):
                    conexao_aberta.execute(
                        """
                        UPDATE regras SET categoria = ?
                        WHERE id = ? AND (categoria IS NULL OR TRIM(categoria) = '')
                        """,
                        (regra["categoria"], existente["id"]),
                    )


def _atualizar_descricoes_departamentos(conexao_aberta: _Conexao) -> None:
    """Atualiza apenas descrições que ainda são o texto padrão antigo.

    Assim a correção editorial chega aos bancos existentes sem sobrescrever
    uma descrição personalizada pelo administrador.
    """
    textos = (
        (
            "RH",
            "Dados pessoais, documentos, remuneração e vínculos de colaboradores. Acesso restrito ao time de pessoas.",
            "Dados pessoais, documentos, remuneração e vínculos dos colaboradores. Compartilhamento restrito ao RH.",
        ),
        (
            "Financeiro",
            "Valores, orçamento e resultados da companhia. Publicação somente em canais aprovados.",
            "Valores, orçamento e resultados da empresa. Publicação somente em canais aprovados.",
        ),
        (
            "TI",
            "Infraestrutura, credenciais e código proprietário. Nunca deve ser colado em ferramentas externas.",
            "Infraestrutura, credenciais e código proprietário. Não devem ser colados em ferramentas externas.",
        ),
        (
            "Segurança da Informação",
            "As causas mais comuns de incidentes: credenciais expostas, backups, dados de clientes e informação marcada como confidencial.",
            "Credenciais, backups, dados de clientes e informação marcada como confidencial. Compartilhamento somente em canais aprovados pela segurança.",
        ),
        (
            "Projetos e Estratégias",
            "Roadmap, lançamentos e movimentos competitivos. Informação estratégica antes do anúncio oficial.",
            "Roadmap, lançamentos e movimentos competitivos. Informação estratégica não deve circular antes do anúncio oficial.",
        ),
    )
    for nome, antigo, novo in textos:
        conexao_aberta.execute(
            "UPDATE areas SET descricao = ? WHERE nome = ? AND descricao = ?",
            (novo, nome, antigo),
        )


def _sites_excluidos(conexao_aberta: _Conexao) -> set[str]:
    """IDs de IAs padrão removidas pelo painel e que não devem voltar no seed."""
    linha = conexao_aberta.execute(
        "SELECT valor FROM configuracoes WHERE chave = 'sites_excluidos'"
    ).fetchone()
    if not linha:
        return set()
    try:
        valores = json.loads(linha["valor"])
    except (TypeError, ValueError):
        return set()
    if not isinstance(valores, list):
        return set()
    return {str(valor) for valor in valores if valor}


def _semear_sites(conexao_aberta: _Conexao) -> None:
    """Garante no banco os chats conhecidos do catálogo.

    Os sites padrão podem ter nome/URL editados ou ser excluídos no painel. Por
    isso o seed usa DO NOTHING e respeita a lista de exclusões: ele cria o que
    falta, mas não desfaz uma edição ou exclusão do cliente.
    """
    agora = datetime.now().isoformat(timespec="seconds")
    excluidos = _sites_excluidos(conexao_aberta)
    for site in SITES_MONITORADOS:
        if site["id"] in excluidos:
            continue
        conexao_aberta.execute(
            """
            INSERT INTO sites_monitorados
                (id, nome, hosts, campos, enviar, padrao, criado_em, atualizado_em)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(id) DO NOTHING
            """,
            (
                site["id"],
                site["nome"],
                json.dumps(site["hosts"], ensure_ascii=False),
                json.dumps(site.get("campos", []), ensure_ascii=False),
                json.dumps(site.get("enviar", []), ensure_ascii=False),
                agora,
                agora,
            ),
        )


def _migrar_senhas_em_texto(conexao_aberta: _Conexao) -> None:
    """Converte senhas antigas gravadas sem hash para scrypt.

    O sistema sempre criou hash, mas esta migration cobre bancos importados de
    versões anteriores ou de outro sistema. Depois dela, nenhuma linha guarda
    a senha legível.
    """
    linhas = conexao_aberta.execute(
        "SELECT id, senha_hash FROM usuarios_admin"
    ).fetchall()
    for linha in linhas:
        valor = linha["senha_hash"] or ""
        if valor and not senha_ja_hasheada(valor):
            conexao_aberta.execute(
                "UPDATE usuarios_admin SET senha_hash = ? WHERE id = ?",
                (hash_senha(valor), linha["id"]),
            )


def inicializar_banco(usuario: str, senha: str) -> None:
    """Cria o esquema, sincroniza a matriz e garante o administrador inicial."""
    conexao_aberta = conectar()
    try:
        # Serializa a inicialização entre instâncias do Render/Cloud Run. Sem isso,
        # dois cold starts poderiam tentar semear o banco ao mesmo tempo.
        conexao_aberta.execute("SELECT pg_advisory_xact_lock(728028)")
        _aplicar_migracoes(conexao_aberta)
        _semear_sites(conexao_aberta)

        for nome_antigo, nome_novo in RENOMEACOES_DE_REGRAS.items():
            conexao_aberta.execute(
                "UPDATE regras SET nome = ? WHERE nome = ?", (nome_novo, nome_antigo)
            )

        versao = conexao_aberta.execute(
            "SELECT valor FROM configuracoes WHERE chave = 'matriz_versao'"
        ).fetchone()
        atualizar = versao is None or versao["valor"] != VERSAO_MATRIZ
        _semear_matriz(conexao_aberta, atualizar)
        _atualizar_descricoes_departamentos(conexao_aberta)
        seed.limpar()

        if atualizar:
            conexao_aberta.execute(
                """
                INSERT INTO configuracoes (chave, valor) VALUES ('matriz_versao', ?)
                ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor
                """,
                (VERSAO_MATRIZ,),
            )

        # Mensagens padrão são sincronizadas em toda inicialização. A atualização
        # só atinge textos que ainda são exatamente os padrões antigos, então uma
        # mensagem personalizada no painel nunca é sobrescrita.
        for nivel, texto in MENSAGENS_PADRAO.items():
            conexao_aberta.execute(
                """
                INSERT INTO mensagens (nivel, texto) VALUES (?, ?)
                ON CONFLICT(nivel) DO NOTHING
                """,
                (nivel, texto),
            )

        conexao_aberta.execute(
            "UPDATE mensagens SET texto = ? WHERE nivel = 'baixo' AND texto = ?",
            (MENSAGENS_PADRAO["baixo"], MENSAGEM_BAIXO_ANTERIOR),
        )
        for nivel, texto_anterior in MENSAGENS_DA_VERSAO_ANTERIOR.items():
            conexao_aberta.execute(
                "UPDATE mensagens SET texto = ? WHERE nivel = ? AND texto = ?",
                (MENSAGENS_PADRAO[nivel], nivel, texto_anterior),
            )
        for nivel, texto_anterior in MENSAGENS_DA_VERSAO_2_9.items():
            conexao_aberta.execute(
                "UPDATE mensagens SET texto = ? WHERE nivel = ? AND texto = ?",
                (MENSAGENS_PADRAO[nivel], nivel, texto_anterior),
            )
        for nivel, texto_anterior in MENSAGENS_DA_VERSAO_5.items():
            conexao_aberta.execute(
                "UPDATE mensagens SET texto = ? WHERE nivel = ? AND texto = ?",
                (MENSAGENS_PADRAO[nivel], nivel, texto_anterior),
            )

        # Textos antigos que circularam em bancos de demonstração. O LIKE cobre
        # variações do mesmo aviso sem tocar em mensagens personalizadas.
        conexao_aberta.execute(
            "UPDATE mensagens SET texto = ? WHERE nivel = 'baixo' AND texto LIKE 'Nenhum dado crítico detectado%'",
            (MENSAGENS_PADRAO["baixo"],),
        )
        conexao_aberta.execute(
            "UPDATE mensagens SET texto = ? WHERE nivel = 'alto' AND texto = ?",
            (MENSAGENS_PADRAO["alto"], "Não compartilhe este conteúdo."),
        )

        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("limiar_gargalo", "30"),
        )

        # Política de monitoramento definida no painel. A extensão recebe
        # estes valores em /api/config; não há mais interruptor local.
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("monitoramento_ativo", "1"),
        )
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("sites_ativos", json.dumps(SITES_PADRAO)),
        )

        # 2.2: código de conexão usado pelas extensões quando o servidor está
        # publicado na internet. Gerado uma vez e guardado no banco.
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("api_token", secrets.token_urlsafe(32)),
        )
        # Versão do código: aumenta a cada renovação para o painel identificar
        # quais dispositivos ainda usam o código anterior.
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("api_token_versao", "1"),
        )
        # Muda sempre que regra, área, mensagem ou política é alterada. A
        # extensão compara esta versão antes de baixar a matriz inteira.
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO NOTHING
            """,
            ("config_versao", "1"),
        )

        existente = conexao_aberta.execute(
            "SELECT id, superadmin FROM usuarios_admin WHERE LOWER(usuario) = LOWER(?)",
            (usuario,),
        ).fetchone()
        if not existente:
            conexao_aberta.execute(
                """
                INSERT INTO usuarios_admin (usuario, senha_hash, criado_em, superadmin)
                VALUES (?, ?, ?, 1)
                """,
                (usuario, hash_senha(senha), datetime.now().isoformat(timespec="seconds")),
            )
        elif not existente.get("superadmin"):
            # Bancos antigos recebem a coluna pela migração; só promovemos o
            # administrador inicial se ainda não houver nenhum superadmin.
            superadmin = conexao_aberta.execute(
                "SELECT id FROM usuarios_admin WHERE superadmin = 1 LIMIT 1"
            ).fetchone()
            if not superadmin:
                conexao_aberta.execute(
                    "UPDATE usuarios_admin SET superadmin = 1 WHERE id = ?",
                    (existente["id"],),
                )

        _migrar_senhas_em_texto(conexao_aberta)
        conexao_aberta.commit()
    finally:
        conexao_aberta.close()


def verificar_conexao() -> bool:
    """Confirma que o Postgres responde; usado pelo health check completo."""
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute("SELECT 1").fetchone()
        return True
    finally:
        conexao_aberta.close()


def ler_configuracao(chave: str, padrao: str = "") -> str:
    """Lê um valor da tabela de configurações."""
    conexao_aberta = conectar()
    try:
        linha = conexao_aberta.execute(
            "SELECT valor FROM configuracoes WHERE chave = ?", (chave,)
        ).fetchone()
        return linha["valor"] if linha else padrao
    finally:
        conexao_aberta.close()


def gravar_configuracao(chave: str, valor: str) -> None:
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute(
            """
            INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
            ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor
            """,
            (chave, valor),
        )
        conexao_aberta.commit()
    finally:
        conexao_aberta.close()


def token_api() -> str:
    """Código de conexão que as extensões enviam para o servidor."""
    return ler_configuracao("api_token")


def token_versao_api() -> int:
    """Versão do código de conexão, usada para classificar dispositivos."""
    try:
        return int(ler_configuracao("api_token_versao", "1"))
    except (TypeError, ValueError):
        return 1


def _site_da_linha(linha) -> dict:
    item = dict(linha)
    for campo in ("hosts", "campos", "enviar"):
        try:
            valor = json.loads(item.get(campo) or "[]")
        except (TypeError, ValueError):
            valor = []
        item[campo] = valor if isinstance(valor, list) else []
    item["padrao"] = bool(item.get("padrao"))
    return item


def listar_sites() -> list:
    """Catálogo de chats monitoráveis, incluindo os adicionados no painel."""
    conexao_aberta = conectar()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT id, nome, hosts, campos, enviar, padrao, criado_em, atualizado_em
            FROM sites_monitorados
            ORDER BY padrao DESC, LOWER(nome)
            """
        ).fetchall()
        return [_site_da_linha(linha) for linha in linhas]
    finally:
        conexao_aberta.close()


def obter_site(site_id: str):
    conexao_aberta = conectar()
    try:
        linha = conexao_aberta.execute(
            """
            SELECT id, nome, hosts, campos, enviar, padrao, criado_em, atualizado_em
            FROM sites_monitorados WHERE id = ?
            """,
            (site_id,),
        ).fetchone()
        return _site_da_linha(linha) if linha else None
    finally:
        conexao_aberta.close()


def criar_site(
    site_id: str,
    nome: str,
    hosts: list,
    campos: list,
    enviar: list,
) -> str:
    agora = datetime.now().isoformat(timespec="seconds")
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute(
            """
            INSERT INTO sites_monitorados
                (id, nome, hosts, campos, enviar, padrao, criado_em, atualizado_em)
            VALUES (?, ?, ?, ?, ?, 0, ?, ?)
            """,
            (
                site_id,
                nome,
                json.dumps(hosts, ensure_ascii=False),
                json.dumps(campos, ensure_ascii=False),
                json.dumps(enviar, ensure_ascii=False),
                agora,
                agora,
            ),
        )
        conexao_aberta.commit()
        return site_id
    finally:
        conexao_aberta.close()


def atualizar_site(site_id: str, nome: str, hosts: list) -> int:
    conexao_aberta = conectar()
    try:
        cursor = conexao_aberta.execute(
            """
            UPDATE sites_monitorados
            SET nome = ?, hosts = ?, atualizado_em = ?
            WHERE id = ?
            """,
            (
                nome,
                json.dumps(hosts, ensure_ascii=False),
                datetime.now().isoformat(timespec="seconds"),
                site_id,
            ),
        )
        conexao_aberta.commit()
        return cursor.rowcount
    finally:
        conexao_aberta.close()


def remover_site(site_id: str) -> int:
    """Remove qualquer IA monitorada, inclusive as que vieram do catálogo."""
    conexao_aberta = conectar()
    try:
        site = conexao_aberta.execute(
            "SELECT padrao FROM sites_monitorados WHERE id = ?", (site_id,)
        ).fetchone()
        if not site:
            return 0

        cursor = conexao_aberta.execute(
            "DELETE FROM sites_monitorados WHERE id = ?", (site_id,)
        )
        # As IAs do catálogo são semeadas na inicialização. A exclusão fica
        # registrada para que o próximo boot não recrie o que foi removido.
        if cursor.rowcount and site["padrao"]:
            excluidos = _sites_excluidos(conexao_aberta)
            excluidos.add(site_id)
            conexao_aberta.execute(
                """
                INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
                ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor
                """,
                ("sites_excluidos", json.dumps(sorted(excluidos))),
            )
        conexao_aberta.commit()
        return cursor.rowcount
    finally:
        conexao_aberta.close()


def versao_config() -> str:
    """Versão leve da configuração, consultada pelas abas de IA a cada 5 s."""
    return ler_configuracao("config_versao", "1")


def marcar_config_alterada() -> str:
    """Muda a versão depois de qualquer alteração que a extensão precise ver.

    Um timestamp em nanossegundos evita que duas alterações no mesmo segundo
    recebam a mesma versão. A extensão só baixa a matriz completa quando o
    valor muda, então o tráfego de um poll normal é mínimo.
    """
    valor = str(time.time_ns())
    gravar_configuracao("config_versao", valor)
    return valor


def renovar_token_api() -> dict:
    """Gera um código novo, avança a versão e conta os vínculos anteriores."""
    conexao_aberta = conectar()
    try:
        antiga = token_versao_api()
        vinculos = conexao_aberta.execute(
            "SELECT COUNT(*) AS total FROM dispositivos "
            "WHERE ativo = 1 AND codigo_versao = ?",
            (antiga,),
        ).fetchone()["total"]
        novo = secrets.token_urlsafe(32)
        for chave, valor in (
            ("api_token", novo),
            ("api_token_versao", str(antiga + 1)),
            ("config_versao", str(time.time_ns())),
        ):
            conexao_aberta.execute(
                """
                INSERT INTO configuracoes (chave, valor) VALUES (?, ?)
                ON CONFLICT(chave) DO UPDATE SET valor = excluded.valor
                """,
                (chave, valor),
            )
        conexao_aberta.commit()
        return {
            "token": novo,
            "codigo_versao": antiga + 1,
            "dispositivos_vinculados": vinculos,
        }
    finally:
        conexao_aberta.close()


def registrar_dispositivo(
    dispositivo_id: str,
    colaborador: str,
    setor: str,
    versao: str,
    codigo_versao: int,
) -> int:
    """Cria ou atualiza o último contato de uma instalação da extensão.

    Um dispositivo desconectado volta a ficar ativo quando recebe um código de
    instalação mais novo (o código anterior foi renovado). Com o mesmo código,
    ele continua bloqueado. Assim o colaborador consegue reconfigurar a máquina
    sem precisar apagar a extensão ou esperar intervenção no banco.
    """
    agora = datetime.utcnow().isoformat(timespec="seconds")
    conexao_aberta = conectar()
    try:
        existente = conexao_aberta.execute(
            "SELECT ativo, codigo_versao FROM dispositivos WHERE id = ?",
            (dispositivo_id,),
        ).fetchone()
        if existente and not existente["ativo"]:
            if int(codigo_versao) <= int(existente["codigo_versao"] or 0):
                return 0
            conexao_aberta.execute(
                """
                UPDATE dispositivos
                SET colaborador = ?, setor = ?, versao = ?,
                    codigo_versao = ?, ativo = 1, removido_em = NULL, ultimo_visto = ?
                WHERE id = ?
                """,
                (colaborador, setor, versao, codigo_versao, agora, dispositivo_id),
            )
            conexao_aberta.commit()
            return 1

        conexao_aberta.execute(
            """
            INSERT INTO dispositivos
                (id, colaborador, setor, versao, codigo_versao, ativo, primeiro_visto, ultimo_visto)
            VALUES (?, ?, ?, ?, ?, 1, ?, ?)
            ON CONFLICT(id) DO UPDATE SET
                colaborador = excluded.colaborador,
                setor = excluded.setor,
                versao = excluded.versao,
                codigo_versao = excluded.codigo_versao,
                removido_em = NULL,
                ultimo_visto = excluded.ultimo_visto
            """,
            (dispositivo_id, colaborador, setor, versao, codigo_versao, agora, agora),
        )
        conexao_aberta.commit()
        return 1
    finally:
        conexao_aberta.close()


def dispositivo_revogado(dispositivo_id: str) -> bool:
    """Retorna True quando o dispositivo desconectado ainda usa o código antigo.

    Depois de uma renovação, a extensão que salvar o código novo pode consultar
    a configuração e se registrar novamente. Sem essa exceção, um dispositivo
    desconectado ficaria bloqueado para sempre mesmo com um código válido.
    """
    if not dispositivo_id:
        return False
    conexao_aberta = conectar()
    try:
        linha = conexao_aberta.execute(
            "SELECT ativo, codigo_versao FROM dispositivos WHERE id = ?",
            (dispositivo_id,),
        ).fetchone()
        if not linha or linha["ativo"]:
            return False
        versao = conexao_aberta.execute(
            "SELECT valor FROM configuracoes WHERE chave = 'api_token_versao'"
        ).fetchone()
        try:
            atual = int(versao["valor"]) if versao else 0
        except (TypeError, ValueError):
            atual = 0
        return int(linha["codigo_versao"] or 0) >= atual
    finally:
        conexao_aberta.close()


def listar_dispositivos(dias_removidos: int = 30) -> list:
    """Lista dispositivos ativos e remoções recentes.

    As remoções ficam visíveis por alguns dias para o painel mostrar o status
    “Removido”. Depois disso, deixam de aparecer na listagem.
    """
    dias = max(1, min(int(dias_removidos), 365))
    corte = (datetime.utcnow() - timedelta(days=dias)).isoformat(timespec="seconds")
    conexao_aberta = conectar()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT id, colaborador, setor, versao, codigo_versao, ativo,
                   removido_em, primeiro_visto, ultimo_visto
            FROM dispositivos
            WHERE ativo = 1 OR (removido_em IS NOT NULL AND removido_em >= ?)
            ORDER BY ativo DESC, ultimo_visto DESC
            """,
            (corte,),
        ).fetchall()
        return [dict(linha) for linha in linhas]
    finally:
        conexao_aberta.close()


def contar_alertas_por_colaborador() -> dict:
    """Soma os alertas por colaborador para a coluna do Monitoramento.

    O nome é normalizado sem diferenciar maiúsculas/minúsculas e sem espaços
    nas pontas. O conteúdo do alerta nunca entra nessa consulta.
    """
    conexao_aberta = conectar()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT colaborador, COUNT(*) AS total
            FROM alertas
            GROUP BY colaborador
            """
        ).fetchall()
    finally:
        conexao_aberta.close()

    totais = {}
    for linha in linhas:
        chave = str(linha["colaborador"] or "").strip().casefold()
        totais[chave] = totais.get(chave, 0) + int(linha["total"] or 0)
    return totais


def desconectar_dispositivo(dispositivo_id: str) -> int:
    conexao_aberta = conectar()
    try:
        cursor = conexao_aberta.execute(
            "UPDATE dispositivos SET ativo = 0, removido_em = ? "
            "WHERE id = ? AND ativo = 1",
            (datetime.utcnow().isoformat(timespec="seconds"), dispositivo_id),
        )
        conexao_aberta.commit()
        return cursor.rowcount
    finally:
        conexao_aberta.close()


def contar_dispositivos(codigo_versao: int = None) -> int:
    conexao_aberta = conectar()
    try:
        if codigo_versao is None:
            return conexao_aberta.execute(
                "SELECT COUNT(*) AS total FROM dispositivos WHERE ativo = 1"
            ).fetchone()["total"]
        return conexao_aberta.execute(
            "SELECT COUNT(*) AS total FROM dispositivos "
            "WHERE ativo = 1 AND codigo_versao = ?",
            (codigo_versao,),
        ).fetchone()["total"]
    finally:
        conexao_aberta.close()


LIMITE_TENTATIVAS_LOGIN = 5
BLOQUEIO_LOGIN_SEGUNDOS = 15 * 60


def buscar_admin_login(usuario: str):
    """Busca a conta para o login, sem comparar a senha no banco."""
    conexao_aberta = conectar()
    try:
        return conexao_aberta.execute(
            """
            SELECT id, usuario, senha_hash, tentativas_falhas, bloqueado_ate
            FROM usuarios_admin
            WHERE LOWER(usuario) = LOWER(?)
            """,
            (usuario,),
        ).fetchone()
    finally:
        conexao_aberta.close()


def registrar_falha_login(admin_id: int) -> None:
    """Incrementa a falha e bloqueia a conta após cinco tentativas.

    O cálculo é atômico no banco: duas tentativas simultâneas não podem
    reiniciar o contador uma da outra.
    """
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute(
            """
            UPDATE usuarios_admin
            SET tentativas_falhas = CASE
                    WHEN tentativas_falhas + 1 >= ? THEN 0
                    ELSE tentativas_falhas + 1
                END,
                bloqueado_ate = CASE
                    WHEN tentativas_falhas + 1 >= ? THEN ?
                    ELSE bloqueado_ate
                END
            WHERE id = ?
            """,
            (
                LIMITE_TENTATIVAS_LOGIN,
                LIMITE_TENTATIVAS_LOGIN,
                str(int(time.time()) + BLOQUEIO_LOGIN_SEGUNDOS),
                admin_id,
            ),
        )
        conexao_aberta.commit()
    finally:
        conexao_aberta.close()


def limpar_falhas_login(admin_id: int) -> None:
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute(
            "UPDATE usuarios_admin SET tentativas_falhas = 0, bloqueado_ate = NULL WHERE id = ?",
            (admin_id,),
        )
        conexao_aberta.commit()
    finally:
        conexao_aberta.close()


def listar_admins() -> list:
    conexao_aberta = conectar()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT id, usuario, criado_em, superadmin
            FROM usuarios_admin
            ORDER BY superadmin DESC, LOWER(usuario)
            """
        ).fetchall()
        return [dict(linha) for linha in linhas]
    finally:
        conexao_aberta.close()


def admin_existe(admin_id: int) -> bool:
    conexao_aberta = conectar()
    try:
        return conexao_aberta.execute(
            "SELECT 1 FROM usuarios_admin WHERE id = ?", (admin_id,)
        ).fetchone() is not None
    finally:
        conexao_aberta.close()


def admin_e_superadmin(admin_id: int) -> bool:
    conexao_aberta = conectar()
    try:
        linha = conexao_aberta.execute(
            "SELECT superadmin FROM usuarios_admin WHERE id = ?", (admin_id,)
        ).fetchone()
        return bool(linha and linha["superadmin"])
    finally:
        conexao_aberta.close()


def criar_admin(usuario: str, senha: str) -> int:
    conexao_aberta = conectar()
    try:
        novo_id = inserir_id(
            conexao_aberta,
            """
            INSERT INTO usuarios_admin (usuario, senha_hash, criado_em, superadmin)
            VALUES (?, ?, ?, 0)
            """,
            (usuario, hash_senha(senha), datetime.now().isoformat(timespec="seconds")),
        )
        conexao_aberta.commit()
        return novo_id
    finally:
        conexao_aberta.close()


def remover_admin(admin_id: int) -> int:
    """Remove somente contas comuns; o superadmin nunca é apagado."""
    conexao_aberta = conectar()
    try:
        cursor = conexao_aberta.execute(
            "DELETE FROM usuarios_admin WHERE id = ? AND superadmin = 0", (admin_id,)
        )
        conexao_aberta.commit()
        return cursor.rowcount
    finally:
        conexao_aberta.close()


def registrar_atividade(admin_id, usuario: str, acao: str, entidade: str, descricao: str) -> None:
    """Grava uma alteração administrativa com o nome de quem a fez.

    O nome é copiado para a atividade para que o histórico continue legível
    mesmo se a conta for excluída depois.
    """
    conexao_aberta = conectar()
    try:
        conexao_aberta.execute(
            """
            INSERT INTO atividades_admin
                (admin_id, usuario, acao, entidade, descricao, criado_em)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                admin_id,
                usuario,
                acao,
                entidade,
                descricao,
                datetime.utcnow().isoformat(timespec="seconds"),
            ),
        )
        conexao_aberta.commit()
    finally:
        conexao_aberta.close()


def limpar_atividades() -> int:
    """Apaga todo o histórico administrativo e devolve quantas linhas saíram."""
    conexao_aberta = conectar()
    try:
        cursor = conexao_aberta.execute("DELETE FROM atividades_admin")
        conexao_aberta.commit()
        return max(0, int(cursor.rowcount))
    finally:
        conexao_aberta.close()


def contar_atividades() -> int:
    conexao_aberta = conectar()
    try:
        linha = conexao_aberta.execute(
            "SELECT COUNT(*) AS total FROM atividades_admin"
        ).fetchone()
        return int(linha["total"]) if linha else 0
    finally:
        conexao_aberta.close()


def listar_atividades(pagina: int = 1, por_pagina: int = 8) -> list:
    pagina = max(1, int(pagina))
    por_pagina = max(5, min(int(por_pagina), 50))
    deslocamento = (pagina - 1) * por_pagina
    conexao_aberta = conectar()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT id, usuario, acao, entidade, descricao, criado_em
            FROM atividades_admin
            ORDER BY criado_em DESC, id DESC
            LIMIT ? OFFSET ?
            """,
            (por_pagina, deslocamento),
        ).fetchall()
        return [dict(linha) for linha in linhas]
    finally:
        conexao_aberta.close()


def trocar_senha_admin(admin_id: int, senha: str) -> int:
    conexao_aberta = conectar()
    try:
        cursor = conexao_aberta.execute(
            "UPDATE usuarios_admin SET senha_hash = ? WHERE id = ?",
            (hash_senha(senha), admin_id),
        )
        conexao_aberta.commit()
        return cursor.rowcount
    finally:
        conexao_aberta.close()


def total_admins() -> int:
    conexao_aberta = conectar()
    try:
        return conexao_aberta.execute(
            "SELECT COUNT(*) AS total FROM usuarios_admin"
        ).fetchone()["total"]
    finally:
        conexao_aberta.close()
