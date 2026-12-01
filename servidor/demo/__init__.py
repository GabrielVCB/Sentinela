"""Modo demonstração público do Sentinela.

O ambiente é isolado do painel real por construção: nenhum endpoint daqui abre
conexão com o banco de produção, emite código de conexão válido, altera contas
ou fala com a API administrativa real. Toda a base é fictícia e vive na
memória da aplicação.

Cada visita recebe um estado próprio. O identificador vem do cabeçalho
`X-Demo-Sessao`, guardado na `sessionStorage` do navegador: sobrevive a
recarregamentos e à navegação entre as abas do painel, mas uma nova visita
(nova aba, botão "Sair da demonstração" ou entrada pela landing) começa na
base inicial. Dois visitantes nunca compartilham registros.
"""
import re
import threading
import time
from collections import OrderedDict
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from flask import request, session

from . import semente

FUSO = semente.FUSO
MAXIMO_DE_VISITANTES = 200
# Visita abandonada (aba fechada sem passar pelo "Sair") deixa de ocupar
# memória depois deste intervalo. Não é política de retenção de dados reais:
# o estado é fictício e vive apenas neste processo.
VALIDADE_DA_VISITA = 60 * 60

_ESTADOS = OrderedDict()
_TRAVA = threading.Lock()


# ---------------------------------------------------------------------------
# Estado por visitante
# ---------------------------------------------------------------------------

def _chave_do_visitante() -> str:
    identificador = (request.headers.get("X-Demo-Sessao") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9-]{8,64}", identificador or ""):
        identificador = ""
    if not identificador:
        identificador = session.get("demo_visitante") or ""
        if not identificador:
            identificador = uuid4().hex
            session["demo_visitante"] = identificador
    return identificador


def _expirar_visitas() -> None:
    """Descarta visitas inativas há mais de VALIDADE_DA_VISITA (chamado com a trava)."""
    agora = time.monotonic()
    expiradas = [
        chave
        for chave, estado in _ESTADOS.items()
        if agora - estado.get("_visto_em", agora) > VALIDADE_DA_VISITA
    ]
    for chave in expiradas:
        _ESTADOS.pop(chave, None)


def estado_atual() -> dict:
    chave = _chave_do_visitante()
    with _TRAVA:
        _expirar_visitas()
        estado = _ESTADOS.get(chave)
        if estado is None:
            estado = semente.criar()
            _ESTADOS[chave] = estado
            while len(_ESTADOS) > MAXIMO_DE_VISITANTES:
                _ESTADOS.popitem(last=False)
        else:
            _ESTADOS.move_to_end(chave)
        estado["_visto_em"] = time.monotonic()
    return estado


def restaurar_estado() -> dict:
    chave = _chave_do_visitante()
    estado = semente.criar()
    with _TRAVA:
        estado["_visto_em"] = time.monotonic()
        _ESTADOS[chave] = estado
        _ESTADOS.move_to_end(chave)
        _expirar_visitas()
    return estado


# ---------------------------------------------------------------------------
# Utilidades de apresentação — mesmas regras do painel real
# ---------------------------------------------------------------------------

def percentual(parte: int, total: int) -> float:
    if total <= 0:
        return 0.0
    return round(parte * 100 / total, 1)


def como_data(valor) -> datetime:
    texto = str(valor or "").strip()
    if texto.endswith("Z"):
        texto = texto[:-1] + "+00:00"
    data = datetime.fromisoformat(texto)
    if data.tzinfo is None:
        data = data.replace(tzinfo=timezone.utc)
    return data


def dia_local(valor) -> str:
    return como_data(valor).astimezone(FUSO).date().isoformat()


def hora_local(valor) -> str:
    return como_data(valor).astimezone(FUSO).strftime("%d/%m/%Y %H:%M")


def agora_iso() -> str:
    return datetime.now(timezone.utc).replace(tzinfo=None).isoformat(timespec="seconds") + "Z"


def proximo_id(itens: list) -> int:
    return max((item["id"] for item in itens), default=0) + 1


def registrar(estado: dict, acao: str, entidade: str, descricao: str) -> None:
    estado["atividades"].insert(
        0,
        {
            "id": proximo_id(estado["atividades"]),
            "acao": acao,
            "entidade": entidade,
            "descricao": descricao,
            "usuario": "admin.demo",
            "criado_em": agora_iso(),
        },
    )


def serializar_alerta(alerta: dict) -> dict:
    return {
        "id": alerta["id"],
        "origem": alerta.get("origem") or "texto",
        "data_hora": alerta["data_hora"],
        "site": alerta["site"],
        "departamento": alerta["departamento"],
        "colaborador": alerta.get("colaborador"),
        "nivel_risco": alerta["nivel_risco"],
        "acao": alerta["acao"],
        "itens": [dict(item) for item in alerta.get("itens", [])],
    }


def url_do_site(site: dict) -> str:
    urls = site.get("urls") or []
    if urls:
        return urls[0]
    return site.get("url") or ""


def montar_resumo(estado: dict, limiar: int, periodo: int) -> dict:
    """Reproduz os indicadores do painel a partir da única base fictícia."""
    alertas = estado["alertas"]
    total = len(alertas)
    total_alto = sum(1 for alerta in alertas if alerta["nivel_risco"] == "alto")
    total_enviou = sum(1 for alerta in alertas if alerta["acao"] == "enviou")
    total_cancelou = total - total_enviou

    por_nivel = {nivel: 0 for nivel in ("baixo", "medio", "alto")}
    por_origem = {origem: 0 for origem in semente.ORIGENS}
    por_site = {}
    for alerta in alertas:
        if alerta["nivel_risco"] in por_nivel:
            por_nivel[alerta["nivel_risco"]] += 1
        if alerta["origem"] in por_origem:
            por_origem[alerta["origem"]] += 1
        por_site[alerta["site"]] = por_site.get(alerta["site"], 0) + 1

    sites = [
        {"site": nome, "total": quantidade}
        for nome, quantidade in sorted(por_site.items(), key=lambda item: item[1], reverse=True)
    ][:8]

    acao_por_nivel = {
        "alto": {"total": 0, "cancelou": 0, "enviou": 0},
        "medio": {"total": 0, "cancelou": 0, "enviou": 0},
    }
    ids_alto = {alerta["id"] for alerta in alertas if alerta["nivel_risco"] == "alto"}

    departamentos = {}
    for alerta in alertas:
        dados = departamentos.setdefault(
            alerta["departamento"],
            {"total": 0, "alto": 0, "medio": 0, "baixo": 0, "enviou": 0, "cancelou": 0},
        )
        dados["total"] += 1
        if alerta["nivel_risco"] in ("alto", "medio", "baixo"):
            dados[alerta["nivel_risco"]] += 1
        if alerta["nivel_risco"] in acao_por_nivel:
            registro = acao_por_nivel[alerta["nivel_risco"]]
            registro["total"] += 1
            if alerta["acao"] == "enviou":
                registro["enviou"] += 1
            else:
                registro["cancelou"] += 1
        if alerta["acao"] == "enviou":
            dados["enviou"] += 1
        else:
            dados["cancelou"] += 1

    por_departamento = [
        {
            "departamento": nome,
            **dados,
            "taxa_alto": percentual(dados["alto"], dados["total"]),
            "taxa_envio": percentual(dados["enviou"], dados["total"]),
        }
        for nome, dados in departamentos.items()
    ]
    por_departamento.sort(key=lambda item: item["total"], reverse=True)

    gargalos = [
        item for item in por_departamento if item["total"] >= 3 and item["taxa_alto"] >= limiar
    ]

    contagem_tipos = {}
    contagem_tipos_alto = {}
    for alerta in alertas:
        for item in alerta.get("itens", []):
            registro = contagem_tipos.setdefault(
                item["tipo_detectado"],
                {
                    "tipo": item["tipo_detectado"],
                    "area": item.get("area") or "Geral",
                    "risco": item.get("risco", "baixo"),
                    "total": 0,
                },
            )
            registro["total"] += 1
            if alerta["id"] in ids_alto:
                alto = contagem_tipos_alto.setdefault(
                    item["tipo_detectado"],
                    {
                        "tipo": item["tipo_detectado"],
                        "area": item.get("area") or "Geral",
                        "total": 0,
                    },
                )
                alto["total"] += 1

    tipos = sorted(contagem_tipos.values(), key=lambda item: item["total"], reverse=True)[:7]
    tipos_alto = sorted(
        contagem_tipos_alto.values(), key=lambda item: item["total"], reverse=True
    )[:6]

    hoje = datetime.now(FUSO).date()
    dias = []
    for indice in range(periodo - 1, -1, -1):
        dia = hoje - timedelta(days=indice)
        dias.append(
            {"data": dia.isoformat(), "total": 0, "alto": 0, "medio": 0, "baixo": 0, "cancelou": 0}
        )
    indice_por_dia = {dia["data"]: numero for numero, dia in enumerate(dias)}
    inicio_atual = hoje - timedelta(days=periodo - 1)
    inicio_anterior = inicio_atual - timedelta(days=periodo)
    total_periodo = total_anterior = enviou_periodo = enviou_anterior = 0
    alto_periodo = alto_anterior = 0
    for alerta in alertas:
        chave = dia_local(alerta["data_hora"])
        enviou = alerta["acao"] == "enviou"
        if chave >= inicio_atual.isoformat():
            total_periodo += 1
            if enviou:
                enviou_periodo += 1
            if alerta["nivel_risco"] == "alto":
                alto_periodo += 1
        elif chave >= inicio_anterior.isoformat():
            total_anterior += 1
            if enviou:
                enviou_anterior += 1
            if alerta["nivel_risco"] == "alto":
                alto_anterior += 1

        posicao = indice_por_dia.get(chave)
        if posicao is None:
            continue
        dias[posicao]["total"] += 1
        dias[posicao][alerta["nivel_risco"]] += 1
        if alerta["acao"] == "cancelou":
            dias[posicao]["cancelou"] += 1

    if total_anterior:
        variacao = round((total_periodo - total_anterior) / total_anterior * 100, 1)
        direcao = "aumento" if variacao > 0 else "reducao" if variacao < 0 else "estavel"
    else:
        variacao = None
        direcao = "sem_base" if total_periodo else "sem_dados"

    # As duas taxas comparam a mesma janela: período atual x período anterior.
    taxa_envio_atual = percentual(enviou_periodo, total_periodo)
    taxa_envio_anterior = percentual(enviou_anterior, total_anterior) if total_anterior else None
    taxa_alto_atual = percentual(alto_periodo, total_periodo)
    taxa_alto_anterior = percentual(alto_anterior, total_anterior) if total_anterior else None
    tendencia = {
        "periodo": periodo,
        "atual": total_periodo,
        "anterior": total_anterior,
        "variacao": variacao,
        "direcao": direcao,
        "taxa_envio_atual": taxa_envio_atual,
        "taxa_envio_anterior": taxa_envio_anterior,
        "variacao_envio": (
            round(taxa_envio_atual - taxa_envio_anterior, 1)
            if taxa_envio_anterior is not None
            else None
        ),
        "taxa_alto_atual": taxa_alto_atual,
        "taxa_alto_anterior": taxa_alto_anterior,
        "variacao_risco": (
            round(taxa_alto_atual - taxa_alto_anterior, 1)
            if taxa_alto_anterior is not None
            else None
        ),
    }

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
    for alerta in alertas:
        chave = dia_local(alerta["data_hora"])
        for semana in por_semana:
            if semana["inicio"] <= chave <= semana["fim"]:
                semana["total"] += 1
                if alerta["acao"] == "enviou":
                    semana["enviou"] += 1
                break
    for semana in por_semana:
        semana["taxa_envio"] = (
            percentual(semana["enviou"], semana["total"]) if semana["total"] else None
        )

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

    dispositivos_ativos = sum(
        1
        for dispositivo in estado["dispositivos"]
        if dispositivo.get("ativo") and dispositivo.get("_status") != "removida"
    )

    return {
        "total": total,
        "total_alto": total_alto,
        "total_enviou": total_enviou,
        "total_cancelou": total_cancelou,
        "taxa_envio": percentual(total_enviou, total),
        "taxa_alto": percentual(total_alto, total),
        "por_nivel": por_nivel,
        "por_acao": {"enviou": total_enviou, "cancelou": total_cancelou},
        "por_origem": por_origem,
        "por_semana": por_semana,
        "por_site": sites,
        "cancelamentos": {
            "total": total_risco,
            "cancelados": cancelados_risco,
            "enviados": total_risco - cancelados_risco,
            "taxa_cancelamento": percentual(cancelados_risco, total_risco),
            "por_nivel": cancelamentos_por_nivel,
        },
        "tipos_alto": tipos_alto,
        "cobertura": {
            "monitoramento_ativo": estado["monitoramento_ativo"],
            "ias_total": len(estado["sites"]),
            "ias_ativas": len(estado["sites_ativos"]),
            "dispositivos_ativos": dispositivos_ativos,
        },
        "tipos_distintos": len(contagem_tipos),
        "departamentos_ativos": len(departamentos),
        "limiar": limiar,
        "por_departamento": por_departamento,
        "gargalos": gargalos,
        "tipos": tipos,
        "evolucao": dias,
        "periodo": periodo,
        "periodo_dias": periodo,
        "periodo_inicio": inicio_atual.isoformat(),
        "periodo_fim": hoje.isoformat(),
        "periodo_total": total_periodo,
        "periodo_alto": alto_periodo,
        "periodo_enviou": enviou_periodo,
        "periodo_taxa_envio": taxa_envio_atual,
        "periodo_taxa_alto": taxa_alto_atual,
        "tendencia": tendencia,
        "ultimos": [serializar_alerta(alerta) for alerta in alertas[:5]],
    }


def status_do_dispositivo(dispositivo: dict) -> str:
    if not dispositivo.get("ativo"):
        return "removida"
    if dispositivo.get("_status"):
        return dispositivo["_status"]
    try:
        ultimo = como_data(dispositivo.get("ultimo_visto"))
    except (TypeError, ValueError):
        return "sem_sinal"
    if (datetime.now(timezone.utc) - ultimo).total_seconds() > 24 * 60 * 60:
        return "sem_sinal"
    return "ativo"


def serializar_dispositivo(dispositivo: dict) -> dict:
    status = status_do_dispositivo(dispositivo)
    return {
        "id": dispositivo["id"],
        "colaborador": dispositivo.get("colaborador") or "",
        "setor": dispositivo.get("setor") or "Não informado",
        "ativo": bool(dispositivo.get("ativo")),
        "codigo_versao": dispositivo.get("codigo_versao", 4),
        "codigo_atual": dispositivo.get("codigo_versao", 4) == 4,
        "status": status,
        "alertas_emitidos": dispositivo.get("alertas_emitidos", 0),
        "ultimo_visto": dispositivo.get("ultimo_visto"),
        "primeiro_visto": dispositivo.get("primeiro_visto"),
    }
