"""
Sentinela — servidor Flask na nuvem, com banco Postgres externo.

Execução (Render):
    gunicorn app:app

O banco vem de SENTINELA_DB_URL (Neon/Supabase). Não existe modo local: o
servidor não inicia sem essa variável.

Rotas públicas:
    GET  /                   landing (primeira tela)
    GET  /login              formulário de acesso
    GET  /api/ping
    GET  /api/config/versao   (poll leve da extensão)
    GET  /api/config          (regras, chats e política)
    GET  /downloads/sentinela-extensao.zip (ZIP já com a URL do servidor)
    POST /api/dispositivos/registrar (identifica a extensão)
    POST /api/alertas         (identifica a extensão)

Painel (sessão):
    /painel, /logout
    /api/admin/*             (JSON, protegido por sessão)

O servidor nunca recebe o texto digitado pelo colaborador: apenas metadados
do alerta (site, departamento, nível, categorias identificadas, origem e ação).
"""
import csv
import hmac
import io
import json
import os
import re
import time
import unicodedata
import zipfile
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from functools import lru_cache, wraps
from io import BytesIO
from pathlib import Path
from threading import Lock
from urllib.parse import urlparse

from flask import (
    Flask,
    Response,
    jsonify,
    redirect,
    render_template,
    request,
    send_from_directory,
    session,
    stream_with_context,
    url_for,
)
from flask_cors import CORS
from werkzeug.middleware.proxy_fix import ProxyFix
from werkzeug.security import check_password_hash

import db
import pdf
import regras
from demo.api import DEMO_BP

VERSAO = "5.0.6"
# Este sufixo invalida o cache dos arquivos estáticos quando a interface muda
# sem alterar a versão exibida do produto.
VERSAO_ASSETS = "5.0.6"
LIMITE_SEM_SINAL_MINUTOS = 24 * 60
RAIZ_PROJETO = Path(__file__).resolve().parent.parent
# Repositório público exibido no rodapé da landing. Pode ser trocado por
# variável de ambiente sem alterar template nem código.
REPOSITORIO_GITHUB = (
    os.environ.get("SENTINELA_REPOSITORIO") or "https://github.com/GabrielVCB/sentinela"
).strip()

# ---------------------------------------------------------------------------
# Configuração (sempre por variáveis de ambiente, com padrão de desenvolvimento)
# ---------------------------------------------------------------------------

ADMIN_USUARIO = os.environ.get("SENTINELA_ADMIN_USUARIO", "admin")
ADMIN_SENHA = os.environ.get("SENTINELA_ADMIN_SENHA", "admin123")
SECRET_KEY = os.environ.get("SENTINELA_SECRET_KEY", "dev-secret-mude-isto")
AMBIENTE = os.environ.get("SENTINELA_AMBIENTE", "dev").strip().lower()

if AMBIENTE == "producao":
    if not SECRET_KEY or SECRET_KEY == "dev-secret-mude-isto":
        raise RuntimeError("Defina SENTINELA_SECRET_KEY em produção.")
    if not ADMIN_SENHA or ADMIN_SENHA == "admin123":
        raise RuntimeError("Defina SENTINELA_ADMIN_SENHA em produção.")
    if len(ADMIN_SENHA) < 8:
        raise RuntimeError("SENTINELA_ADMIN_SENHA deve ter pelo menos 8 caracteres.")

# No preview do Freebuff o painel é aberto dentro do iframe do host de
# preview, ou seja, em contexto de terceiros. Um cookie Lax não acompanha as
# requisições nesse iframe e a sessão cairia de volta no login. Fora do
# preview o cookie continua Lax e Secure conforme a configuração normal.
PREVIEW_LOCAL = os.environ.get("SENTINELA_PREVIEW") == "1"

app = Flask(__name__)
app.config.update(
    SECRET_KEY=SECRET_KEY,
    SESSION_COOKIE_SAMESITE="None" if PREVIEW_LOCAL else "Lax",
    SESSION_COOKIE_HTTPONLY=True,
    # Na nuvem o painel é servido por https; o cookie só trafega por https.
    SESSION_COOKIE_SECURE=True
    if PREVIEW_LOCAL
    else os.environ.get("SENTINELA_COOKIE_SEGURO", "1") == "1",
    PERMANENT_SESSION_LIFETIME=timedelta(hours=8),
    MAX_CONTENT_LENGTH=256 * 1024,
    PREFERRED_URL_SCHEME="https",
    # No preview local, templates e estáticos precisam refletir a edição sem
    # reiniciar o servidor. Em produção o cache normal do Flask continua.
    TEMPLATES_AUTO_RELOAD=AMBIENTE != "producao",
    SEND_FILE_MAX_AGE_DEFAULT=0 if AMBIENTE != "producao" else 3600,
)

# Render/Cloud Run + Cloudflare: o ProxyFix recupera o endereço de origem
# usado no limite de requisições e o https. Ajuste SENTINELA_PROXY_HOPS=2
# quando houver Cloudflare na frente do serviço.
PROXY_HOPS = max(1, int(os.environ.get("SENTINELA_PROXY_HOPS", "1")))
app.wsgi_app = ProxyFix(
    app.wsgi_app, x_for=PROXY_HOPS, x_proto=PROXY_HOPS, x_host=PROXY_HOPS
)

# A landing e o painel são same-origin. O único consumidor cross-origin é a
# extensão, cuja origem é chrome-extension:// (Chrome e Edge). Não usamos "*".
ORIGENS_CORS_TEXTO = (os.environ.get("SENTINELA_CORS_ORIGINS") or "").strip()
ORIGENS_CORS = [
    origem.strip()
    for origem in ORIGENS_CORS_TEXTO.split(",")
    if origem.strip()
]
if "*" in ORIGENS_CORS:
    app.logger.warning(
        "SENTINELA_CORS_ORIGINS=* é ignorado; informe apenas as origens necessárias."
    )
    ORIGENS_CORS = [origem for origem in ORIGENS_CORS if origem != "*"]
# O X-API-Token continua sendo a autorização real da extensão.
ORIGENS_CORS.append(r"chrome-extension://.*")
CORS(
    app,
    resources={r"/api/*": {"origins": ORIGENS_CORS}},
    allow_headers=["Content-Type", "X-API-Token", "X-Device-ID"],
    methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
)

# Cache curto só do /api/config. É derivado do banco e invalidado em toda
# alteração; existe para 500 extensões não consultarem o Postgres a cada poll.
_CACHE_CONFIG = {"expira": 0.0, "dados": None}
_CACHE_CONFIG_TTL = max(0, int(os.environ.get("SENTINELA_CONFIG_CACHE", "5")))


def invalidar_cache_config() -> None:
    """Limpa o cache local e avisa as extensões que a matriz mudou.

    O incremento da versão no Postgres é o que permite a sincronização
    transparente: cada extensão consulta uma resposta minúscula e só baixa a
    matriz completa quando o valor muda.
    """
    _CACHE_CONFIG["expira"] = 0.0
    _CACHE_CONFIG["dados"] = None
    try:
        db.marcar_config_alterada()
    except Exception:
        # Uma falha ao versionar não pode desfazer uma alteração já gravada.
        pass


# Limite em memória por processo. O render.yaml e o Dockerfile usam um único
# worker com threads: todos os pedidos passam pelo mesmo contador, então o
# limite vale para o serviço inteiro (não por worker). O login também tem
# lockout persistido no Postgres, que sobrevive a reinícios.
_LIMITES = defaultdict(deque)
_LIMITES_LOCK = Lock()


def _permitir_requisicao(chave: str, maximo: int, janela: float) -> bool:
    agora = time.monotonic()
    with _LIMITES_LOCK:
        fila = _LIMITES[chave]
        while fila and agora - fila[0] > janela:
            fila.popleft()
        if len(fila) >= maximo:
            return False
        fila.append(agora)
        return True


db.inicializar_banco(ADMIN_USUARIO, ADMIN_SENHA)


@app.context_processor
def variaveis_globais():
    """Deixa a versão disponível em todos os templates.

    Ela entra no endereço dos arquivos estáticos (?v=5.0.6), então o navegador
    não reaproveita um painel.js ou um CSS de uma publicação anterior.
    """
    return {"versao": VERSAO, "versao_assets": VERSAO_ASSETS}


class ErroValidacao(Exception):
    """Erro de entrada do usuário, convertido em resposta 400."""


# ---------------------------------------------------------------------------
# Utilidades
# ---------------------------------------------------------------------------

def conexao():
    return db.conectar()


# ---------------------------------------------------------------------------
# Fuso horário
#
# O banco guarda tudo em UTC (sem fuso), que é o horário que não muda quando a
# Render reinicia ou muda de máquina. A exibição usa o fuso de quem está vendo:
# o painel manda o horário em ISO com "Z" e o navegador converte para o relógio
# da própria máquina. Para agrupar por dia, filtrar por data e exportar, o
# servidor usa um fuso fixo, definido em SENTINELA_FUSO_HORAS (padrão -3, o
# horário de Brasília).
# ---------------------------------------------------------------------------

def _fuso_do_servidor() -> timezone:
    try:
        horas = float((os.environ.get("SENTINELA_FUSO_HORAS") or "-3").strip())
    except ValueError:
        horas = -3.0
    horas = max(-12.0, min(14.0, horas))
    return timezone(timedelta(hours=horas))

FUSO = _fuso_do_servidor()


def agora_iso() -> str:
    """Agora em UTC, sem fuso: é assim que o banco guarda o horário."""
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")


def como_utc(valor) -> datetime:
    """Lê um horário ISO (com ou sem fuso) e devolve em UTC, sem fuso."""
    texto = str(valor).strip()
    if texto.endswith("Z"):
        texto = texto[:-1] + "+00:00"
    momento = datetime.fromisoformat(texto)
    if momento.tzinfo is None:
        # Sem fuso, o valor já está em UTC (é o formato gravado pelo servidor).
        momento = momento.replace(tzinfo=timezone.utc)
    return momento.astimezone(timezone.utc).replace(tzinfo=None)


def iso_para_navegador(valor):
    """Devolve o horário com "Z", para o navegador converter ao fuso da máquina."""
    if valor in (None, ""):
        return None
    try:
        return como_utc(valor).isoformat(timespec="seconds") + "Z"
    except ValueError:
        return valor


def registrar_atividade_admin(acao: str, entidade: str, descricao: str) -> None:
    """Registra uma alteração feita por quem está na sessão.

    O histórico é auxiliar: se a gravação falhar, a alteração principal já foi
    concluída e não deve ser desfeita por causa do log.
    """
    try:
        db.registrar_atividade(
            session.get("admin_id"),
            session.get("admin_usuario", "admin"),
            acao,
            entidade,
            descricao,
        )
    except Exception:
        app.logger.exception("Não foi possível registrar a atividade administrativa.")


def hora_local(valor, formato: str = "%d/%m/%Y %H:%M") -> str:
    """Horário já no fuso do servidor, pronto para CSV e PDF."""
    if valor in (None, ""):
        return ""
    try:
        return como_utc(valor).replace(tzinfo=timezone.utc).astimezone(FUSO).strftime(formato)
    except ValueError:
        return str(valor)


def dia_local(valor) -> str:
    """Data (AAAA-MM-DD) no fuso do servidor — usada nos gráficos por dia."""
    try:
        return como_utc(valor).replace(tzinfo=timezone.utc).astimezone(FUSO).date().isoformat()
    except ValueError:
        return str(valor)[:10]


def limite_utc(data_texto: str, fim: bool = False) -> str:
    """Converte uma data local (AAAA-MM-DD) no começo/fim do dia, em UTC."""
    dia = datetime.strptime(data_texto, "%Y-%m-%d").replace(tzinfo=FUSO)
    if fim:
        dia = dia + timedelta(days=1)
    return dia.astimezone(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds")


# ---------------------------------------------------------------------------
# Código de conexão e limite por origem
# ---------------------------------------------------------------------------

def ip_do_cliente() -> str:
    """Endereço de origem usado apenas no limite de requisições."""
    endereco = (request.remote_addr or "").strip()
    if not endereco:
        return "desconhecido"
    return endereco[:64]


def token_esperado() -> str:
    """Variável de ambiente tem prioridade; senão vale o código gerado no banco."""
    definido = (os.environ.get("SENTINELA_API_TOKEN") or "").strip()
    return definido or db.token_api()


def conferir_token():
    """Devolve uma resposta de erro ou None quando o código de conexão confere."""
    recebido = (request.headers.get("X-API-Token") or "").strip()
    esperado = token_esperado()
    if not recebido or not esperado or not hmac.compare_digest(recebido, esperado):
        return jsonify({"erro": "Código de conexão inválido ou ausente."}), 401
    return None


def exigir_token_api(funcao):
    @wraps(funcao)
    def interna(*args, **kwargs):
        falha = conferir_token()
        if falha is not None:
            return falha
        revogado = recusar_dispositivo_revogado()
        if revogado is not None:
            return revogado
        return funcao(*args, **kwargs)

    return interna


def normalizar_data_hora(valor) -> str:
    """Converte o horário recebido para UTC, sem fuso, como o banco guarda."""
    if valor in (None, ""):
        return agora_iso()
    try:
        momento = como_utc(valor)
    except ValueError as erro:
        raise ErroValidacao("Campo data_hora inválido.") from erro
    return momento.isoformat(timespec="seconds")


def texto_obrigatorio(valor, campo: str, maximo: int = 120) -> str:
    if not isinstance(valor, str) or not valor.strip():
        raise ErroValidacao(f"{campo} é obrigatório.")
    limpo = valor.strip()
    if len(limpo) > maximo:
        raise ErroValidacao(f"{campo} deve ter até {maximo} caracteres.")
    return limpo


def texto_opcional(valor, campo: str, maximo: int = 120):
    if valor in (None, ""):
        return None
    if not isinstance(valor, str):
        raise ErroValidacao(f"{campo} deve ser texto.")
    limpo = valor.strip()[:maximo]
    return limpo or None


def validar_nivel(valor, campo: str = "Nível") -> str:
    if valor not in db.NIVEIS:
        raise ErroValidacao(f"{campo} deve ser baixo, medio ou alto.")
    return valor


def validar_nivel_mensagem(valor: str) -> str:
    if valor not in db.NIVEIS_MENSAGEM:
        raise ErroValidacao("Mensagem deve ser baixo, sem_deteccao, medio ou alto.")
    return valor


def validar_tipo_regra(valor) -> str:
    if valor not in db.TIPOS_REGRA:
        raise ErroValidacao("Tipo deve ser regex ou palavra-chave.")
    return valor


def validar_regex(padrao: str) -> None:
    try:
        re.compile(padrao)
    except re.error as erro:
        raise ErroValidacao(f"Expressão regular inválida: {erro}") from erro


def ler_corpo() -> dict:
    corpo = request.get_json(silent=True)
    if not isinstance(corpo, dict):
        raise ErroValidacao("Envie um corpo JSON válido.")
    return corpo


def exigir_sessao_api(funcao):
    @wraps(funcao)
    def interna(*args, **kwargs):
        admin_id = session.get("admin_id")
        if not admin_id:
            return jsonify({"erro": "Sessão expirada. Entre novamente."}), 401
        # Excluir uma conta invalida imediatamente as sessões abertas dela.
        if not db.admin_existe(admin_id):
            session.clear()
            return jsonify({"erro": "Sessão encerrada. Entre novamente."}), 401
        return funcao(*args, **kwargs)

    return interna


def exigir_superadmin_api(funcao):
    """Restringe ações administrativas sensíveis ao superadmin inicial."""
    @wraps(funcao)
    def interna(*args, **kwargs):
        admin_id = session.get("admin_id")
        if not admin_id:
            return jsonify({"erro": "Sessão expirada. Entre novamente."}), 401
        if not db.admin_existe(admin_id):
            session.clear()
            return jsonify({"erro": "Sessão encerrada. Entre novamente."}), 401
        if not db.admin_e_superadmin(admin_id):
            return jsonify({"erro": "Apenas o superadmin pode executar esta ação."}), 403
        return funcao(*args, **kwargs)

    return interna


def dispositivo_revogado() -> bool:
    """Confere o dispositivo enviado pela extensão, quando presente.

    Extensões antigas não mandam X-Device-ID; elas continuam funcionando com
    o código de conexão. Conexões novas podem ser desconectadas.
    """
    dispositivo_id = (request.headers.get("X-Device-ID") or "").strip()
    if not dispositivo_id:
        return False
    return db.dispositivo_revogado(dispositivo_id[:80])


def recusar_dispositivo_revogado():
    if dispositivo_revogado():
        return (
            jsonify(
                {
                    "erro": "Este dispositivo foi desconectado pelo painel. "
                    "Se o código foi renovado, salve o novo código nas Opções para reconectar."
                }
            ),
            403,
        )
    return None


def exigir_sessao_pagina(funcao):
    @wraps(funcao)
    def interna(*args, **kwargs):
        admin_id = session.get("admin_id")
        if not admin_id or not db.admin_existe(admin_id):
            session.clear()
            return redirect(url_for("login"))
        return funcao(*args, **kwargs)

    return interna


def quantidade(total: int, singular: str, plural: str) -> str:
    return f"{total} {singular if total == 1 else plural}"


def percentual(parte: int, total: int) -> float:
    if total <= 0:
        return 0.0
    return round(parte * 100 / total, 1)


def nivel_por_itens(itens, fallback: str) -> str:
    riscos = [item["risco"] for item in itens]
    if "alto" in riscos:
        return "alto"
    if "medio" in riscos:
        return "medio"
    return fallback if not riscos else "baixo"


def catalogo_de_sites() -> dict:
    """Catálogo atual; os chats adicionados no painel entram aqui na hora."""
    return {site["id"]: site for site in db.listar_sites()}


def sites_ativos_do_banco(valor, catalogo=None) -> list:
    """Lê a política salva sem deixar IDs desconhecidos chegarem à extensão."""
    disponiveis = catalogo if catalogo is not None else catalogo_de_sites()
    if isinstance(valor, str):
        try:
            valor = json.loads(valor)
        except (TypeError, ValueError):
            return [site_id for site_id in db.SITES_PADRAO if site_id in disponiveis]
    if not isinstance(valor, list):
        return [site_id for site_id in db.SITES_PADRAO if site_id in disponiveis]
    return [site_id for site_id in valor if site_id in disponiveis]


def validar_sites_ativos(valor, catalogo=None) -> list:
    if not isinstance(valor, list):
        raise ErroValidacao("IAs monitoradas deve ser uma lista.")
    disponiveis = catalogo if catalogo is not None else catalogo_de_sites()
    escolhidos = []
    for site_id in valor:
        if site_id not in disponiveis:
            raise ErroValidacao("Site monitorado desconhecido.")
        if site_id not in escolhidos:
            escolhidos.append(site_id)
    return escolhidos


def normalizar_url_do_site(valor: str) -> tuple:
    """Aceita a URL colada do chat e devolve (nome_do_host, url_normalizada)."""
    texto = (valor or "").strip()
    if not texto:
        raise ErroValidacao("Informe a URL da IA.")
    if "://" not in texto:
        texto = "https://" + texto
    try:
        endereco = urlparse(texto)
    except ValueError as erro:
        raise ErroValidacao("URL da IA inválida.") from erro
    host = (endereco.hostname or "").strip().lower().rstrip(".")
    if endereco.scheme != "https" or not host:
        raise ErroValidacao("Use uma URL https válida, como https://ia.exemplo.com.")
    if len(host) > 253 or not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host):
        raise ErroValidacao("O host da URL da IA é inválido.")
    if host == "localhost" or host.endswith(".local"):
        raise ErroValidacao("Use o endereço público da IA, não um endereço local.")
    return host, f"https://{host}"


def normalizar_urls_do_site(valor) -> tuple[list[str], list[str]]:
    """Normaliza uma ou várias URLs, sem repetir hosts no mesmo cadastro."""
    if isinstance(valor, str):
        valores = [valor]
    elif isinstance(valor, list):
        valores = valor
    else:
        raise ErroValidacao("Informe ao menos uma URL da IA.")

    hosts = []
    urls = []
    for item in valores:
        if not isinstance(item, str):
            raise ErroValidacao("Cada URL da IA deve ser um texto.")
        if not item.strip():
            continue
        host, url = normalizar_url_do_site(item)
        if host not in hosts:
            hosts.append(host)
            urls.append(url)

    if not hosts:
        raise ErroValidacao("Informe ao menos uma URL da IA.")
    if len(hosts) > 10:
        raise ErroValidacao("Cadastre no máximo 10 URLs por IA.")
    return hosts, urls


def gerar_id_site(nome: str, catalogo: dict) -> str:
    base = unicodedata.normalize("NFKD", nome or "")
    base = "".join(c for c in base if not unicodedata.combining(c)).lower()
    base = re.sub(r"[^a-z0-9]+", "-", base).strip("-")[:32] or "chat"
    candidato = base
    contador = 2
    while candidato in catalogo:
        candidato = f"{base[:28]}-{contador}"
        contador += 1
    return candidato


def condicoes_de_filtro(args) -> tuple:
    """Monta WHERE parametrizado para listagem/exportação de alertas."""
    condicoes = []
    parametros = []

    de = (args.get("de") or "").strip()
    ate = (args.get("ate") or "").strip()
    if de:
        try:
            datetime.strptime(de, "%Y-%m-%d")
        except ValueError as erro:
            raise ErroValidacao("Data inicial inválida. Use AAAA-MM-DD.") from erro
        condicoes.append("a.data_hora >= ?")
        parametros.append(limite_utc(de))
    if ate:
        try:
            datetime.strptime(ate, "%Y-%m-%d")
        except ValueError as erro:
            raise ErroValidacao("Data final inválida. Use AAAA-MM-DD.") from erro
        # "até" inclui o dia inteiro no fuso local: compara com o começo do dia seguinte.
        condicoes.append("a.data_hora < ?")
        parametros.append(limite_utc(ate, fim=True))

    departamento = (args.get("departamento") or "").strip()
    if departamento and departamento != "todos":
        condicoes.append("a.departamento = ?")
        parametros.append(departamento[:80])

    nivel = (args.get("nivel") or "").strip()
    if nivel and nivel != "todos":
        condicoes.append("a.nivel_risco = ?")
        parametros.append(validar_nivel(nivel))

    where = " WHERE " + " AND ".join(condicoes) if condicoes else ""
    return where, parametros


def itens_do_alerta(conexao_aberta, alerta_id: int) -> list:
    linhas = conexao_aberta.execute(
        "SELECT tipo_detectado, risco, area FROM alerta_itens WHERE alerta_id = ? ORDER BY id",
        (alerta_id,),
    ).fetchall()
    return [dict(linha) for linha in linhas]


def serializar_alerta(linha, itens: list) -> dict:
    return {
        "id": linha["id"],
        "origem": linha["origem"] or "texto",
        "data_hora": iso_para_navegador(linha["data_hora"]),
        "site": linha["site"],
        "departamento": linha["departamento"],
        "colaborador": linha["colaborador"],
        "nivel_risco": linha["nivel_risco"],
        "acao": linha["acao"],
        "itens": itens,
    }


# ---------------------------------------------------------------------------
# Tratamento de erros
# ---------------------------------------------------------------------------

@app.errorhandler(ErroValidacao)
def tratar_validacao(erro):
    return jsonify({"erro": str(erro)}), 400


@app.errorhandler(404)
def tratar_404(erro):
    if request.path.startswith("/api/"):
        return jsonify({"erro": "Recurso não encontrado."}), 404
    return render_template("landing.html", **contexto_landing()), 404


@app.errorhandler(413)
def tratar_413(erro):
    return jsonify({"erro": "Corpo da requisição muito grande."}), 413


@app.after_request
def cabecalhos_de_seguranca(resposta):
    # O preview local do Freebuff mostra o painel dentro do iframe do host de
    # preview. Só nesse ambiente o enquadramento é liberado; em produção o
    # cabeçalho e o frame-ancestors continuam bloqueando qualquer iframe.
    preview = PREVIEW_LOCAL
    resposta.headers.setdefault("X-Content-Type-Options", "nosniff")
    if not preview:
        resposta.headers.setdefault("X-Frame-Options", "DENY")
    resposta.headers.setdefault("Referrer-Policy", "no-referrer")
    resposta.headers.setdefault(
        "Content-Security-Policy",
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
        "script-src 'self'; connect-src 'self'; "
        + ("frame-ancestors *" if preview else "frame-ancestors 'none'"),
    )
    resposta.headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    if request.is_secure:
        resposta.headers.setdefault(
            "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
        )
    return resposta


@app.before_request
def redirecionar_para_https():
    """Força https em navegação; APIs e health check continuam respondendo."""
    if os.environ.get("SENTINELA_FORCAR_HTTPS", "0") != "1":
        return None
    if request.is_secure or request.method not in ("GET", "HEAD"):
        return None
    if request.path.startswith("/api/"):
        return None
    if not request.accept_mimetypes.accept_html:
        return None
    return redirect(request.url.replace("http://", "https://", 1), code=308)


@app.before_request
def limitar_requisicoes():
    """Freia abuso no login e no endpoint de alertas."""
    if request.method == "POST" and request.path == "/api/alertas":
        if not _permitir_requisicao(f"alertas:{ip_do_cliente()}", 120, 60):
            return jsonify({"erro": "Muitos alertas enviados. Aguarde um instante."}), 429
    if request.method == "POST" and request.path == "/login":
        if not _permitir_requisicao(f"login:{ip_do_cliente()}", 20, 15 * 60):
            return render_template(
                "login.html",
                erro="Muitas tentativas. Aguarde 15 minutos.",
                usuario="",
            ), 429
    return None


# ---------------------------------------------------------------------------
# Rotas públicas / extensão
# ---------------------------------------------------------------------------

@app.get("/detectores.js")
def detectores_js():
    """Serve o MESMO motor carregado pela extensão, sem uma cópia estática."""
    resposta = send_from_directory(
        RAIZ_PROJETO / "extensao",
        "detectores.js",
        mimetype="application/javascript",
    )
    resposta.headers["Cache-Control"] = "public, max-age=3600"
    return resposta


def url_publica_do_servidor() -> str:
    """URL que a extensão deve usar, respeitando o proxy HTTPS da hospedagem."""
    base = request.url_root.rstrip("/")
    if base.startswith("http://") and (
        request.is_secure or os.environ.get("SENTINELA_FORCAR_HTTPS", "0") == "1"
    ):
        base = "https://" + base[len("http://") :]
    return base


DIRETORIOS_FORA_DO_ZIP = {
    ".git",
    ".github",
    ".venv",
    "node_modules",
    ".preview",
    "dist",
    "build",
    ".next",
    "__pycache__",
    ".pytest_cache",
    ".ruff_cache",
    "artifacts",
}

# Só o próprio ZIP do projeto fica de fora (inclusão de si mesmo). O ZIP da
# extensão entra no pacote porque o README aponta para
# `public/sentinela-extensao.zip`: sem ele, o link de download abria um caminho
# inexistente em quem baixou o projeto.
ARQUIVOS_FORA_DO_ZIP = {
    "public/sentinela-projeto.zip",
}


def _zip_do_projeto() -> bytes:
    """Compacta o projeto atual, sem caches, dependências e segredos."""
    conteudo = BytesIO()
    with zipfile.ZipFile(conteudo, "w", zipfile.ZIP_DEFLATED) as arquivo:
        for caminho in sorted(RAIZ_PROJETO.rglob("*")):
            if not caminho.is_file():
                continue
            relativo = caminho.relative_to(RAIZ_PROJETO)
            if any(parte in DIRETORIOS_FORA_DO_ZIP for parte in relativo.parts):
                continue
            if relativo.as_posix() in ARQUIVOS_FORA_DO_ZIP:
                continue
            if caminho.name == ".env" or caminho.suffix == ".log":
                continue
            arquivo.write(caminho, relativo.as_posix())
    return conteudo.getvalue()


@lru_cache(maxsize=4)
def _zip_da_extensao(url_publica: str) -> bytes:
    """Monta o ZIP uma vez por URL pública e reaproveita o resultado.

    A URL muda apenas quando o serviço muda de domínio. Sem esse cache, cada
    download recompacta os mesmos arquivos e consome CPU desnecessariamente.
    """
    base = RAIZ_PROJETO / "extensao"
    conteudo = BytesIO()
    with zipfile.ZipFile(conteudo, "w", zipfile.ZIP_DEFLATED) as arquivo:
        for caminho in sorted(base.rglob("*")):
            if not caminho.is_file():
                continue
            relativo = caminho.relative_to(base).as_posix()
            if relativo == "config.js":
                continue
            arquivo.write(caminho, "extensao/" + relativo)
        arquivo.writestr(
            "extensao/config.js",
            "/** URL injetada pelo painel da Sentinela. */\n"
            "globalThis.SENTINELA_SERVIDOR_PADRAO = " + json.dumps(url_publica) + ";\n",
        )
    return conteudo.getvalue()


@app.get("/downloads/sentinela-projeto.zip")
def baixar_projeto_atualizado():
    """Entrega o ZIP do projeto atual, somente no preview local.

    É um atalho de desenvolvimento: o ZIP é montado na hora, então inclui as
    alterações ainda não publicadas. Em produção a rota não existe para o
    visitante, e a landing não mostra o link.
    """
    if not PREVIEW_LOCAL:
        return jsonify({"erro": "Download disponível apenas no preview."}), 404
    if not _permitir_requisicao(f"download-projeto:{ip_do_cliente()}", 5, 60):
        return jsonify({"erro": "Muitos downloads. Aguarde um instante."}), 429

    resposta = Response(_zip_do_projeto(), mimetype="application/zip")
    resposta.headers["Content-Disposition"] = (
        'attachment; filename="sentinela-projeto.zip"'
    )
    resposta.headers["Cache-Control"] = "no-store"
    return resposta


@app.get("/downloads/sentinela-extensao.zip")
def baixar_extensao_configurada():
    """Entrega o ZIP da extensão já com a URL pública deste servidor.

    O ZIP estático do repositório continua disponível para demonstração, mas o
    download pelo painel evita que o colaborador precise descobrir/colar a URL
    do Render. O código de conexão continua sendo copiado à parte.
    """
    if not (RAIZ_PROJETO / "extensao").is_dir():
        return jsonify({"erro": "Arquivo da extensão não encontrado no servidor."}), 404
    if not _permitir_requisicao(f"download:{ip_do_cliente()}", 30, 60):
        return jsonify({"erro": "Muitos downloads. Aguarde um instante."}), 429

    conteudo = _zip_da_extensao(url_publica_do_servidor())
    resposta = Response(conteudo, mimetype="application/zip")
    resposta.headers["Content-Disposition"] = (
        'attachment; filename="sentinela-extensao.zip"'
    )
    # O navegador pode guardar por alguns minutos; a URL do servidor fica no
    # config.js, então não é um conteúdo secreto. O rate limit acima protege
    # contra downloads repetidos no mesmo minuto.
    resposta.headers["Cache-Control"] = "private, max-age=300"
    return resposta


@app.get("/api/ping")
def api_ping():
    return jsonify(
        {
            "ok": True,
            "mensagem": "Sentinela online.",
            "versao": VERSAO,
            "hora": agora_iso(),
            "hora_local": datetime.now(FUSO).isoformat(timespec="seconds"),
            "fuso_horas": round(FUSO.utcoffset(None).total_seconds() / 3600, 1),
        }
    )


@app.get("/api/health")
def api_health():
    """Health check completo: só responde 200 se o Postgres também estiver ok."""
    try:
        db.verificar_conexao()
    except Exception:
        return jsonify({"ok": False, "versao": VERSAO}), 503
    return jsonify({"ok": True, "versao": VERSAO})


@app.get("/api/config/versao")
@exigir_token_api
def api_config_versao():
    """Resposta mínima consultada pelas extensões para detectar mudanças.

    Lê a versão direto do banco, sem o cache em memória do /api/config. Com
    mais de um worker/instância, um cache local poderia segurar a versão antiga
    e impedir que uma IA desativada sumisse da extensão.
    """
    resposta = jsonify(
        {
            "versao_config": db.versao_config() or "1",
            "codigo_versao": db.token_versao_api() or 1,
            "versao": VERSAO,
        }
    )
    resposta.headers["Cache-Control"] = "no-store"
    return resposta


@app.get("/api/config")
@exigir_token_api
def api_config():
    if _CACHE_CONFIG["dados"] is not None and time.monotonic() < _CACHE_CONFIG["expira"]:
        # Confere a versão antes de reaproveitar o cache. Se outro worker já
        # gravou uma política nova, este worker não pode devolver a lista
        # antiga junto com a versão nova (isso deixaria uma IA desativada
        # visível até o próximo ciclo).
        try:
            versao_atual = str(db.versao_config() or "")
        except Exception:
            versao_atual = None
        versao_cache = str(_CACHE_CONFIG["dados"].get("versao_config") or "")
        if versao_atual is None or versao_atual == versao_cache:
            resposta = jsonify(_CACHE_CONFIG["dados"])
            resposta.headers["Cache-Control"] = f"private, max-age={_CACHE_CONFIG_TTL}"
            return resposta
        _CACHE_CONFIG["expira"] = 0.0
        _CACHE_CONFIG["dados"] = None

    conexao_aberta = conexao()
    try:
        regras = conexao_aberta.execute(
            """
            SELECT r.id, r.nome, r.tipo, r.padrao, r.risco, r.ativo,
                   r.categoria, a.nome AS area
            FROM regras r
            LEFT JOIN areas a ON a.id = r.area_id
            WHERE r.ativo = 1
            ORDER BY r.categoria, r.nome
            """
        ).fetchall()
        mensagens = {
            linha["nivel"]: linha["texto"]
            for linha in conexao_aberta.execute(
                "SELECT nivel, texto FROM mensagens"
            ).fetchall()
        }
        # Lista fechada de departamentos: as Opções da extensão mostram só estes
        # nomes, para ninguém gravar um departamento que não existe.
        departamentos = [
            {"id": linha["id"], "nome": linha["nome"]}
            for linha in conexao_aberta.execute(
                "SELECT id, nome FROM areas ORDER BY LOWER(nome)"
            ).fetchall()
        ]
        # `areas` continua sendo a lista de nomes (formato antigo das Opções);
        # `departamentos` traz o id estável, que sobrevive a uma renomeação.
        areas = [item["nome"] for item in departamentos]
        configuracoes = {
            linha["chave"]: linha["valor"]
            for linha in conexao_aberta.execute(
                "SELECT chave, valor FROM configuracoes "
                "WHERE chave IN ('monitoramento_ativo', 'sites_ativos', 'config_versao', "
                "'api_token_versao')"
            ).fetchall()
        }
        sites = db.listar_sites()
        catalogo = {site["id"]: site for site in sites}
        dados = {
            "versao_config": configuracoes.get("config_versao", "1"),
            "codigo_versao": db.token_versao_api(),
            "monitoramento_ativo": configuracoes.get("monitoramento_ativo", "1") != "0",
            "sites_ativos": sites_ativos_do_banco(configuracoes.get("sites_ativos"), catalogo),
            "sites": sites,
            "sites_disponiveis": sites,
            "regras": [
                {
                    "id": linha["id"],
                    "nome": linha["nome"],
                    "tipo": linha["tipo"],
                    "padrao": linha["padrao"],
                    "risco": linha["risco"],
                    "ativo": bool(linha["ativo"]),
                    "categoria": linha["categoria"],
                    "area": linha["area"],
                }
                for linha in regras
            ],
            "mensagens": {
                nivel: mensagens.get(nivel, db.MENSAGENS_PADRAO[nivel])
                for nivel in db.NIVEIS_MENSAGEM
            },
            "areas": areas,
            "departamentos": departamentos,
            "atualizado_em": agora_iso(),
        }
        _CACHE_CONFIG["dados"] = dados
        _CACHE_CONFIG["expira"] = time.monotonic() + _CACHE_CONFIG_TTL
        resposta = jsonify(dados)
        resposta.headers["Cache-Control"] = f"private, max-age={_CACHE_CONFIG_TTL}"
        return resposta
    finally:
        conexao_aberta.close()


@app.post("/api/dispositivos/registrar")
@exigir_token_api
def api_registrar_dispositivo():
    """Registra o contato de uma instalação para o painel de dispositivos.

    O ID técnico é aleatório e gerado pela extensão. O colaborador informado nas
    Opções é enviado junto para o painel mostrar o nome de uso, sem depender do ID.
    """
    corpo = ler_corpo()
    dispositivo_id = texto_obrigatorio(corpo.get("id"), "Identificador do dispositivo", 80)
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", dispositivo_id):
        raise ErroValidacao("Identificador do dispositivo inválido.")
    colaborador = texto_opcional(corpo.get("colaborador"), "Colaborador", 80) or "Não identificado"
    departamento = (
        texto_opcional(corpo.get("setor"), "Departamento", 80) or "Não informado"
    )
    versao = texto_opcional(corpo.get("versao"), "Versão da extensão", 20) or "desconhecida"
    codigo_versao = db.token_versao_api()
    if db.registrar_dispositivo(
        dispositivo_id, colaborador, departamento, versao, codigo_versao
    ) == 0:
        return (
            jsonify(
                {
                    "erro": "Este dispositivo foi desconectado pelo painel. "
                    "Renove o código de conexão no painel e cole o novo código nas Opções."
                }
            ),
            403,
        )
    return jsonify(
        {
            "id": dispositivo_id,
            "codigo_versao": codigo_versao,
            "mensagem": "Dispositivo atualizado.",
        }
    )


@app.post("/api/alertas")
@exigir_token_api
def api_criar_alerta():
    # O código de conexão já foi conferido por @exigir_token_api antes de
    # qualquer gravação.
    corpo = ler_corpo()

    site = texto_obrigatorio(corpo.get("site"), "Site", 120)
    departamento = texto_obrigatorio(corpo.get("departamento"), "Departamento", 80)
    # O alerta não é anônimo: sem o identificador do colaborador, o servidor
    # recusa o registro (a extensão também exige o campo nas Opções).
    colaborador = texto_obrigatorio(corpo.get("colaborador"), "Colaborador", 80)
    nivel_informado = validar_nivel(corpo.get("nivel_risco"), "Nível de risco")
    acao = corpo.get("acao")
    if acao not in db.ACOES:
        raise ErroValidacao("Decisão deve ser enviou ou cancelou.")
    data_hora = normalizar_data_hora(corpo.get("data_hora"))

    evento_id = texto_opcional(corpo.get("evento_id"), "Identificador do evento", 64)
    origem = (corpo.get("origem") or "texto").strip().lower()
    if origem not in db.ORIGENS:
        raise ErroValidacao("Origem deve ser texto, colagem, imagem, pdf ou anexo.")

    tipos = corpo.get("tipos_detectados", [])
    if not isinstance(tipos, list) or len(tipos) > 20:
        raise ErroValidacao("tipos_detectados deve ser uma lista com até 20 itens.")

    itens = []
    for entrada in tipos:
        if isinstance(entrada, str):
            itens.append(
                {
                    "tipo_detectado": texto_obrigatorio(entrada, "Tipo detectado", 80),
                    "risco": nivel_informado,
                    "area": None,
                }
            )
        elif isinstance(entrada, dict):
            itens.append(
                {
                    "tipo_detectado": texto_obrigatorio(
                        entrada.get("tipo_detectado") or entrada.get("tipo"),
                        "Tipo detectado",
                        80,
                    ),
                    "risco": validar_nivel(entrada.get("risco"), "Risco do item"),
                    "area": texto_opcional(entrada.get("area"), "Área", 60),
                }
            )
        else:
            raise ErroValidacao("Cada item de tipos_detectados deve ser texto ou objeto.")

    # A classificação final é recalculada no servidor para não depender do cliente.
    nivel_final = nivel_por_itens(itens, nivel_informado)

    conexao_aberta = conexao()
    try:
        # Idempotência: se a extensão repetir o envio do mesmo evento (retentativa
        # imediata), a auditoria continua com uma linha só.
        if evento_id:
            existente = conexao_aberta.execute(
                "SELECT id FROM alertas WHERE evento_id = ?", (evento_id,)
            ).fetchone()
            if existente is not None:
                return (
                    jsonify(
                        {
                            "id": existente["id"],
                            "duplicado": True,
                            "mensagem": "Alerta já registrado.",
                        }
                    ),
                    200,
                )

        try:
            alerta_id = db.inserir_id(
                conexao_aberta,
                """
                INSERT INTO alertas
                    (evento_id, origem, data_hora, site, departamento, colaborador,
                     nivel_risco, acao)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    evento_id,
                    origem,
                    data_hora,
                    site,
                    departamento,
                    colaborador,
                    nivel_final,
                    acao,
                ),
            )
        except db.ERROS_INTEGRIDADE:
            conexao_aberta.rollback()
            existente = conexao_aberta.execute(
                "SELECT id FROM alertas WHERE evento_id = ?", (evento_id,)
            ).fetchone()
            return (
                jsonify(
                    {
                        "id": existente["id"] if existente else None,
                        "duplicado": True,
                        "mensagem": "Alerta já registrado.",
                    }
                ),
                200,
            )

        conexao_aberta.executemany(
            """
            INSERT INTO alerta_itens (alerta_id, tipo_detectado, risco, area)
            VALUES (?, ?, ?, ?)
            """,
            [
                (alerta_id, item["tipo_detectado"], item["risco"], item["area"])
                for item in itens
            ],
        )
        conexao_aberta.commit()
        return jsonify({"id": alerta_id, "mensagem": "Alerta registrado."}), 201
    finally:
        conexao_aberta.close()


# ---------------------------------------------------------------------------
# Autenticação do painel
# ---------------------------------------------------------------------------

# A landing mostra os nomes por extenso e numa ordem editorial fixa. O banco
# mantém as chaves curtas (RH, TI), usadas pela extensão e pelo próprio painel.
NOMES_LANDING = {
    "RH": "Recursos Humanos",
    "TI": "Tecnologia da Informação",
}
ORDEM_LANDING = [
    "RH",
    "Financeiro",
    "Jurídico",
    "Projetos e Estratégias",
    "TI",
    "Segurança da Informação",
]


def areas_para_landing() -> list:
    """Matriz de risco exibida na página inicial, direto do banco."""
    conexao_aberta = conexao()
    try:
        areas = conexao_aberta.execute(
            "SELECT id, nome, descricao FROM areas"
        ).fetchall()
        regras = conexao_aberta.execute(
            "SELECT area_id, nome, risco FROM regras WHERE ativo = 1 ORDER BY id"
        ).fetchall()
    finally:
        conexao_aberta.close()

    por_area = {}
    for regra in regras:
        por_area.setdefault(regra["area_id"], []).append(
            {"nome": regra["nome"], "risco": regra["risco"]}
        )

    def ordem(area):
        try:
            return ORDEM_LANDING.index(area["nome"])
        except ValueError:
            return len(ORDEM_LANDING)

    return [
        {
            "nome": NOMES_LANDING.get(area["nome"], area["nome"]),
            "descricao": area["descricao"],
            "regras": por_area.get(area["id"], []),
        }
        for area in sorted(areas, key=lambda item: (ordem(item), (item["nome"] or "").lower()))
    ]


# A landing é pública. Ela recebe apenas um subconjunto genérico para a demo;
# a matriz completa, com todos os padrões, só é entregue pela API autenticada
# pelo código de conexão da extensão.
REGRAS_DEMO_PUBLICAS = [
    {
        "nome": "Orçamento interno",
        "tipo": "palavra-chave",
        "padrao": "orçamento interno, planejamento orçamentário, verba aprovada",
        "risco": "medio",
        "categoria": "financeiro",
        "area": "Financeiro",
        "ativo": True,
    },
    {
        "nome": "Nome do colaborador",
        "tipo": "palavra-chave",
        "padrao": "nome do colaborador, nome do funcionário",
        "risco": "baixo",
        "categoria": "dados-pessoais",
        "area": "RH",
        "ativo": True,
    },
    {
        "nome": "Cronograma de projeto",
        "tipo": "palavra-chave",
        "padrao": "cronograma do projeto, roadmap, marcos do projeto",
        "risco": "medio",
        "categoria": "estrategia",
        "area": "Projetos e Estratégias",
        "ativo": True,
    },
    {
        "nome": "Documento confidencial",
        "tipo": "palavra-chave",
        "padrao": "documento confidencial, uso interno, confidential",
        "risco": "medio",
        "categoria": "juridico",
        "area": "Segurança da Informação",
        "ativo": True,
    },
    {
        "nome": "Dados de clientes",
        "tipo": "palavra-chave",
        "padrao": "lista de clientes, base de clientes, customer list",
        "risco": "alto",
        "categoria": "dados-pessoais",
        "area": "Segurança da Informação",
        "ativo": True,
    },
]


def contexto_landing() -> dict:
    return {
        "areas": areas_para_landing(),
        "mensagens": db.MENSAGENS_PADRAO,
        "regras_demo": REGRAS_DEMO_PUBLICAS,
        "ano": datetime.now(FUSO).year,
        "github_url": REPOSITORIO_GITHUB,
        "preview": PREVIEW_LOCAL,
    }


@app.get("/")
def landing():
    return render_template("landing.html", **contexto_landing())


@app.get("/robots.txt")
def robots_txt():
    """Só a landing é indexável; login, painel, demonstração e API não são.

    O bloqueio aqui é apenas de indexação — essas rotas continuam protegidas
    por sessão (ou pelo código de conexão, no caso da API da extensão).
    """
    linhas = [
        "User-agent: *",
        "Allow: /",
        "Disallow: /login",
        "Disallow: /logout",
        "Disallow: /painel",
        "Disallow: /demo",
        "Disallow: /api/",
        "Disallow: /downloads/",
        "",
        "Sitemap: " + url_for("sitemap_xml", _external=True),
    ]
    return Response("\n".join(linhas) + "\n", mimetype="text/plain")


@app.get("/sitemap.xml")
def sitemap_xml():
    url = url_for("landing", _external=True)
    conteudo = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"  <url><loc>{url}</loc><changefreq>monthly</changefreq><priority>1.0</priority></url>\n"
        "</urlset>\n"
    )
    return Response(conteudo, mimetype="application/xml")


@app.route("/login", methods=["GET", "POST"])
def login():
    if request.method == "POST":
        usuario = (request.form.get("usuario") or "").strip()
        senha = request.form.get("senha") or ""

        linha = db.buscar_admin_login(usuario)

        # O bloqueio é persistido no Postgres: reiniciar a instância não zera.
        if linha and linha.get("bloqueado_ate"):
            try:
                bloqueado_ate = int(linha["bloqueado_ate"])
            except (TypeError, ValueError):
                bloqueado_ate = 0
            if bloqueado_ate > int(time.time()):
                time.sleep(0.3)
                return (
                    render_template(
                        "login.html",
                        erro="Muitas tentativas. Aguarde 15 minutos.",
                        usuario=usuario,
                    ),
                    429,
                )

        if linha is None or not check_password_hash(linha["senha_hash"], senha):
            if linha is not None:
                db.registrar_falha_login(linha["id"])
            time.sleep(0.3)  # atraso simples contra tentativa em massa
            return (
                render_template(
                    "login.html",
                    erro="Usuário ou senha inválidos.",
                    usuario=usuario,
                ),
                401,
            )

        db.limpar_falhas_login(linha["id"])
        session.clear()
        session["admin_id"] = linha["id"]
        session["admin_usuario"] = linha["usuario"]
        session.permanent = True
        return redirect(url_for("painel"))

    if session.get("admin_id"):
        return redirect(url_for("painel"))
    return render_template("login.html", erro=None, usuario="")


@app.get("/logout")
def logout():
    session.clear()
    return redirect(url_for("landing"))


@app.get("/painel")
@exigir_sessao_pagina
def painel():
    return render_template(
        "painel.html",
        usuario=session.get("admin_usuario", "admin"),
        superadmin=db.admin_e_superadmin(session.get("admin_id")),
        limiar_padrao=obter_limiar(),
        categorias=regras.CATEGORIAS,
    )


# ---------------------------------------------------------------------------
# API administrativa — relatórios
# ---------------------------------------------------------------------------

def obter_limiar() -> int:
    conexao_aberta = conexao()
    try:
        linha = conexao_aberta.execute(
            "SELECT valor FROM configuracoes WHERE chave = 'limiar_gargalo'"
        ).fetchone()
        return int(linha["valor"]) if linha else 30
    except (TypeError, ValueError):
        return 30
    finally:
        conexao_aberta.close()


@app.get("/api/admin/resumo")
@exigir_sessao_api
def api_resumo():
    """Indicadores da Visão geral.

    Todos os totais são calculados por agregação no Postgres: antes, a rota
    carregava até 5.000 alertas e a tabela inteira de itens para somar em
    Python — o que truncava os indicadores em bases grandes e transferia dados
    sem necessidade. As janelas temporais são explícitas: `total`, `taxa_envio`
    e `taxa_alto` cobrem todo o período registrado e os campos `periodo_*`
    cobrem os últimos `dias`, o mesmo intervalo do gráfico de evolução.
    """
    limiar = request.args.get("limiar", type=int)
    if limiar is None:
        limiar = obter_limiar()
    limiar = max(0, min(100, limiar))
    periodo = request.args.get("dias", default=14, type=int) or 14
    if periodo not in (7, 14, 30, 90):
        periodo = 14

    hoje = datetime.now(FUSO).date()
    inicio_atual = hoje - timedelta(days=periodo - 1)
    inicio_anterior = inicio_atual - timedelta(days=periodo)
    # A série semanal cobre 6 semanas; a janela anterior pode ser maior (90
    # dias), então o recorte busca o início mais antigo entre os dois.
    inicio_semanas = hoje - timedelta(days=hoje.weekday()) - timedelta(weeks=5)
    inicio_serie = min(inicio_anterior, inicio_semanas)
    de_atual = limite_utc(inicio_atual.isoformat())
    de_anterior = limite_utc(inicio_anterior.isoformat())
    de_serie = limite_utc(inicio_serie.isoformat())

    conexao_aberta = conexao()
    try:
        totais = conexao_aberta.execute(
            """
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'alto' THEN 1 ELSE 0 END), 0) AS alto,
                   COALESCE(SUM(CASE WHEN acao = 'enviou' THEN 1 ELSE 0 END), 0) AS enviou
            FROM alertas
            """
        ).fetchone()

        linhas_nivel = conexao_aberta.execute(
            "SELECT nivel_risco, COUNT(*) AS total FROM alertas GROUP BY nivel_risco"
        ).fetchall()
        linhas_origem = conexao_aberta.execute(
            "SELECT origem, COUNT(*) AS total FROM alertas GROUP BY origem"
        ).fetchall()
        linhas_site = conexao_aberta.execute(
            """
            SELECT site, COUNT(*) AS total
            FROM alertas
            GROUP BY site
            ORDER BY total DESC, site
            LIMIT 8
            """
        ).fetchall()
        linhas_departamento = conexao_aberta.execute(
            """
            SELECT departamento,
                   COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'alto' THEN 1 ELSE 0 END), 0) AS alto,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'medio' THEN 1 ELSE 0 END), 0) AS medio,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'baixo' THEN 1 ELSE 0 END), 0) AS baixo,
                   COALESCE(SUM(CASE WHEN acao = 'enviou' THEN 1 ELSE 0 END), 0) AS enviou,
                   COALESCE(SUM(CASE WHEN acao = 'cancelou' THEN 1 ELSE 0 END), 0) AS cancelou
            FROM alertas
            GROUP BY departamento
            ORDER BY total DESC, departamento
            """
        ).fetchall()
        linhas_acao_nivel = conexao_aberta.execute(
            """
            SELECT nivel_risco,
                   COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN acao = 'enviou' THEN 1 ELSE 0 END), 0) AS enviou
            FROM alertas
            WHERE nivel_risco IN ('alto', 'medio')
            GROUP BY nivel_risco
            """
        ).fetchall()
        # O risco exibido por tipo é o mais grave encontrado (alto > médio > baixo),
        # preservando a consolidação usada quando a soma era feita em Python.
        linhas_tipos = conexao_aberta.execute(
            """
            SELECT ai.tipo_detectado AS tipo,
                   MIN(COALESCE(NULLIF(ai.area, ''), 'Geral')) AS area,
                   CASE MIN(CASE ai.risco
                              WHEN 'alto' THEN 1 WHEN 'medio' THEN 2 ELSE 3 END)
                     WHEN 1 THEN 'alto' WHEN 2 THEN 'medio' ELSE 'baixo' END AS risco,
                   COUNT(*) AS total
            FROM alerta_itens ai
            GROUP BY ai.tipo_detectado
            ORDER BY total DESC, ai.tipo_detectado
            LIMIT 7
            """
        ).fetchall()
        tipos_distintos = conexao_aberta.execute(
            "SELECT COUNT(DISTINCT tipo_detectado) AS total FROM alerta_itens"
        ).fetchone()["total"]
        linhas_tipos_alto = conexao_aberta.execute(
            """
            SELECT ai.tipo_detectado AS tipo,
                   MIN(COALESCE(NULLIF(ai.area, ''), 'Geral')) AS area,
                   COUNT(*) AS total
            FROM alerta_itens ai
            JOIN alertas a ON a.id = ai.alerta_id
            WHERE a.nivel_risco = 'alto'
            GROUP BY ai.tipo_detectado
            ORDER BY total DESC, ai.tipo_detectado
            LIMIT 6
            """
        ).fetchall()
        atual = conexao_aberta.execute(
            """
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'alto' THEN 1 ELSE 0 END), 0) AS alto,
                   COALESCE(SUM(CASE WHEN acao = 'enviou' THEN 1 ELSE 0 END), 0) AS enviou
            FROM alertas
            WHERE data_hora >= ?
            """,
            (de_atual,),
        ).fetchone()
        anterior = conexao_aberta.execute(
            """
            SELECT COUNT(*) AS total,
                   COALESCE(SUM(CASE WHEN nivel_risco = 'alto' THEN 1 ELSE 0 END), 0) AS alto,
                   COALESCE(SUM(CASE WHEN acao = 'enviou' THEN 1 ELSE 0 END), 0) AS enviou
            FROM alertas
            WHERE data_hora >= ? AND data_hora < ?
            """,
            (de_anterior, de_atual),
        ).fetchone()
        # Só os campos necessários para a série diária/semanal, e só a janela
        # exibida: o gráfico não precisa do restante da base.
        linhas_serie = conexao_aberta.execute(
            """
            SELECT data_hora, nivel_risco, acao
            FROM alertas
            WHERE data_hora >= ?
            ORDER BY data_hora
            """,
            (de_serie,),
        ).fetchall()
        linhas_ultimos = conexao_aberta.execute(
            "SELECT * FROM alertas ORDER BY data_hora DESC LIMIT 5"
        ).fetchall()
        itens_ultimos = {}
        ids_ultimos = [linha["id"] for linha in linhas_ultimos]
        if ids_ultimos:
            marcadores = ", ".join("?" for _ in ids_ultimos)
            for item in conexao_aberta.execute(
                f"""
                SELECT alerta_id, tipo_detectado, risco, area
                FROM alerta_itens
                WHERE alerta_id IN ({marcadores})
                ORDER BY id
                """,
                tuple(ids_ultimos),
            ).fetchall():
                itens_ultimos.setdefault(item["alerta_id"], []).append(dict(item))
    finally:
        conexao_aberta.close()

    total = int(totais["total"] or 0)
    total_alto = int(totais["alto"] or 0)
    total_enviou = int(totais["enviou"] or 0)
    total_cancelou = total - total_enviou

    por_nivel = {nivel: 0 for nivel in db.NIVEIS}
    for linha in linhas_nivel:
        if linha["nivel_risco"] in por_nivel:
            por_nivel[linha["nivel_risco"]] = int(linha["total"] or 0)

    por_origem = {origem: 0 for origem in db.ORIGENS}
    for linha in linhas_origem:
        if linha["origem"] in por_origem:
            por_origem[linha["origem"]] = int(linha["total"] or 0)

    sites = [{"site": linha["site"], "total": int(linha["total"] or 0)} for linha in linhas_site]

    por_departamento = []
    for linha in linhas_departamento:
        dados = {
            "total": int(linha["total"] or 0),
            "alto": int(linha["alto"] or 0),
            "medio": int(linha["medio"] or 0),
            "baixo": int(linha["baixo"] or 0),
            "enviou": int(linha["enviou"] or 0),
            "cancelou": int(linha["cancelou"] or 0),
        }
        por_departamento.append(
            {
                "departamento": linha["departamento"],
                **dados,
                "taxa_alto": percentual(dados["alto"], dados["total"]),
                "taxa_envio": percentual(dados["enviou"], dados["total"]),
            }
        )

    gargalos = [
        item
        for item in por_departamento
        if item["total"] >= 3 and item["taxa_alto"] >= limiar
    ]

    tipos = [dict(linha) for linha in linhas_tipos]
    tipos_alto = [dict(linha) for linha in linhas_tipos_alto]

    # Cancelamentos após alertas de risco médio/alto — todo o período registrado.
    acao_por_nivel = {
        "alto": {"total": 0, "cancelou": 0, "enviou": 0},
        "medio": {"total": 0, "cancelou": 0, "enviou": 0},
    }
    for linha in linhas_acao_nivel:
        registro = acao_por_nivel.get(linha["nivel_risco"])
        if registro is None:
            continue
        registro["total"] = int(linha["total"] or 0)
        registro["enviou"] = int(linha["enviou"] or 0)
        registro["cancelou"] = registro["total"] - registro["enviou"]

    dias = []
    for indice in range(periodo - 1, -1, -1):
        dia = hoje - timedelta(days=indice)
        dias.append(
            {"data": dia.isoformat(), "total": 0, "alto": 0, "medio": 0, "baixo": 0, "cancelou": 0}
        )
    indice_por_dia = {dia["data"]: numero for numero, dia in enumerate(dias)}
    inicio_semana_atual = hoje - timedelta(days=hoje.weekday())
    por_semana = []
    for indice in range(5, -1, -1):
        inicio = inicio_semana_atual - timedelta(weeks=indice)
        por_semana.append(
            {
                "rotulo": f"S{6 - indice}",
                "inicio": inicio.isoformat(),
                "fim": (inicio + timedelta(days=6)).isoformat(),
                "total": 0,
                "enviou": 0,
            }
        )
    for linha in linhas_serie:
        chave = dia_local(linha["data_hora"])
        posicao = indice_por_dia.get(chave)
        if posicao is not None:
            dias[posicao]["total"] += 1
            if linha["nivel_risco"] in ("alto", "medio", "baixo"):
                dias[posicao][linha["nivel_risco"]] += 1
            if linha["acao"] == "cancelou":
                dias[posicao]["cancelou"] += 1
        for semana in por_semana:
            if semana["inicio"] <= chave <= semana["fim"]:
                semana["total"] += 1
                if linha["acao"] == "enviou":
                    semana["enviou"] += 1
                break
    for semana in por_semana:
        # Semana sem alertas não tem taxa: fica nula para o gráfico tratar
        # como lacuna, em vez de desenhar um ponto em 0%.
        semana["taxa_envio"] = (
            percentual(semana["enviou"], semana["total"]) if semana["total"] else None
        )

    periodo_total = int(atual["total"] or 0)
    periodo_alto = int(atual["alto"] or 0)
    periodo_enviou = int(atual["enviou"] or 0)
    anterior_total = int(anterior["total"] or 0)
    anterior_alto = int(anterior["alto"] or 0)
    anterior_enviou = int(anterior["enviou"] or 0)

    if anterior_total:
        variacao = round((periodo_total - anterior_total) / anterior_total * 100, 1)
        direcao = "aumento" if variacao > 0 else "reducao" if variacao < 0 else "estavel"
    else:
        variacao = None
        direcao = "sem_base" if periodo_total else "sem_dados"

    # Os dois percentuais comparam a mesma janela: período atual x período
    # anterior. Antes, o risco atual vinha do histórico inteiro e era comparado
    # com a janela anterior — períodos diferentes na mesma variação.
    taxa_envio_atual = percentual(periodo_enviou, periodo_total)
    taxa_envio_anterior = percentual(anterior_enviou, anterior_total) if anterior_total else None
    taxa_alto_periodo = percentual(periodo_alto, periodo_total)
    taxa_alto_anterior = percentual(anterior_alto, anterior_total) if anterior_total else None
    tendencia = {
        "periodo": periodo,
        "atual": periodo_total,
        "anterior": anterior_total,
        "variacao": variacao,
        "direcao": direcao,
        "taxa_envio_atual": taxa_envio_atual,
        "taxa_envio_anterior": taxa_envio_anterior,
        "variacao_envio": (
            round(taxa_envio_atual - taxa_envio_anterior, 1)
            if taxa_envio_anterior is not None
            else None
        ),
        "taxa_alto_atual": taxa_alto_periodo,
        "taxa_alto_anterior": taxa_alto_anterior,
        "variacao_risco": (
            round(taxa_alto_periodo - taxa_alto_anterior, 1)
            if taxa_alto_anterior is not None
            else None
        ),
    }

    cancelamentos_por_nivel = []
    for nivel in ("alto", "medio"):
        registro = acao_por_nivel[nivel]
        cancelamentos_por_nivel.append(
            {
                "nivel": nivel,
                "total": registro["total"],
                "cancelou": registro["cancelou"],
                "enviou": registro["enviou"],
                "taxa_cancelamento": percentual(registro["cancelou"], registro["total"]),
            }
        )
    total_risco = sum(item["total"] for item in cancelamentos_por_nivel)
    cancelados_risco = sum(item["cancelou"] for item in cancelamentos_por_nivel)
    cancelamentos = {
        "total": total_risco,
        "cancelados": cancelados_risco,
        "enviados": total_risco - cancelados_risco,
        "taxa_cancelamento": percentual(cancelados_risco, total_risco),
        "por_nivel": cancelamentos_por_nivel,
    }

    # Cobertura do monitoramento: sem ela, ausência de alertas pode ser lida
    # como ausência de risco.
    politica_monitoramento = obter_politica_monitoramento()
    cobertura = {
        "monitoramento_ativo": politica_monitoramento["monitoramento_ativo"],
        "ias_total": len(catalogo_de_sites()),
        "ias_ativas": len(politica_monitoramento["sites_ativos"]),
        "dispositivos_ativos": db.contar_dispositivos(),
    }

    ultimos = [
        serializar_alerta(linha, itens_ultimos.get(linha["id"], []))
        for linha in linhas_ultimos
    ]

    return jsonify(
        {
            # Todo o período registrado.
            "total": total,
            "total_alto": total_alto,
            "total_enviou": total_enviou,
            "total_cancelou": total_cancelou,
            "taxa_envio": percentual(total_enviou, total),
            "taxa_alto": percentual(total_alto, total),
            "por_nivel": por_nivel,
            "por_acao": {"enviou": total_enviou, "cancelou": total_cancelou},
            "por_origem": por_origem,
            "por_site": sites,
            "cancelamentos": cancelamentos,
            "tipos_alto": tipos_alto,
            "tipos": tipos,
            "por_departamento": por_departamento,
            "gargalos": gargalos,
            "tipos_distintos": int(tipos_distintos or 0),
            "departamentos_ativos": len(por_departamento),
            # Últimos `dias` — a mesma janela do gráfico de evolução.
            "periodo": periodo,
            "periodo_dias": periodo,
            "periodo_inicio": inicio_atual.isoformat(),
            "periodo_fim": hoje.isoformat(),
            "periodo_total": periodo_total,
            "periodo_alto": periodo_alto,
            "periodo_enviou": periodo_enviou,
            "periodo_taxa_envio": taxa_envio_atual,
            "periodo_taxa_alto": taxa_alto_periodo,
            "por_semana": por_semana,
            "cobertura": cobertura,
            "limiar": limiar,
            "evolucao": dias,
            "tendencia": tendencia,
            "ultimos": ultimos,
        }
    )


# ---------------------------------------------------------------------------
# API administrativa — alertas
# ---------------------------------------------------------------------------

@app.get("/api/admin/alertas")
@exigir_sessao_api
def api_listar_alertas():
    where, parametros = condicoes_de_filtro(request.args)
    pagina = max(1, request.args.get("pagina", default=1, type=int) or 1)
    por_pagina = request.args.get("por_pagina", default=12, type=int) or 12
    por_pagina = max(5, min(50, por_pagina))

    conexao_aberta = conexao()
    try:
        total = conexao_aberta.execute(
            f"SELECT COUNT(*) AS total FROM alertas a{where}", parametros
        ).fetchone()["total"]
        total_paginas = max(1, -(-total // por_pagina))
        pagina = min(pagina, total_paginas)
        deslocamento = (pagina - 1) * por_pagina

        linhas = conexao_aberta.execute(
            f"""
            SELECT a.* FROM alertas a{where}
            ORDER BY a.data_hora DESC
            LIMIT ? OFFSET ?
            """,
            parametros + [por_pagina, deslocamento],
        ).fetchall()

        ids = [linha["id"] for linha in linhas]
        itens = []
        if ids:
            marcadores = ",".join("?" for _ in ids)
            itens = conexao_aberta.execute(
                f"""
                SELECT alerta_id, tipo_detectado, risco, area
                FROM alerta_itens
                WHERE alerta_id IN ({marcadores})
                ORDER BY id
                """,
                ids,
            ).fetchall()
    finally:
        conexao_aberta.close()

    itens_por_alerta = {}
    for item in itens:
        itens_por_alerta.setdefault(item["alerta_id"], []).append(
            {
                "tipo_detectado": item["tipo_detectado"],
                "risco": item["risco"],
                "area": item["area"],
            }
        )

    return jsonify(
        {
            "registros": [
                serializar_alerta(linha, itens_por_alerta.get(linha["id"], []))
                for linha in linhas
            ],
            "total": total,
            "pagina": pagina,
            "total_paginas": total_paginas,
            "por_pagina": por_pagina,
        }
    )


@app.get("/api/admin/alertas/contagem")
@exigir_sessao_api
def api_contar_alertas():
    """Quantos alertas seriam afetados pelos filtros informados.

    Serve à confirmação da exclusão por período: a interface mostra o número
    antes de apagar qualquer coisa e desabilita o botão quando não há registros.
    """
    where, parametros = condicoes_de_filtro(request.args)
    conexao_aberta = conexao()
    try:
        total = conexao_aberta.execute(
            f"SELECT COUNT(*) AS total FROM alertas a{where}", parametros
        ).fetchone()["total"]
    finally:
        conexao_aberta.close()
    return jsonify({"total": int(total or 0)})


@app.get("/api/admin/alertas/<int:alerta_id>")
@exigir_sessao_api
def api_detalhar_alerta(alerta_id: int):
    conexao_aberta = conexao()
    try:
        linha = conexao_aberta.execute(
            "SELECT * FROM alertas WHERE id = ?", (alerta_id,)
        ).fetchone()
        if linha is None:
            return jsonify({"erro": "Alerta não encontrado."}), 404
        return jsonify(serializar_alerta(linha, itens_do_alerta(conexao_aberta, alerta_id)))
    finally:
        conexao_aberta.close()


@app.delete("/api/admin/alertas/<int:alerta_id>")
@exigir_sessao_api
def api_remover_alerta(alerta_id: int):
    conexao_aberta = conexao()
    try:
        linha = conexao_aberta.execute(
            "SELECT data_hora, departamento, site FROM alertas WHERE id = ?", (alerta_id,)
        ).fetchone()
        cursor = conexao_aberta.execute("DELETE FROM alertas WHERE id = ?", (alerta_id,))
        conexao_aberta.commit()
        if cursor.rowcount == 0:
            return jsonify({"erro": "Alerta não encontrado."}), 404
        # O histórico administrativo registra quem excluiu, quando e qual
        # alerta saiu. Ele fica em tabela própria e não é afetado pela exclusão.
        descricao = f"excluiu o alerta #{alerta_id}"
        if linha is not None:
            descricao += (
                f" de {hora_local(linha['data_hora'])}"
                f" · {linha['departamento']} · {linha['site']}"
            )
        registrar_atividade_admin("excluiu", "alerta", descricao + ".")
        return jsonify({"mensagem": "Alerta excluído.", "removidos": cursor.rowcount})
    finally:
        conexao_aberta.close()


@app.post("/api/admin/alertas/limpar-periodo")
@exigir_sessao_api
def api_limpar_por_periodo():
    corpo = ler_corpo()
    de = str(corpo.get("de") or "").strip()
    ate = str(corpo.get("ate") or "").strip()
    try:
        data_de = datetime.strptime(de, "%Y-%m-%d").date()
        data_ate = datetime.strptime(ate, "%Y-%m-%d").date()
    except ValueError as erro:
        raise ErroValidacao("Informe as duas datas no formato AAAA-MM-DD.") from erro
    if data_de > data_ate:
        raise ErroValidacao("A data inicial não pode ser posterior à data final.")
    # O calendário do painel já impede dias futuros; a rota repete a regra para
    # que nenhuma requisição direta apague registros fora do período real.
    if data_ate > datetime.now(FUSO).date():
        raise ErroValidacao("A data final não pode ser posterior a hoje.")

    inicio = limite_utc(de)
    fim = limite_utc(ate, fim=True)
    conexao_aberta = conexao()
    try:
        cursor = conexao_aberta.execute(
            "DELETE FROM alertas WHERE data_hora >= ? AND data_hora < ?",
            (inicio, fim),
        )
        conexao_aberta.commit()
        if cursor.rowcount:
            registrar_atividade_admin(
                "excluiu",
                "alerta",
                f'excluiu {quantidade(cursor.rowcount, "alerta", "alertas")} do período de '
                f'{data_de.strftime("%d/%m/%Y")} a {data_ate.strftime("%d/%m/%Y")}.',
            )
        return jsonify({"removidos": cursor.rowcount, "de": de, "ate": ate})
    finally:
        conexao_aberta.close()


@app.delete("/api/admin/alertas")
@exigir_superadmin_api
def api_limpar_tudo():
    conexao_aberta = conexao()
    try:
        cursor = conexao_aberta.execute("DELETE FROM alertas")
        conexao_aberta.commit()
        if cursor.rowcount:
            registrar_atividade_admin(
                "excluiu",
                "alerta",
                "excluiu o único alerta."
                if cursor.rowcount == 1
                else f"excluiu todos os {cursor.rowcount} alertas.",
            )
        return jsonify({"removidos": cursor.rowcount})
    finally:
        conexao_aberta.close()


# O PDF monta todas as páginas em memória, então tem um teto de segurança. O
# CSV não tem teto: é transmitido em lotes à medida que é gerado.
LIMITE_EXPORTACAO_PDF = 20_000
TAMANHO_LOTE_EXPORTACAO = 1_000


def _lotes_de_alertas(where: str, parametros, separador: str = " | ", tamanho: int = TAMANHO_LOTE_EXPORTACAO):
    """Percorre os alertas filtrados em lotes, sem carregar a base inteira.

    A paginação é por chave (data_hora, id), não por OFFSET: cada lote continua
    exatamente de onde o anterior parou, mesmo com muitos registros. Os mesmos
    filtros da listagem são aplicados — o arquivo exportado corresponde ao que
    a tela mostra, só que completo.
    """
    conexao_aberta = conexao()
    try:
        ultimo = None
        while True:
            condicoes = []
            valores = list(parametros)
            if ultimo is not None:
                condicoes.append("(a.data_hora, a.id) < (?, ?)")
                valores.extend([ultimo[0], ultimo[1]])
            if where.startswith(" WHERE "):
                condicoes.append(where[len(" WHERE ") :])
            clausula = (" WHERE " + " AND ".join(condicoes)) if condicoes else ""
            linhas = conexao_aberta.execute(
                f"""
                SELECT a.*, GROUP_CONCAT(ai.tipo_detectado, '{separador}') AS tipos
                FROM alertas a
                LEFT JOIN alerta_itens ai ON ai.alerta_id = a.id
                {clausula}
                GROUP BY a.id
                ORDER BY a.data_hora DESC, a.id DESC
                LIMIT ?
                """,
                valores + [tamanho],
            ).fetchall()
            if not linhas:
                break
            yield linhas
            if len(linhas) < tamanho:
                break
            ultimo = (linhas[-1]["data_hora"], linhas[-1]["id"])
    finally:
        conexao_aberta.close()


@app.get("/api/admin/exportar.csv")
@exigir_sessao_api
def api_exportar_csv():
    """Exporta todos os alertas que correspondem aos filtros, em lotes.

    Antes a consulta tinha LIMIT 5000: um arquivo aparentemente completo podia
    omitir registros sem avisar. Agora a resposta é transmitida linha a linha,
    então o tamanho do arquivo não fica limitado pela memória do processo.
    """
    where, parametros = condicoes_de_filtro(request.args)
    rotulos = {"baixo": "Baixo", "medio": "Médio", "alto": "Alto"}
    origens = {
        "texto": "Texto digitado",
        "colagem": "Colagem",
        "imagem": "Print ou imagem",
        "pdf": "Arquivo PDF",
        "anexo": "Imagem e PDF",
    }

    def gerar():
        saida = io.StringIO()
        escritor = csv.writer(saida, delimiter=";", lineterminator="\r\n")
        escritor.writerow(
            [
                "Data/hora",
                "Site",
                "Origem",
                "Departamento",
                "Colaborador",
                "Nível",
                "Decisão",
                "Categorias",
            ]
        )
        yield "\ufeff" + saida.getvalue()
        for lote in _lotes_de_alertas(where, parametros, " | "):
            saida.seek(0)
            saida.truncate(0)
            for linha in lote:
                escritor.writerow(
                    [
                        hora_local(linha["data_hora"]),
                        linha["site"],
                        origens.get(linha["origem"], "Texto digitado"),
                        linha["departamento"],
                        linha["colaborador"] or "Não informado",
                        rotulos.get(linha["nivel_risco"], linha["nivel_risco"]),
                        "Enviou" if linha["acao"] == "enviou" else "Cancelou",
                        linha["tipos"] or "",
                    ]
                )
            yield saida.getvalue()

    resposta = Response(stream_with_context(gerar()), mimetype="text/csv; charset=utf-8")
    resposta.headers["Content-Disposition"] = 'attachment; filename="alertas-sentinela.csv"'
    resposta.headers["X-Content-Type-Options"] = "nosniff"
    return resposta


@app.get("/api/admin/exportar.pdf")
@exigir_sessao_api
def api_exportar_pdf():
    """Mesma listagem do CSV, em PDF — gerado em memória, sem dependências.

    O PDF precisa montar todas as páginas antes de responder, então usa um teto
    de segurança. Quando ele é atingido, o próprio arquivo informa quantos
    registros existem e que o CSV traz a base completa.
    """
    where, parametros = condicoes_de_filtro(request.args)
    rotulos = {"baixo": "Baixo", "medio": "Médio", "alto": "Alto"}
    origens = {
        "texto": "Texto",
        "colagem": "Colagem",
        "imagem": "Imagem",
        "pdf": "PDF",
        "anexo": "Imagem+PDF",
    }

    conexao_aberta = conexao()
    try:
        total = conexao_aberta.execute(
            f"SELECT COUNT(*) AS total FROM alertas a{where}", parametros
        ).fetchone()["total"]
    finally:
        conexao_aberta.close()

    registros = []
    for lote in _lotes_de_alertas(where, parametros, " · "):
        for linha in lote:
            registros.append(
                [
                    hora_local(linha["data_hora"]),
                    linha["departamento"],
                    linha["colaborador"] or "Não informado",
                    linha["site"],
                    origens.get(linha["origem"], "Texto"),
                    rotulos.get(linha["nivel_risco"], linha["nivel_risco"]),
                    "Enviou" if linha["acao"] == "enviou" else "Cancelou",
                    linha["tipos"] or "",
                ]
            )
        if len(registros) >= LIMITE_EXPORTACAO_PDF:
            break

    truncado = total > len(registros)
    filtros = []
    if request.args.get("de"):
        filtros.append("de " + request.args["de"])
    if request.args.get("ate"):
        filtros.append("até " + request.args["ate"])
    if request.args.get("departamento") and request.args["departamento"] != "todos":
        filtros.append("departamento " + request.args["departamento"])
    if request.args.get("nivel") and request.args["nivel"] != "todos":
        filtros.append("risco " + rotulos.get(request.args["nivel"], request.args["nivel"]))

    contagem = (
        "1 registro" if len(registros) == 1 else f"{len(registros)} registros"
    )
    if truncado:
        contagem += f" de {total} (limite de {LIMITE_EXPORTACAO_PDF} por arquivo)"
    subtitulo = "Auditoria de alertas · " + contagem
    subtitulo += " · " + " · ".join(filtros) if filtros else " · sem filtro"

    nota = "Somente metadados: o texto digitado nunca é armazenado."
    if truncado:
        nota += " Este PDF traz os registros mais recentes até o limite de arquivo; a exportação em CSV inclui todos os registros filtrados."

    conteudo = pdf.gerar_pdf(
        "Sentinela · relatório de alertas",
        subtitulo,
        [
            ("Data/hora", 1.15),
            ("Departamento", 1.1),
            ("Colaborador", 1.05),
            ("Site", 1.25),
            ("Origem", 0.85),
            ("Nível", 0.62),
            ("Decisão", 0.85),
            ("Categorias", 2.4),
        ],
        registros,
        nota,
        gerado_em=datetime.now(FUSO).strftime("%d/%m/%Y %H:%M"),
    )
    return Response(
        conteudo,
        mimetype="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="alertas-sentinela.pdf"'},
    )


@app.get("/api/admin/departamentos")
@exigir_sessao_api
def api_listar_departamentos():
    """Departamentos que já aparecem em alertas, incluindo “Não informado”."""
    conexao_aberta = conexao()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT departamento, COUNT(*) AS total
            FROM alertas
            GROUP BY departamento
            ORDER BY LOWER(departamento)
            """
        ).fetchall()
    finally:
        conexao_aberta.close()
    return jsonify(
        [
            {"departamento": linha["departamento"], "total": linha["total"]}
            for linha in linhas
        ]
    )


# ---------------------------------------------------------------------------
# API administrativa — instalação e contas de administrador
# ---------------------------------------------------------------------------

@app.get("/api/admin/instalacao")
@exigir_sessao_api
def api_instalacao():
    url_base = url_publica_do_servidor()
    token = token_esperado()
    return jsonify(
        {
            "url_base": url_base,
            "download_url": url_for("baixar_extensao_configurada", _external=True),
            # O código de conexão leva a URL junto para a extensão funcionar
            # também quando foi instalada pelo ZIP público (sem config.js).
            "codigo": f"{url_base}|{token}",
            "token": token,
            "codigo_versao": db.token_versao_api(),
            "dispositivos_vinculados": db.contar_dispositivos(db.token_versao_api()),
            "dispositivos_total": db.contar_dispositivos(),
            "superadmin": db.admin_e_superadmin(session.get("admin_id")),
            "versao": VERSAO,
        }
    )


@app.post("/api/admin/instalacao/renovar-token")
@exigir_sessao_api
def api_renovar_token():
    if (os.environ.get("SENTINELA_API_TOKEN") or "").strip():
        raise ErroValidacao(
            "O código é definido pela configuração do servidor. Atualize a configuração e reinicie o serviço."
        )
    resultado = db.renovar_token_api()
    invalidar_cache_config()
    registrar_atividade_admin("renovou", "codigo", "renovou o código de conexão.")
    return jsonify(
        {
            **resultado,
            "mensagem": (
                "Código renovado. Nenhum dispositivo estava vinculado ao código anterior."
                if resultado["dispositivos_vinculados"] == 0
                else (
                    "Código renovado. 1 dispositivo ainda vinculado usa o código anterior e precisa ser reconfigurado."
                    if resultado["dispositivos_vinculados"] == 1
                    else f"Código renovado. {resultado['dispositivos_vinculados']} dispositivos ainda vinculados usam o código anterior e precisam ser reconfigurados."
                )
            ),
        }
    )


def status_do_dispositivo(item, versao_atual: int) -> str:
    """Classifica o dispositivo com dados que o servidor consegue observar.

    Não é possível distinguir, sem um sinal da máquina, entre computador
    desligado, rede indisponível e extensão desativada/removida sem aviso.
    Todos esses casos aparecem como “sem sinal” após o limite configurado.
    """
    if not item.get("ativo"):
        return "removida"
    try:
        ultimo = como_utc(item.get("ultimo_visto"))
    except (TypeError, ValueError):
        return "sem_sinal"
    if (datetime.utcnow() - ultimo).total_seconds() > LIMITE_SEM_SINAL_MINUTOS * 60:
        return "sem_sinal"
    if item.get("codigo_versao") != versao_atual:
        return "desatualizada"
    return "ativo"


@app.get("/api/admin/dispositivos")
@exigir_sessao_api
def api_listar_dispositivos():
    versao_atual = db.token_versao_api()
    alertas_por_colaborador = db.contar_alertas_por_colaborador()
    dispositivos = []
    for item in db.listar_dispositivos():
        chave_colaborador = str(item.get("colaborador") or "").strip().casefold()
        dispositivos.append(
            {
                **item,
                "codigo_atual": item["codigo_versao"] == versao_atual,
                "status": status_do_dispositivo(item, versao_atual),
                "alertas_emitidos": alertas_por_colaborador.get(chave_colaborador, 0),
                "ultimo_visto": iso_para_navegador(item["ultimo_visto"]),
                "primeiro_visto": iso_para_navegador(item["primeiro_visto"]),
            }
        )
    total = sum(1 for item in dispositivos if item["ativo"])
    return jsonify(
        {
            "dispositivos": dispositivos,
            "codigo_versao": versao_atual,
            "total": total,
            "removidos": len(dispositivos) - total,
        }
    )


@app.delete("/api/admin/dispositivos/<dispositivo_id>")
@exigir_sessao_api
def api_desconectar_dispositivo(dispositivo_id: str):
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,80}", dispositivo_id or ""):
        return jsonify({"erro": "Dispositivo inválido."}), 400
    dispositivo = next(
        (item for item in db.listar_dispositivos() if item["id"] == dispositivo_id),
        None,
    )
    if db.desconectar_dispositivo(dispositivo_id) == 0:
        return jsonify({"erro": "Dispositivo não encontrado ou já desconectado."}), 404
    identificacao = (dispositivo or {}).get("colaborador") or "não identificado"
    registrar_atividade_admin(
        "desconectou",
        "dispositivo",
        f'desconectou o dispositivo de “{identificacao}”.',
    )
    return jsonify(
        {
            "mensagem": "Dispositivo desconectado. Ele pode voltar ao salvar um código de conexão renovado nas Opções."
        }
    )


def validar_senha_admin(valor) -> str:
    if not isinstance(valor, str) or len(valor.strip()) < 8:
        raise ErroValidacao("A senha deve ter pelo menos 8 caracteres.")
    return valor


@app.get("/api/admin/usuarios")
@exigir_sessao_api
def api_listar_usuarios():
    atual = session.get("admin_id")
    eu_sou_superadmin = db.admin_e_superadmin(atual)
    return jsonify(
        {
            "superadmin": eu_sou_superadmin,
            "usuarios": [
                {
                    "id": admin["id"],
                    "usuario": admin["usuario"],
                    "criado_em": iso_para_navegador(admin["criado_em"]),
                    "atual": admin["id"] == atual,
                    "superadmin": bool(admin["superadmin"]),
                }
                for admin in db.listar_admins()
            ],
        }
    )


@app.get("/api/admin/atividades")
@exigir_sessao_api
def api_listar_atividades():
    pagina = max(1, request.args.get("pagina", default=1, type=int) or 1)
    por_pagina = request.args.get("por_pagina", default=8, type=int) or 8
    por_pagina = max(5, min(50, por_pagina))

    total = db.contar_atividades()
    total_paginas = max(1, -(-total // por_pagina))
    pagina = min(pagina, total_paginas)

    return jsonify(
        {
            "atividades": [
                {
                    **item,
                    "criado_em": iso_para_navegador(item["criado_em"]),
                }
                for item in db.listar_atividades(pagina, por_pagina)
            ],
            "total": total,
            "pagina": pagina,
            "total_paginas": total_paginas,
            "por_pagina": por_pagina,
        }
    )


@app.delete("/api/admin/atividades")
@exigir_superadmin_api
def api_limpar_atividades():
    removidos = db.limpar_atividades()
    # A limpeza não é registrada em atividades_admin: o objetivo é deixar o
    # histórico realmente vazio. O evento fica no log do servidor.
    app.logger.info(
        "Superadmin %s excluiu %s atividades administrativas.",
        session.get("admin_usuario", "admin"),
        removidos,
    )
    return jsonify(
        {
            "removidos": removidos,
            "mensagem": "Histórico de atividades excluído.",
        }
    )


@app.post("/api/admin/usuarios")
@exigir_superadmin_api
def api_criar_usuario():
    corpo = ler_corpo()
    usuario = texto_obrigatorio(corpo.get("usuario"), "Usuário", 40)
    if not re.fullmatch(r"[A-Za-z0-9._@-]{3,40}", usuario):
        raise ErroValidacao("Use letras, números, ponto, hífen, @ ou _ no usuário.")
    senha = validar_senha_admin(corpo.get("senha"))

    conexao_aberta = conexao()
    try:
        existente = conexao_aberta.execute(
            "SELECT id FROM usuarios_admin WHERE LOWER(usuario) = LOWER(?)", (usuario,)
        ).fetchone()
    finally:
        conexao_aberta.close()
    if existente:
        return jsonify({"erro": "Já existe um administrador com esse usuário."}), 409

    novo_id = db.criar_admin(usuario, senha)
    registrar_atividade_admin(
        "criou", "administrador", f'criou o administrador “{usuario}”.'
    )
    return jsonify({"id": novo_id, "mensagem": "Administrador criado."}), 201


@app.delete("/api/admin/usuarios/<int:admin_id>")
@exigir_superadmin_api
def api_remover_usuario(admin_id: int):
    if admin_id == session.get("admin_id"):
        raise ErroValidacao("Você não pode excluir a sua própria conta.")
    conexao_aberta = conexao()
    try:
        alvo = conexao_aberta.execute(
            "SELECT usuario, superadmin FROM usuarios_admin WHERE id = ?", (admin_id,)
        ).fetchone()
    finally:
        conexao_aberta.close()
    if alvo is None:
        return jsonify({"erro": "Administrador não encontrado."}), 404
    if alvo["superadmin"]:
        return jsonify({"erro": "O superadmin inicial não pode ser excluído."}), 403
    if db.remover_admin(admin_id) == 0:
        return jsonify({"erro": "Administrador não encontrado."}), 404
    registrar_atividade_admin(
        "excluiu", "administrador", f'excluiu o administrador “{alvo["usuario"]}”.'
    )
    return jsonify({"mensagem": "Administrador excluído."})


@app.put("/api/admin/usuarios/<int:admin_id>/senha")
@exigir_sessao_api
def api_trocar_senha(admin_id: int):
    corpo = ler_corpo()

    # Administradores comuns só trocam a própria senha. O superadmin pode
    # redefinir a senha de contas comuns, mas não a própria sem confirmar a atual.
    if admin_id != session.get("admin_id"):
        if not db.admin_e_superadmin(session.get("admin_id")):
            return jsonify({"erro": "Apenas o superadmin pode alterar a senha de outra conta."}), 403
        conexao_aberta = conexao()
        try:
                    alvo = conexao_aberta.execute(
            "SELECT usuario, superadmin FROM usuarios_admin WHERE id = ?", (admin_id,)
        ).fetchone()
        finally:
            conexao_aberta.close()
        if alvo is None:
            return jsonify({"erro": "Administrador não encontrado."}), 404
        if alvo["superadmin"]:
            return jsonify({"erro": "A senha do superadmin só pode ser alterada por ele."}), 403

    # Trocar senha exige a senha atual da conta logada: quem já está com a
    # sessão aberta não consegue definir uma senha nova sem conhecê-la.
    senha_atual = corpo.get("senha_atual")
    if not isinstance(senha_atual, str) or not senha_atual:
        raise ErroValidacao("Informe a senha atual para trocar a senha.")

    conexao_aberta = conexao()
    try:
        linha = conexao_aberta.execute(
            "SELECT senha_hash FROM usuarios_admin WHERE id = ?",
            (session.get("admin_id"),),
        ).fetchone()
    finally:
        conexao_aberta.close()

    if linha is None or not check_password_hash(linha["senha_hash"], senha_atual):
        raise ErroValidacao("Senha atual incorreta.")

    senha = validar_senha_admin(corpo.get("senha"))
    if db.trocar_senha_admin(admin_id, senha) == 0:
        return jsonify({"erro": "Administrador não encontrado."}), 404
    alvo_usuario = alvo["usuario"] if admin_id != session.get("admin_id") else session.get("admin_usuario", "admin")
    registrar_atividade_admin(
        "alterou",
        "administrador",
        "alterou a própria senha."
        if admin_id == session.get("admin_id")
        else f'alterou a senha de “{alvo_usuario}”.',
    )
    return jsonify({"mensagem": "Senha atualizada."})


# ---------------------------------------------------------------------------
# API administrativa — áreas
# ---------------------------------------------------------------------------

@app.get("/api/admin/areas")
@exigir_sessao_api
def api_listar_areas():
    conexao_aberta = conexao()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT a.id, a.nome, a.descricao,
                   (SELECT COUNT(*) FROM alertas al WHERE al.departamento = a.nome)
                       AS total_alertas
            FROM areas a
            ORDER BY LOWER(a.nome)
            """
        ).fetchall()
        return jsonify(
            [
                {
                    "id": linha["id"],
                    "nome": linha["nome"],
                    "descricao": linha["descricao"] or "",
                    "total_alertas": linha["total_alertas"],
                }
                for linha in linhas
            ]
        )
    finally:
        conexao_aberta.close()


def validar_area(corpo: dict) -> tuple:
    nome = texto_obrigatorio(corpo.get("nome"), "Nome da área", 60)
    descricao = texto_opcional(corpo.get("descricao"), "Descrição", 240)
    return nome, descricao


@app.post("/api/admin/areas")
@exigir_sessao_api
def api_criar_area():
    nome, descricao = validar_area(ler_corpo())
    conexao_aberta = conexao()
    try:
        existente = conexao_aberta.execute(
            "SELECT id FROM areas WHERE LOWER(nome) = LOWER(?)", (nome,)
        ).fetchone()
        if existente:
            return jsonify({"erro": "Já existe uma área com esse nome."}), 409
        novo_id = db.inserir_id(
            conexao_aberta,
            "INSERT INTO areas (nome, descricao) VALUES (?, ?)",
            (nome, descricao),
        )
        conexao_aberta.commit()
        invalidar_cache_config()
        registrar_atividade_admin("criou", "departamento", f'criou o departamento “{nome}”.')
        return jsonify({"id": novo_id, "mensagem": "Área criada."}), 201
    finally:
        conexao_aberta.close()


@app.put("/api/admin/areas/<int:area_id>")
@exigir_sessao_api
def api_atualizar_area(area_id: int):
    nome, descricao = validar_area(ler_corpo())
    conexao_aberta = conexao()
    try:
        atual = conexao_aberta.execute(
            "SELECT nome FROM areas WHERE id = ?", (area_id,)
        ).fetchone()
        if not atual:
            return jsonify({"erro": "Área não encontrada."}), 404
        existente = conexao_aberta.execute(
            "SELECT id FROM areas WHERE LOWER(nome) = LOWER(?) AND id <> ?",
            (nome, area_id),
        ).fetchone()
        if existente:
            return jsonify({"erro": "Já existe uma área com esse nome."}), 409
        conexao_aberta.execute(
            "UPDATE areas SET nome = ?, descricao = ? WHERE id = ?",
            (nome, descricao, area_id),
        )
        conexao_aberta.commit()
        invalidar_cache_config()
        descricao_atividade = f'editou o departamento “{atual["nome"]}”'
        if nome != atual["nome"]:
            descricao_atividade += f' e renomeou para “{nome}”'
        registrar_atividade_admin("editou", "departamento", descricao_atividade + ".")
        return jsonify({"mensagem": "Área atualizada."})
    finally:
        conexao_aberta.close()


@app.delete("/api/admin/areas/<int:area_id>")
@exigir_sessao_api
def api_remover_area(area_id: int):
    conexao_aberta = conexao()
    try:
        atual = conexao_aberta.execute(
            "SELECT nome FROM areas WHERE id = ?", (area_id,)
        ).fetchone()
        cursor = conexao_aberta.execute("DELETE FROM areas WHERE id = ?", (area_id,))
        conexao_aberta.commit()
        if cursor.rowcount == 0:
            return jsonify({"erro": "Área não encontrada."}), 404
        invalidar_cache_config()
        registrar_atividade_admin(
            "excluiu",
            "departamento",
            f'excluiu o departamento “{atual["nome"]}”. As regras continuam '
            "ativas e os alertas anteriores foram mantidos.",
        )
        return jsonify({"mensagem": "Área excluída.", "regras_removidas": 0})
    finally:
        conexao_aberta.close()


# ---------------------------------------------------------------------------
# API administrativa — regras
# ---------------------------------------------------------------------------

@app.get("/api/admin/regras")
@exigir_sessao_api
def api_listar_regras():
    conexao_aberta = conexao()
    try:
        linhas = conexao_aberta.execute(
            """
            SELECT r.id, r.area_id, r.nome, r.tipo, r.padrao, r.risco, r.ativo,
                   r.categoria, r.risco_personalizado, a.nome AS area
            FROM regras r
            LEFT JOIN areas a ON a.id = r.area_id
            ORDER BY LOWER(COALESCE(r.categoria, '')), LOWER(r.nome)
            """
        ).fetchall()
        return jsonify(
            [
                {
                    "id": linha["id"],
                    "area_id": linha["area_id"],
                    "area": linha["area"],
                    "categoria": linha["categoria"],
                    "categoria_nome": regras.CATEGORIAS_POR_SLUG.get(linha["categoria"], ""),
                    "nome": linha["nome"],
                    "tipo": linha["tipo"],
                    "padrao": linha["padrao"],
                    "risco": linha["risco"],
                    "risco_personalizado": bool(linha["risco_personalizado"]),
                    "validacao_adicional": regras.VALIDACAO_ADICIONAL.get(
                        linha["nome"], ""
                    ),
                    "ativo": bool(linha["ativo"]),
                }
                for linha in linhas
            ]
        )
    finally:
        conexao_aberta.close()


def validar_regra(corpo: dict) -> dict:
    # Regras são globais: valem para todos os colaboradores, qualquer que seja
    # o departamento. O cadastro não exige (nem aceita) vínculo com área; a
    # natureza da informação fica na categoria.
    categoria = str(corpo.get("categoria") or "").strip()
    if categoria not in regras.CATEGORIAS_POR_SLUG:
        raise ErroValidacao("Selecione uma categoria de informação válida.")

    nome = texto_obrigatorio(corpo.get("nome"), "Nome da regra", 80)
    tipo = validar_tipo_regra(corpo.get("tipo"))
    padrao = texto_obrigatorio(corpo.get("padrao"), "Padrão", 500)
    risco = validar_nivel(corpo.get("risco"))
    ativo = 1 if corpo.get("ativo", True) else 0

    if tipo == "regex":
        validar_regex(padrao)

    return {
        "categoria": categoria,
        "nome": nome,
        "tipo": tipo,
        "padrao": padrao,
        "risco": risco,
        "ativo": ativo,
    }


@app.post("/api/admin/regras")
@exigir_sessao_api
def api_criar_regra():
    dados = validar_regra(ler_corpo())
    conexao_aberta = conexao()
    try:
        novo_id = db.inserir_id(
            conexao_aberta,
            """
            INSERT INTO regras (nome, tipo, padrao, risco, ativo, categoria)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                dados["nome"],
                dados["tipo"],
                dados["padrao"],
                dados["risco"],
                dados["ativo"],
                dados["categoria"],
            ),
        )
        conexao_aberta.commit()
        invalidar_cache_config()
        registrar_atividade_admin("criou", "regra", f'criou a regra “{dados["nome"]}”.')
        return jsonify({"id": novo_id, "mensagem": "Regra criada."}), 201
    finally:
        conexao_aberta.close()


@app.put("/api/admin/regras/<int:regra_id>")
@exigir_sessao_api
def api_atualizar_regra(regra_id: int):
    dados = validar_regra(ler_corpo())
    conexao_aberta = conexao()
    try:
        atual = conexao_aberta.execute(
            "SELECT nome, tipo, padrao, risco, ativo, categoria FROM regras WHERE id = ?",
            (regra_id,),
        ).fetchone()
        if not atual:
            return jsonify({"erro": "Regra não encontrada."}), 404

        campos_alterados = any(
            dados[campo] != atual[campo]
            for campo in ("categoria", "nome", "tipo", "padrao", "risco")
        )
        mudou_ativo = dados["ativo"] != atual["ativo"]
        if not campos_alterados and not mudou_ativo:
            return jsonify({"mensagem": "Regra atualizada."})

        # Só um risco diferente do padrão vira personalizado; assim uma
        # atualização de matriz pode corrigir o padrão sem tocar na escolha
        # deliberada do administrador.
        risco_personalizado = (
            0
            if regras.RISCOS_PADRAO.get(dados["nome"]) == dados["risco"]
            else 1
        )
        conexao_aberta.execute(
            """
            UPDATE regras
            SET categoria = ?, nome = ?, tipo = ?, padrao = ?, risco = ?, ativo = ?,
                risco_personalizado = ?
            WHERE id = ?
            """,
            (
                dados["categoria"],
                dados["nome"],
                dados["tipo"],
                dados["padrao"],
                dados["risco"],
                dados["ativo"],
                risco_personalizado,
                regra_id,
            ),
        )
        conexao_aberta.commit()
        invalidar_cache_config()

        if mudou_ativo and not campos_alterados:
            if dados["ativo"]:
                registrar_atividade_admin(
                    "ativou", "regra", f'ativou a regra “{dados["nome"]}”.'
                )
            else:
                registrar_atividade_admin(
                    "desativou", "regra", f'desativou a regra “{dados["nome"]}”.'
                )
        else:
            descricao_atividade = f'editou a regra “{atual["nome"]}”'
            if dados["nome"] != atual["nome"]:
                descricao_atividade += f' e renomeou para “{dados["nome"]}”'
            if mudou_ativo:
                descricao_atividade += " e " + (
                    "ativou" if dados["ativo"] else "desativou"
                )
            registrar_atividade_admin("editou", "regra", descricao_atividade + ".")
        return jsonify({"mensagem": "Regra atualizada."})
    finally:
        conexao_aberta.close()


@app.delete("/api/admin/regras/<int:regra_id>")
@exigir_sessao_api
def api_remover_regra(regra_id: int):
    conexao_aberta = conexao()
    try:
        atual = conexao_aberta.execute(
            "SELECT nome FROM regras WHERE id = ?",
            (regra_id,),
        ).fetchone()
        if not atual:
            return jsonify({"erro": "Regra não encontrada."}), 404
        cursor = conexao_aberta.execute("DELETE FROM regras WHERE id = ?", (regra_id,))
        conexao_aberta.commit()
        if cursor.rowcount == 0:
            return jsonify({"erro": "Regra não encontrada."}), 404
        invalidar_cache_config()
        registrar_atividade_admin("excluiu", "regra", f'excluiu a regra “{atual["nome"]}”.')
        return jsonify({"mensagem": "Regra excluída."})
    finally:
        conexao_aberta.close()


# ---------------------------------------------------------------------------
# API administrativa — mensagens e configurações
# ---------------------------------------------------------------------------

@app.get("/api/admin/mensagens")
@exigir_sessao_api
def api_listar_mensagens():
    conexao_aberta = conexao()
    try:
        salvas = {
            linha["nivel"]: linha["texto"]
            for linha in conexao_aberta.execute(
                "SELECT nivel, texto FROM mensagens"
            ).fetchall()
        }
    finally:
        conexao_aberta.close()
    return jsonify(
        [
            {"nivel": nivel, "texto": salvas.get(nivel, db.MENSAGENS_PADRAO[nivel])}
            for nivel in db.NIVEIS_MENSAGEM
        ]
    )


@app.put("/api/admin/mensagens/<nivel>")
@exigir_sessao_api
def api_atualizar_mensagem(nivel: str):
    validar_nivel_mensagem(nivel)
    corpo = ler_corpo()
    texto = texto_obrigatorio(corpo.get("texto"), "Mensagem", 600)
    conexao_aberta = conexao()
    try:
        conexao_aberta.execute(
            """
            INSERT INTO mensagens (nivel, texto) VALUES (?, ?)
            ON CONFLICT(nivel) DO UPDATE SET texto = excluded.texto
            """,
            (nivel, texto),
        )
        conexao_aberta.commit()
        invalidar_cache_config()
        rotulos = {
            "baixo": "baixo com detecções",
            "sem_deteccao": "sem detecções",
            "medio": "médio",
            "alto": "alto",
        }
        registrar_atividade_admin(
            "editou",
            "mensagem",
            f'editou a mensagem educativa de risco {rotulos.get(nivel, nivel)}.',
        )
        return jsonify({"mensagem": "Mensagem atualizada."})
    finally:
        conexao_aberta.close()


def obter_politica_monitoramento() -> dict:
    ativo = db.ler_configuracao("monitoramento_ativo", "1") != "0"
    sites = sites_ativos_do_banco(
        db.ler_configuracao("sites_ativos", json.dumps(db.SITES_PADRAO))
    )
    return {"monitoramento_ativo": ativo, "sites_ativos": sites}


@app.get("/api/admin/configuracoes")
@exigir_sessao_api
def api_obter_configuracoes():
    sites = db.listar_sites()
    return jsonify(
        {
            "limiar_gargalo": obter_limiar(),
            **obter_politica_monitoramento(),
            "sites_disponiveis": sites,
            "sites": sites,
        }
    )


@app.put("/api/admin/configuracoes")
@exigir_sessao_api
def api_salvar_configuracoes():
    corpo = ler_corpo()
    politica = obter_politica_monitoramento()
    catalogo = catalogo_de_sites()
    limiar = obter_limiar()

    if "limiar_gargalo" in corpo:
        try:
            limiar = int(corpo.get("limiar_gargalo"))
        except (TypeError, ValueError) as erro:
            raise ErroValidacao("Informe uma tolerância numérica.") from erro
        if limiar < 0 or limiar > 100:
            raise ErroValidacao("A tolerância deve ficar entre 0 e 100%.")

    if "monitoramento_ativo" in corpo:
        if not isinstance(corpo["monitoramento_ativo"], bool):
            raise ErroValidacao("O estado do monitoramento deve ser verdadeiro ou falso.")
        politica["monitoramento_ativo"] = corpo["monitoramento_ativo"]

    if "sites_ativos" in corpo:
        politica["sites_ativos"] = validar_sites_ativos(corpo["sites_ativos"], catalogo)

    if politica["monitoramento_ativo"] and not politica["sites_ativos"]:
        raise ErroValidacao("Selecione ao menos um site para ativar o monitoramento.")

    conexao_aberta = conexao()
    try:
        valores = {
            "limiar_gargalo": str(limiar),
            "monitoramento_ativo": "1" if politica["monitoramento_ativo"] else "0",
            "sites_ativos": json.dumps(politica["sites_ativos"]),
        }
        for chave, valor in valores.items():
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

    invalidar_cache_config()
    if "limiar_gargalo" in corpo:
        registrar_atividade_admin(
            "alterou",
            "configuracao",
            f"alterou a tolerância para {limiar}%.",
        )
    if "monitoramento_ativo" in corpo or "sites_ativos" in corpo:
        if politica["monitoramento_ativo"]:
            descricao_atividade = (
                "ativou o monitoramento com "
                + quantidade(
                    len(politica["sites_ativos"]),
                    "IA monitorada ativa",
                    "IAs monitoradas ativas",
                )
                + "."
            )
        else:
            descricao_atividade = "desativou o monitoramento."
        registrar_atividade_admin("atualizou", "monitoramento", descricao_atividade)
    sites = db.listar_sites()
    return jsonify(
        {
            "limiar_gargalo": limiar,
            **politica,
            "sites_disponiveis": sites,
            "sites": sites,
            "mensagem": "Configurações atualizadas.",
        }
    )


CAMPOS_GENERICOS = [
    "textarea",
    "div[contenteditable=\"true\"]",
    "[role=\"textbox\"]",
]
ENVIAR_GENERICOS = [
    "button[type=\"submit\"]",
    "button[data-testid*=\"send\"]",
    "button[data-test-id*=\"send\"]",
    "button[aria-label*=\"Send\"]",
    "button[aria-label*=\"Enviar\"]",
]


def salvar_sites_ativos(site_ids: list) -> None:
    db.gravar_configuracao("sites_ativos", json.dumps(site_ids))
    if not site_ids:
        db.gravar_configuracao("monitoramento_ativo", "0")


@app.post("/api/admin/sites")
@exigir_sessao_api
def api_criar_site():
    corpo = ler_corpo()
    nome = texto_obrigatorio(corpo.get("nome"), "Nome da IA", 60)
    if len(nome) < 2:
        raise ErroValidacao("O nome da IA deve ter pelo menos 2 caracteres.")
    hosts, urls = normalizar_urls_do_site(corpo.get("urls", corpo.get("url")))
    catalogo = catalogo_de_sites()
    for site in catalogo.values():
        if any(host in (site.get("hosts") or []) for host in hosts):
            raise ErroValidacao("Este endereço já está vinculado a outra IA monitorada.")

    site_id = gerar_id_site(nome, catalogo)
    db.criar_site(site_id, nome, hosts, CAMPOS_GENERICOS, ENVIAR_GENERICOS)

    politica = obter_politica_monitoramento()
    ativos = politica["sites_ativos"][:]
    if site_id not in ativos:
        ativos.append(site_id)
    salvar_sites_ativos(ativos)
    invalidar_cache_config()
    registrar_atividade_admin("criou", "ia", f'criou a IA monitorada “{nome}”.')

    return (
        jsonify(
            {
                "site": {
                    "id": site_id,
                    "nome": nome,
                    "hosts": hosts,
                    "url": urls[0],
                    "urls": urls,
                    "padrao": False,
                },
                "sites_ativos": ativos,
                "mensagem": "IA adicionada. A extensão sincronizará o novo domínio automaticamente.",
            }
        ),
        201,
    )


@app.put("/api/admin/sites/<site_id>")
@exigir_sessao_api
def api_atualizar_site(site_id: str):
    site = db.obter_site(site_id)
    if not site:
        return jsonify({"erro": "IA não encontrada."}), 404

    corpo = ler_corpo()
    nome = texto_obrigatorio(corpo.get("nome"), "Nome da IA", 60)
    if len(nome) < 2:
        raise ErroValidacao("O nome da IA deve ter pelo menos 2 caracteres.")
    hosts, urls = normalizar_urls_do_site(corpo.get("urls", corpo.get("url")))

    for outro in db.listar_sites():
        if outro["id"] != site_id and any(
            host in (outro.get("hosts") or []) for host in hosts
        ):
            raise ErroValidacao("Este endereço já está vinculado a outra IA monitorada.")

    if db.atualizar_site(site_id, nome, hosts) == 0:
        return jsonify({"erro": "IA não encontrada."}), 404
    invalidar_cache_config()
    registrar_atividade_admin("editou", "ia", f'editou a IA monitorada “{site["nome"]}”.')
    return jsonify(
        {
            "site": {
                **site,
                "nome": nome,
                "hosts": hosts,
                "url": urls[0],
                "urls": urls,
            },
            "mensagem": "IA atualizada. A extensão sincronizará os domínios automaticamente.",
        }
    )


@app.delete("/api/admin/sites/<site_id>")
@exigir_sessao_api
def api_remover_site(site_id: str):
    site = db.obter_site(site_id)
    if not site:
        return jsonify({"erro": "IA não encontrada."}), 404
    if db.remover_site(site_id) == 0:
        return jsonify({"erro": "IA não encontrada."}), 404

    politica = obter_politica_monitoramento()
    ativos = [item for item in politica["sites_ativos"] if item != site_id]
    salvar_sites_ativos(ativos)
    invalidar_cache_config()
    registrar_atividade_admin("excluiu", "ia", f'excluiu a IA monitorada “{site["nome"]}”.')
    return jsonify(
        {
            "sites_ativos": ativos,
            "mensagem": "IA excluída. A política das extensões foi atualizada."
            if ativos
            else "IA excluída. Nenhuma IA ativa restou, então o monitoramento foi pausado.",
        }
    )


@app.post("/api/admin/configuracoes/sincronizar")
@exigir_sessao_api
def api_sincronizar_dispositivos():
    """Marca a configuração como nova para todos os dispositivos.

    Não há conexão aberta com cada navegador. A extensão consulta a versão a
    cada 5 segundos nas abas visíveis e baixa a matriz quando percebe a mudança,
    sem botão manual.
    """
    invalidar_cache_config()
    registrar_atividade_admin(
        "sincronizou", "dispositivo", "solicitou a sincronização das extensões."
    )
    return jsonify(
        {
            "versao_config": db.versao_config(),
            "dispositivos": db.contar_dispositivos(),
            "mensagem": "Sincronização solicitada. As extensões aplicam em poucos segundos.",
        }
    )


# ---------------------------------------------------------------------------
# Modo demonstração (isolado: estado fictício em memória, sem banco)
# ---------------------------------------------------------------------------
app.register_blueprint(DEMO_BP)

# ---------------------------------------------------------------------------
# Inicialização
# ---------------------------------------------------------------------------

def avisar_configuracao() -> None:
    """Deixa no log da hospedagem o que ainda está com valor de exemplo."""
    if ADMIN_SENHA == "admin123":
        print("[AVISO] Senha inicial do painel é 'admin123'. Defina SENTINELA_ADMIN_SENHA.")
    if SECRET_KEY == "dev-secret-mude-isto":
        print("[AVISO] SECRET_KEY de desenvolvimento. Defina SENTINELA_SECRET_KEY.")
    print("[Sentinela] Banco: Postgres externo (SENTINELA_DB_URL)")
    print(f"[Sentinela] Usuário admin: {ADMIN_USUARIO}")
    print("[Sentinela] Código de conexão: painel → Monitoramento.")


avisar_configuracao()
