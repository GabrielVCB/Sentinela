"""API do modo demonstração.

Mesmos caminhos e mesmas respostas que o painel real usa, mas servidos por um
estado fictício em memória. Nenhuma função daqui chama o banco de produção,
o motor de detecção ou o sistema de credenciais.
"""
import re
from datetime import datetime, timedelta, timezone

from flask import Blueprint, Response, jsonify, request

from regras import CATEGORIAS, CATEGORIAS_POR_SLUG

from . import (
    FUSO,
    estado_atual,
    hora_local,
    montar_resumo,
    proximo_id,
    registrar,
    restaurar_estado,
    serializar_alerta,
    serializar_dispositivo,
)

DEMO_BP = Blueprint("demo", __name__, url_prefix="/demo")

NIVEIS = ("baixo", "medio", "alto")
NIVEIS_MENSAGEM = ("baixo", "sem_deteccao", "medio", "alto")
TIPOS_REGRA = ("regex", "palavra-chave")
ROTULOS_NIVEL = {"baixo": "Baixo", "medio": "Médio", "alto": "Alto"}
ROTULOS_ORIGEM = {
    "texto": "Texto digitado",
    "colagem": "Colagem de texto longo",
    "imagem": "Print ou imagem",
    "pdf": "Arquivo PDF",
    "anexo": "Imagem e PDF",
}
MENSAGEM_BLOQUEIO_CONTA = (
    "As contas administrativas da demonstração são fictícias: "
    "não é possível criar, excluir ou alterar credenciais."
)
MENSAGEM_BLOQUEIO_CODIGO = (
    "Código de conexão indisponível no modo demonstração."
)


# ---------------------------------------------------------------------------
# Validação
# ---------------------------------------------------------------------------

class ErroDemo(Exception):
    """Entrada inválida na demonstração, devolvida como 400."""


def texto_obrigatorio(valor, campo: str, maximo: int = 120) -> str:
    if not isinstance(valor, str) or not valor.strip():
        raise ErroDemo(f"Informe o campo {campo}.")
    if len(valor.strip()) > maximo:
        raise ErroDemo(f"O campo {campo} deve ter no máximo {maximo} caracteres.")
    return valor.strip()


def texto_opcional(valor, campo: str, maximo: int = 240) -> str:
    if valor is None:
        return ""
    if not isinstance(valor, str):
        raise ErroDemo(f"O campo {campo} deve ser um texto.")
    if len(valor.strip()) > maximo:
        raise ErroDemo(f"O campo {campo} deve ter no máximo {maximo} caracteres.")
    return valor.strip()


def validar_nivel(valor, campo: str = "Nível") -> str:
    if valor not in NIVEIS:
        raise ErroDemo(f"{campo} inválido.")
    return valor


def validar_tipo_regra(valor) -> str:
    if valor not in TIPOS_REGRA:
        raise ErroDemo("Tipo de regra inválido.")
    return valor


def validar_regex(padrao: str) -> None:
    try:
        re.compile(padrao)
    except re.error as erro:
        raise ErroDemo(f"Expressão regular inválida: {erro.msg}.") from erro


def corpo_json() -> dict:
    dados = request.get_json(silent=True)
    if not isinstance(dados, dict):
        return {}
    return dados


def limite_utc(data_texto: str, fim: bool = False) -> str:
    dia = datetime.strptime(data_texto, "%Y-%m-%d").replace(tzinfo=FUSO)
    if fim:
        dia = dia + timedelta(days=1)
    return dia.astimezone(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds") + "Z"


def filtrar_alertas(estado: dict, args) -> list:
    """Aplica os mesmos filtros da listagem real, sobre a base fictícia."""
    alertas = estado["alertas"]

    de = (args.get("de") or "").strip()
    ate = (args.get("ate") or "").strip()
    if de:
        try:
            inicio = limite_utc(de)
        except ValueError as erro:
            raise ErroDemo("Data inicial inválida. Use AAAA-MM-DD.") from erro
        alertas = [alerta for alerta in alertas if alerta["data_hora"] >= inicio]
    if ate:
        try:
            fim = limite_utc(ate, fim=True)
        except ValueError as erro:
            raise ErroDemo("Data final inválida. Use AAAA-MM-DD.") from erro
        alertas = [alerta for alerta in alertas if alerta["data_hora"] < fim]

    departamento = (args.get("departamento") or "").strip()
    if departamento and departamento != "todos":
        alertas = [alerta for alerta in alertas if alerta["departamento"] == departamento]

    nivel = (args.get("nivel") or "").strip()
    if nivel and nivel != "todos":
        nivel = validar_nivel(nivel)
        alertas = [alerta for alerta in alertas if alerta["nivel_risco"] == nivel]

    return alertas


# ---------------------------------------------------------------------------
# Página
# ---------------------------------------------------------------------------

@DEMO_BP.errorhandler(ErroDemo)
def tratar_erro(erro):
    return jsonify({"erro": str(erro)}), 400


@DEMO_BP.after_request
def sem_cache(resposta):
    """A demonstração nunca vem de cache.

    Sem isso, uma página ou resposta antiga guardada pelo navegador poderia ser
    exibida no lugar do ambiente fictício. O conteúdo também varia por visita.
    """
    resposta.headers["Cache-Control"] = "no-store, max-age=0"
    resposta.headers["Vary"] = "X-Demo-Sessao, Cookie"
    return resposta


@DEMO_BP.before_request
def preparar_estado():
    try:
        from flask import g

        g.demo_estado = estado_atual()
    except Exception:  # pragma: no cover - falha inesperada de estado
        g.demo_estado = None


def estado() -> dict:
    from flask import g

    return g.demo_estado or estado_atual()


@DEMO_BP.get("/")
@DEMO_BP.get("")
def pagina():
    from flask import render_template

    base = estado()
    return render_template(
        "painel.html",
        demo=True,
        usuario="admin.demo",
        superadmin=True,
        limiar_padrao=base["limiar_gargalo"],
        categorias=CATEGORIAS,
    )


@DEMO_BP.post("/api/restaurar")
def restaurar():
    restaurar_estado()
    return jsonify(
        {
            "mensagem": "Demonstração restaurada: regras, mensagens, departamentos, "
            "alertas e filtros voltaram ao estado inicial.",
        }
    )


# ---------------------------------------------------------------------------
# Visão geral
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/resumo")
def resumo():
    base = estado()
    limiar = request.args.get("limiar", type=int)
    if limiar is None:
        limiar = base["limiar_gargalo"]
    limiar = max(0, min(100, limiar))
    periodo = request.args.get("dias", default=14, type=int) or 14
    if periodo not in (7, 14, 30, 90):
        periodo = 14
    return jsonify(montar_resumo(base, limiar, periodo))


# ---------------------------------------------------------------------------
# Alertas
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/alertas")
def listar_alertas():
    base = estado()
    encontrados = filtrar_alertas(base, request.args)
    pagina = max(1, request.args.get("pagina", default=1, type=int) or 1)
    por_pagina = request.args.get("por_pagina", default=12, type=int) or 12
    por_pagina = max(5, min(50, por_pagina))
    total = len(encontrados)
    total_paginas = max(1, -(-total // por_pagina))
    pagina = min(pagina, total_paginas)
    inicio = (pagina - 1) * por_pagina
    return jsonify(
        {
            "registros": [
                serializar_alerta(alerta)
                for alerta in encontrados[inicio : inicio + por_pagina]
            ],
            "total": total,
            "pagina": pagina,
            "total_paginas": total_paginas,
            "por_pagina": por_pagina,
        }
    )


@DEMO_BP.get("/api/admin/alertas/contagem")
def contar_alertas():
    """Mesma contagem prévia da exclusão por período, sobre a base fictícia."""
    encontrados = filtrar_alertas(estado(), request.args)
    return jsonify({"total": len(encontrados)})


@DEMO_BP.get("/api/admin/alertas/<int:alerta_id>")
def detalhar_alerta(alerta_id: int):
    for alerta in estado()["alertas"]:
        if alerta["id"] == alerta_id:
            return jsonify(serializar_alerta(alerta))
    return jsonify({"erro": "Alerta não encontrado."}), 404


@DEMO_BP.delete("/api/admin/alertas/<int:alerta_id>")
def remover_alerta(alerta_id: int):
    base = estado()
    antes = len(base["alertas"])
    base["alertas"] = [alerta for alerta in base["alertas"] if alerta["id"] != alerta_id]
    if len(base["alertas"]) == antes:
        return jsonify({"erro": "Alerta não encontrado."}), 404
    registrar(base, "excluiu", "alerta", "excluiu um alerta fictício.")
    return jsonify({"mensagem": "Alerta excluído.", "removidos": 1})


@DEMO_BP.post("/api/admin/alertas/limpar-periodo")
def limpar_periodo():
    base = estado()
    dados = corpo_json()
    de = str(dados.get("de") or "").strip()
    ate = str(dados.get("ate") or "").strip()
    try:
        data_de = datetime.strptime(de, "%Y-%m-%d").date()
        data_ate = datetime.strptime(ate, "%Y-%m-%d").date()
    except ValueError as erro:
        raise ErroDemo("Informe as duas datas no formato AAAA-MM-DD.") from erro
    if data_de > data_ate:
        raise ErroDemo("A data inicial não pode ser posterior à data final.")

    inicio = limite_utc(de)
    fim = limite_utc(ate, fim=True)
    restantes = [
        alerta for alerta in base["alertas"] if not (inicio <= alerta["data_hora"] < fim)
    ]
    removidos = len(base["alertas"]) - len(restantes)
    base["alertas"] = restantes
    if removidos:
        registrar(base, "excluiu", "alerta", f"excluiu {removidos} alertas fictícios.")
    return jsonify({"removidos": removidos, "de": de, "ate": ate})


@DEMO_BP.delete("/api/admin/alertas")
def limpar_tudo():
    base = estado()
    removidos = len(base["alertas"])
    base["alertas"] = []
    if removidos:
        registrar(base, "excluiu", "alerta", f"excluiu todos os {removidos} alertas fictícios.")
    return jsonify({"removidos": removidos})


@DEMO_BP.get("/api/admin/exportar.csv")
def exportar_csv():
    base = estado()
    encontrados = filtrar_alertas(base, request.args)
    linhas = ["Data/hora;Site;Origem;Departamento;Colaborador;Nível;Decisão;Categorias"]
    for alerta in encontrados[:5000]:
        categorias = " | ".join(item["tipo_detectado"] for item in alerta.get("itens", []))
        linhas.append(
            ";".join(
                [
                    hora_local(alerta["data_hora"]),
                    alerta["site"],
                    ROTULOS_ORIGEM.get(alerta["origem"], "Texto digitado"),
                    alerta["departamento"],
                    alerta.get("colaborador") or "Não informado",
                    ROTULOS_NIVEL.get(alerta["nivel_risco"], alerta["nivel_risco"]),
                    "Enviou" if alerta["acao"] == "enviou" else "Cancelou",
                    categorias,
                ]
            )
        )
    conteudo = "\ufeff" + "\r\n".join(linhas) + "\r\n"
    return Response(
        conteudo,
        content_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": 'attachment; filename="alertas-demonstracao.csv"'},
    )


@DEMO_BP.get("/api/admin/exportar.pdf")
def exportar_pdf():
    import pdf as gerador_pdf

    base = estado()
    encontrados = filtrar_alertas(base, request.args)
    registros = [
        [
            hora_local(alerta["data_hora"]),
            alerta["departamento"],
            alerta.get("colaborador") or "Não informado",
            alerta["site"],
            ROTULOS_ORIGEM.get(alerta["origem"], "Texto"),
            ROTULOS_NIVEL.get(alerta["nivel_risco"], alerta["nivel_risco"]),
            "Enviou" if alerta["acao"] == "enviou" else "Cancelou",
            " · ".join(item["tipo_detectado"] for item in alerta.get("itens", [])),
        ]
        for alerta in encontrados
    ]
    conteudo = gerador_pdf.gerar_pdf(
        "Sentinela · demonstração de alertas",
        f"Modo demonstração · dados fictícios · {len(registros)} registros",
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
        "Dados fictícios gerados para demonstração. Nenhum dado real de organização.",
        gerado_em=datetime.now(FUSO).strftime("%d/%m/%Y %H:%M"),
    )
    return Response(
        conteudo,
        mimetype="application/pdf",
        headers={"Content-Disposition": 'attachment; filename="alertas-demonstracao.pdf"'},
    )


@DEMO_BP.get("/api/admin/departamentos")
def listar_departamentos():
    contagem = {}
    for alerta in estado()["alertas"]:
        contagem[alerta["departamento"]] = contagem.get(alerta["departamento"], 0) + 1
    return jsonify(
        [
            {"departamento": nome, "total": total}
            for nome, total in sorted(contagem.items(), key=lambda item: item[0].lower())
        ]
    )


# ---------------------------------------------------------------------------
# Instalação e dispositivos
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/instalacao")
def instalacao():
    base = estado()
    vinculados = sum(
        1
        for dispositivo in base["dispositivos"]
        if dispositivo.get("ativo") and dispositivo.get("codigo_versao") == 4
    )
    return jsonify(
        {
            "url_base": "Ambiente demonstrativo · sem servidor vinculado",
            "download_url": "",
            "codigo": "indisponível",
            "token": "indisponível",
            "codigo_versao": 4,
            "dispositivos_vinculados": vinculados,
            "dispositivos_total": sum(
                1 for dispositivo in base["dispositivos"] if dispositivo.get("ativo")
            ),
            # Quem inicia a demonstração é o superadmin (admin.demo).
            "superadmin": True,
        }
    )


@DEMO_BP.post("/api/admin/instalacao/renovar-token")
def renovar_token():
    return jsonify({"erro": MENSAGEM_BLOQUEIO_CODIGO}), 403


@DEMO_BP.get("/api/admin/dispositivos")
def listar_dispositivos():
    base = estado()
    dispositivos = [serializar_dispositivo(item) for item in base["dispositivos"]]
    total = sum(1 for item in dispositivos if item["ativo"])
    return jsonify(
        {
            "dispositivos": dispositivos,
            "codigo_versao": 4,
            "total": total,
            "removidos": len(dispositivos) - total,
        }
    )


@DEMO_BP.delete("/api/admin/dispositivos/<dispositivo_id>")
def desconectar_dispositivo(dispositivo_id: str):
    base = estado()
    for dispositivo in base["dispositivos"]:
        if dispositivo["id"] == dispositivo_id and dispositivo.get("ativo"):
            dispositivo["ativo"] = False
            dispositivo["_status"] = "removida"
            registrar(
                base,
                "desconectou",
                "dispositivo",
                f'desconectou o dispositivo de “{dispositivo.get("colaborador") or "não identificado"}”.',
            )
            return jsonify(
                {
                    "mensagem": "Dispositivo desconectado nesta demonstração. "
                    "Nenhum dispositivo real é afetado."
                }
            )
    return jsonify({"erro": "Dispositivo não encontrado ou já desconectado."}), 404


# ---------------------------------------------------------------------------
# Administradores e histórico
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/usuarios")
def listar_usuarios():
    # O usuário que inicia a demonstração é o admin.demo, superadmin.
    atual = "admin.demo"
    usuarios = [
        {
            "id": admin["id"],
            "usuario": admin["usuario"],
            "criado_em": admin.get("criado_em"),
            "atual": admin["usuario"] == atual,
            "superadmin": bool(admin.get("superadmin")),
        }
        for admin in estado()["admins"]
    ]
    return jsonify({"superadmin": True, "usuarios": usuarios})


@DEMO_BP.post("/api/admin/usuarios")
def criar_usuario():
    return jsonify({"erro": MENSAGEM_BLOQUEIO_CONTA}), 403


@DEMO_BP.delete("/api/admin/usuarios/<int:admin_id>")
def remover_usuario(admin_id: int):
    return jsonify({"erro": MENSAGEM_BLOQUEIO_CONTA}), 403


@DEMO_BP.put("/api/admin/usuarios/<int:admin_id>/senha")
def trocar_senha(admin_id: int):
    return jsonify({"erro": MENSAGEM_BLOQUEIO_CONTA}), 403


@DEMO_BP.get("/api/admin/atividades")
def listar_atividades():
    base = estado()
    pagina = max(1, request.args.get("pagina", default=1, type=int) or 1)
    por_pagina = request.args.get("por_pagina", default=8, type=int) or 8
    por_pagina = max(5, min(50, por_pagina))
    total = len(base["atividades"])
    total_paginas = max(1, -(-total // por_pagina))
    pagina = min(pagina, total_paginas)
    inicio = (pagina - 1) * por_pagina
    return jsonify(
        {
            "atividades": base["atividades"][inicio : inicio + por_pagina],
            "total": total,
            "pagina": pagina,
            "total_paginas": total_paginas,
            "por_pagina": por_pagina,
        }
    )


@DEMO_BP.delete("/api/admin/atividades")
def limpar_atividades():
    base = estado()
    removidos = len(base["atividades"])
    base["atividades"] = []
    return jsonify(
        {"removidos": removidos, "mensagem": "Histórico da demonstração excluído."}
    )


# ---------------------------------------------------------------------------
# Departamentos
# ---------------------------------------------------------------------------

def _dados_area(base: dict, area: dict) -> dict:
    # Regras são globais: não pertencem ao departamento. O que é do
    # departamento são os alertas registrados com esse nome.
    alertas = [
        alerta for alerta in base["alertas"] if alerta["departamento"] == area["nome"]
    ]
    return {
        "id": area["id"],
        "nome": area["nome"],
        "descricao": area.get("descricao") or "",
        "total_alertas": len(alertas),
    }


@DEMO_BP.get("/api/admin/areas")
def listar_areas():
    base = estado()
    return jsonify([_dados_area(base, area) for area in base["areas"]])


def _validar_area(dados: dict) -> tuple:
    nome = texto_obrigatorio(dados.get("nome"), "Nome da área", 60)
    descricao = texto_opcional(dados.get("descricao"), "Descrição", 240)
    return nome, descricao


@DEMO_BP.post("/api/admin/areas")
def criar_area():
    base = estado()
    nome, descricao = _validar_area(corpo_json())
    if any(area["nome"].lower() == nome.lower() for area in base["areas"]):
        return jsonify({"erro": "Já existe uma área com esse nome."}), 409
    base["areas"].append({"id": proximo_id(base["areas"]), "nome": nome, "descricao": descricao})
    registrar(base, "criou", "departamento", f'criou o departamento “{nome}”.')
    return jsonify({"id": base["areas"][-1]["id"], "mensagem": "Área criada."}), 201


@DEMO_BP.put("/api/admin/areas/<int:area_id>")
def atualizar_area(area_id: int):
    base = estado()
    nome, descricao = _validar_area(corpo_json())
    atual = next((area for area in base["areas"] if area["id"] == area_id), None)
    if atual is None:
        return jsonify({"erro": "Área não encontrada."}), 404
    if any(
        area["id"] != area_id and area["nome"].lower() == nome.lower()
        for area in base["areas"]
    ):
        return jsonify({"erro": "Já existe uma área com esse nome."}), 409
    antes = atual["nome"]
    atual["nome"] = nome
    atual["descricao"] = descricao
    descricao_atividade = f'editou o departamento “{antes}”'
    if nome != antes:
        descricao_atividade += f' e renomeou para “{nome}”'
    registrar(base, "editou", "departamento", descricao_atividade + ".")
    return jsonify({"mensagem": "Área atualizada."})


@DEMO_BP.delete("/api/admin/areas/<int:area_id>")
def remover_area(area_id: int):
    base = estado()
    atual = next((area for area in base["areas"] if area["id"] == area_id), None)
    if atual is None:
        return jsonify({"erro": "Área não encontrada."}), 404
    base["areas"] = [area for area in base["areas"] if area["id"] != area_id]
    # As regras são globais e continuam valendo; os alertas já registrados
    # mantêm o nome do departamento como registro histórico.
    registrar(
        base,
        "excluiu",
        "departamento",
        f'excluiu o departamento “{atual["nome"]}”. Os alertas anteriores foram '
        "mantidos e as regras continuam ativas.",
    )
    return jsonify({"mensagem": "Área excluída.", "regras_removidas": 0})


# ---------------------------------------------------------------------------
# Regras
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/regras")
def listar_regras():
    base = estado()
    return jsonify(
        [
            {
                "id": regra["id"],
                "area_id": regra.get("area_id"),
                "area": "",
                "categoria": regra.get("categoria"),
                "categoria_nome": CATEGORIAS_POR_SLUG.get(regra.get("categoria"), ""),
                "nome": regra["nome"],
                "tipo": regra["tipo"],
                "padrao": regra["padrao"],
                "risco": regra["risco"],
                "ativo": bool(regra["ativo"]),
            }
            for regra in sorted(
                base["regras"],
                key=lambda item: (
                    (item.get("categoria") or "").lower(),
                    item["nome"].lower(),
                ),
            )
        ]
    )


def _validar_regra(base: dict, dados: dict) -> dict:
    # Na demonstração as regras também são globais, sem vínculo obrigatório com
    # departamento — igual ao painel real.
    categoria = str(dados.get("categoria") or "").strip()
    if categoria not in CATEGORIAS_POR_SLUG:
        raise ErroDemo("Selecione uma categoria de informação válida.")
    nome = texto_obrigatorio(dados.get("nome"), "Nome da regra", 80)
    tipo = validar_tipo_regra(dados.get("tipo"))
    padrao = texto_obrigatorio(dados.get("padrao"), "Padrão", 500)
    risco = validar_nivel(dados.get("risco"))
    ativo = bool(dados.get("ativo", True))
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


@DEMO_BP.post("/api/admin/regras")
def criar_regra():
    base = estado()
    dados = _validar_regra(base, corpo_json())
    identificador = proximo_id(base["regras"])
    base["regras"].append({"id": identificador, **dados})
    registrar(base, "criou", "regra", f'criou a regra “{dados["nome"]}”.')
    return jsonify({"id": identificador, "mensagem": "Regra criada."}), 201


@DEMO_BP.put("/api/admin/regras/<int:regra_id>")
def atualizar_regra(regra_id: int):
    base = estado()
    dados = _validar_regra(base, corpo_json())
    atual = next((regra for regra in base["regras"] if regra["id"] == regra_id), None)
    if atual is None:
        return jsonify({"erro": "Regra não encontrada."}), 404

    campos_alterados = any(
        dados[campo] != atual.get(campo)
        for campo in ("categoria", "nome", "tipo", "padrao", "risco")
    )
    mudou_ativo = dados["ativo"] != atual["ativo"]
    if not campos_alterados and not mudou_ativo:
        return jsonify({"mensagem": "Regra atualizada."})

    nome_anterior = atual["nome"]
    atual.update(dados)
    if mudou_ativo and not campos_alterados:
        registrar(
            base,
            "ativou" if dados["ativo"] else "desativou",
            "regra",
            f'{"ativou" if dados["ativo"] else "desativou"} a regra “{dados["nome"]}”.',
        )
    else:
        descricao = f'editou a regra “{nome_anterior}”'
        if dados["nome"] != nome_anterior:
            descricao += f' e renomeou para “{dados["nome"]}”'
        if mudou_ativo:
            descricao += " e " + ("ativou" if dados["ativo"] else "desativou")
        registrar(base, "editou", "regra", descricao + ".")
    return jsonify({"mensagem": "Regra atualizada."})


@DEMO_BP.delete("/api/admin/regras/<int:regra_id>")
def remover_regra(regra_id: int):
    base = estado()
    atual = next((regra for regra in base["regras"] if regra["id"] == regra_id), None)
    if atual is None:
        return jsonify({"erro": "Regra não encontrada."}), 404
    base["regras"] = [regra for regra in base["regras"] if regra["id"] != regra_id]
    registrar(base, "excluiu", "regra", f'excluiu a regra “{atual["nome"]}”.')
    return jsonify({"mensagem": "Regra excluída."})


# ---------------------------------------------------------------------------
# Mensagens educativas
# ---------------------------------------------------------------------------

@DEMO_BP.get("/api/admin/mensagens")
def listar_mensagens():
    base = estado()
    return jsonify(
        [{"nivel": nivel, "texto": base["mensagens"].get(nivel, "")} for nivel in NIVEIS_MENSAGEM]
    )


@DEMO_BP.put("/api/admin/mensagens/<nivel>")
def atualizar_mensagem(nivel: str):
    if nivel not in NIVEIS_MENSAGEM:
        raise ErroDemo("Nível de mensagem inválido.")
    base = estado()
    texto = texto_obrigatorio(corpo_json().get("texto"), "Mensagem", 600)
    base["mensagens"][nivel] = texto
    rotulos = {
        "baixo": "baixo com detecções",
        "sem_deteccao": "sem detecções",
        "medio": "médio",
        "alto": "alto",
    }
    registrar(
        base,
        "editou",
        "mensagem",
        f'editou a mensagem educativa de risco {rotulos[nivel]}.',
    )
    return jsonify({"mensagem": "Mensagem atualizada."})


# ---------------------------------------------------------------------------
# Monitoramento e configurações
# ---------------------------------------------------------------------------

def _configuracoes(base: dict) -> dict:
    return {
        "limiar_gargalo": base["limiar_gargalo"],
        "monitoramento_ativo": base["monitoramento_ativo"],
        "sites_ativos": list(base["sites_ativos"]),
        "sites_disponiveis": [dict(site) for site in base["sites"]],
        "sites": [dict(site) for site in base["sites"]],
    }


@DEMO_BP.get("/api/admin/configuracoes")
def obter_configuracoes():
    return jsonify(_configuracoes(estado()))


@DEMO_BP.put("/api/admin/configuracoes")
def salvar_configuracoes():
    base = estado()
    dados = corpo_json()
    limiar = base["limiar_gargalo"]
    if "limiar_gargalo" in dados:
        try:
            limiar = int(dados.get("limiar_gargalo"))
        except (TypeError, ValueError) as erro:
            raise ErroDemo("Informe uma tolerância numérica.") from erro
        if limiar < 0 or limiar > 100:
            raise ErroDemo("A tolerância deve ficar entre 0 e 100%.")

    ativo = base["monitoramento_ativo"]
    if "monitoramento_ativo" in dados:
        if not isinstance(dados["monitoramento_ativo"], bool):
            raise ErroDemo("O estado do monitoramento deve ser verdadeiro ou falso.")
        ativo = dados["monitoramento_ativo"]

    ativos = list(base["sites_ativos"])
    if "sites_ativos" in dados:
        escolhidos = dados["sites_ativos"]
        if not isinstance(escolhidos, list):
            raise ErroDemo("IAs monitoradas deve ser uma lista.")
        disponiveis = {site["id"] for site in base["sites"]}
        ativos = []
        for site_id in escolhidos:
            if site_id not in disponiveis:
                raise ErroDemo("Site monitorado desconhecido.")
            if site_id not in ativos:
                ativos.append(site_id)

    if ativo and not ativos:
        raise ErroDemo("Selecione ao menos um site para ativar o monitoramento.")

    base["limiar_gargalo"] = limiar
    base["monitoramento_ativo"] = ativo
    base["sites_ativos"] = ativos
    base["versao_config"] += 1

    if "limiar_gargalo" in dados:
        registrar(base, "alterou", "configuracao", f"alterou a tolerância para {limiar}%.")
    if "monitoramento_ativo" in dados or "sites_ativos" in dados:
        if ativo:
            registrar(
                base,
                "atualizou",
                "monitoramento",
                f"ativou o monitoramento com {len(ativos)} "
                + ("IA monitorada ativa" if len(ativos) == 1 else "IAs monitoradas ativas")
                + ".",
            )
        else:
            registrar(base, "atualizou", "monitoramento", "desativou o monitoramento.")

    return jsonify({**_configuracoes(base), "mensagem": "Configurações atualizadas."})


@DEMO_BP.post("/api/admin/configuracoes/sincronizar")
def sincronizar():
    base = estado()
    base["versao_config"] += 1
    registrar(base, "sincronizou", "dispositivo", "solicitou a sincronização das extensões.")
    return jsonify(
        {
            "versao_config": base["versao_config"],
            "dispositivos": sum(1 for item in base["dispositivos"] if item.get("ativo")),
            "mensagem": "Sincronização simulada: nenhuma extensão real é contatada.",
        }
    )


def _normalizar_urls(valor) -> tuple:
    if isinstance(valor, str):
        valores = [valor]
    elif isinstance(valor, list):
        valores = valor
    else:
        raise ErroDemo("Informe ao menos uma URL da IA.")
    hosts = []
    urls = []
    for item in valores:
        if not isinstance(item, str) or not item.strip():
            continue
        texto = item.strip()
        if "://" not in texto:
            texto = "https://" + texto
        host = re.sub(r"^https?://", "", texto).split("/")[0].lower().strip(".")
        if not host or not re.fullmatch(r"[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?", host):
            raise ErroDemo("Use uma URL https válida, como https://ia.exemplo.com.")
        if host not in hosts:
            hosts.append(host)
            urls.append(f"https://{host}")
    if not hosts:
        raise ErroDemo("Informe ao menos uma URL da IA.")
    if len(hosts) > 10:
        raise ErroDemo("Cadastre no máximo 10 URLs por IA.")
    return hosts, urls


@DEMO_BP.post("/api/admin/sites")
def criar_site():
    base = estado()
    dados = corpo_json()
    nome = texto_obrigatorio(dados.get("nome"), "Nome da IA", 60)
    if len(nome) < 2:
        raise ErroDemo("O nome da IA deve ter pelo menos 2 caracteres.")
    hosts, urls = _normalizar_urls(dados.get("urls", dados.get("url")))
    for site in base["sites"]:
        if any(host in (site.get("hosts") or []) for host in hosts):
            raise ErroDemo("Este endereço já está vinculado a outra IA monitorada.")

    base_id = re.sub(r"[^a-z0-9]+", "-", nome.lower()).strip("-")[:32] or "ia"
    identificador = base_id
    contador = 2
    existentes = {site["id"] for site in base["sites"]}
    while identificador in existentes:
        identificador = f"{base_id[:28]}-{contador}"
        contador += 1

    site = {
        "id": identificador,
        "nome": nome,
        "hosts": hosts,
        "url": urls[0],
        "urls": urls,
        "padrao": False,
    }
    base["sites"].append(site)
    if identificador not in base["sites_ativos"]:
        base["sites_ativos"].append(identificador)
    base["versao_config"] += 1
    registrar(base, "criou", "ia", f'criou a IA monitorada “{nome}”.')
    return (
        jsonify(
            {
                "site": site,
                "sites_ativos": list(base["sites_ativos"]),
                "mensagem": "IA adicionada à demonstração. Nenhum domínio real é monitorado.",
            }
        ),
        201,
    )


@DEMO_BP.put("/api/admin/sites/<site_id>")
def atualizar_site(site_id: str):
    base = estado()
    site = next((item for item in base["sites"] if item["id"] == site_id), None)
    if site is None:
        return jsonify({"erro": "IA não encontrada."}), 404
    dados = corpo_json()
    nome = texto_obrigatorio(dados.get("nome"), "Nome da IA", 60)
    hosts, urls = _normalizar_urls(dados.get("urls", dados.get("url")))
    for outro in base["sites"]:
        if outro["id"] != site_id and any(
            host in (outro.get("hosts") or []) for host in hosts
        ):
            raise ErroDemo("Este endereço já está vinculado a outra IA monitorada.")
    site.update({"nome": nome, "hosts": hosts, "url": urls[0], "urls": urls})
    base["versao_config"] += 1
    registrar(base, "editou", "ia", f'editou a IA monitorada “{nome}”.')
    return jsonify(
        {
            "site": dict(site),
            "mensagem": "IA atualizada na demonstração.",
        }
    )


@DEMO_BP.delete("/api/admin/sites/<site_id>")
def remover_site(site_id: str):
    base = estado()
    site = next((item for item in base["sites"] if item["id"] == site_id), None)
    if site is None:
        return jsonify({"erro": "IA não encontrada."}), 404
    base["sites"] = [item for item in base["sites"] if item["id"] != site_id]
    base["sites_ativos"] = [item for item in base["sites_ativos"] if item != site_id]
    if not base["sites_ativos"]:
        base["monitoramento_ativo"] = False
    base["versao_config"] += 1
    registrar(base, "excluiu", "ia", f'excluiu a IA monitorada “{site["nome"]}”.')
    return jsonify(
        {
            "sites_ativos": list(base["sites_ativos"]),
            "mensagem": "IA excluída da demonstração."
            if base["sites_ativos"]
            else "IA excluída. Sem IAs ativas, o monitoramento fictício foi pausado.",
        }
    )
