"""Base fictícia do modo demonstração.

Todos os registros são inventados e gerados de forma determinística, para que
a demonstração abra sempre com o mesmo conjunto coerente de alertas, regras,
mensagens e dispositivos. Nada aqui toca o banco de produção: o modo
demonstração vive inteiro na memória da aplicação.

As regras e os departamentos vêm da matriz pública do projeto
(`dados/regras.json`); as ferramentas de IA vêm de `dados/sites.json`, sem os
seletores internos da extensão.
"""
import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
DADOS = RAIZ / "dados"

# Fuso fixo usado para agrupar dias e semanas, igual ao padrão do servidor.
FUSO = timezone(timedelta(hours=-3))

# Nomes fictícios: nenhuma pessoa real é representada.
COLABORADORES = {
    "RH": ["Ana Prado", "Bruno Tavares", "Carla Nunes"],
    "Financeiro": ["Diego Matos", "Elisa Prado", "Fábio Nogueira"],
    "TI": ["Gabriel Reis", "Helena Costa", "Igor Barros"],
    "Segurança da Informação": ["Joana Freitas", "Lucas Vieira"],
    "Jurídico": ["Marina Duarte", "Nelson Abreu"],
    "Projetos e Estratégias": ["Olívia Serra", "Paulo Menezes", "Renata Lopes"],
    "Operações": ["Samuel Pires", "Tânia Rocha"],
    "Comercial": ["Ursula Braga", "Vitor Camargo", "Wagner Lima"],
}

ORIGENS = ["texto", "colagem", "imagem", "pdf", "anexo"]
PESOS_ORIGEM = [52, 22, 12, 8, 6]

# Probabilidade de o colaborador enviar mesmo depois do alerta.
ENVIO_POR_NIVEL = {"alto": 0.24, "medio": 0.38, "baixo": 0.64}

MENSAGENS_PADRAO = json.loads((DADOS / "mensagens.json").read_text(encoding="utf-8"))

AREAS_MATRIZ = json.loads((DADOS / "regras.json").read_text(encoding="utf-8"))["areas"]

SITES_FONTE = json.loads((DADOS / "sites.json").read_text(encoding="utf-8"))["sites"]


def _sites() -> list:
    """Catálogo público: nome, host e URL — sem os seletores da extensão."""
    catalogo = []
    for site in SITES_FONTE:
        host = (site.get("hosts") or [""])[0]
        catalogo.append(
            {
                "id": site["id"],
                "nome": site["nome"],
                "hosts": list(site.get("hosts") or []),
                "url": f"https://{host}" if host else "",
                "urls": [f"https://{host}"] if host else [],
                "padrao": True,
            }
        )
    # Uma IA fictícia, para o visitante experimentar adicionar e editar.
    catalogo.append(
        {
            "id": "assistente-interno",
            "nome": "Assistente Interno",
            "hosts": ["ia.exemplo.com"],
            "url": "https://ia.exemplo.com",
            "urls": ["https://ia.exemplo.com"],
            "padrao": False,
        }
    )
    return catalogo


def _areas() -> list:
    return [
        {
            "id": indice + 1,
            "nome": area["nome"],
            "descricao": area.get("descricao") or "",
        }
        for indice, area in enumerate(AREAS_MATRIZ)
    ]


def _regras(areas: list) -> list:
    regras = []
    identificador = 1
    for area, origem in zip(areas, AREAS_MATRIZ):
        for regra in origem["regras"]:
            regras.append(
                {
                    "id": identificador,
                    "area_id": area["id"],
                    "nome": regra["nome"],
                    "tipo": regra.get("tipo", "palavra-chave"),
                    "padrao": regra.get("padrao", ""),
                    "risco": regra.get("risco", "baixo"),
                    "categoria": regra.get("categoria"),
                    "ativo": bool(regra.get("ativo", True)),
                }
            )
            identificador += 1
    return regras


def _alertas(areas: list, regras: list, sites: list, rng: random.Random) -> list:
    """Gera cerca de 90 dias de alertas coerentes com regras e departamentos."""
    hoje = datetime.now(FUSO).replace(minute=0, second=0, microsecond=0)
    # As regras são globais: qualquer departamento pode acionar qualquer
    # categoria. A matriz pública serve só para distribuir os exemplos.
    por_area = [(area, regras) for area in areas]

    alertas = []
    total = 236
    for indice in range(total):
        # Distribuição por dia com mais movimento em dias úteis.
        dias_atras = rng.randint(0, 89)
        dia = (hoje - timedelta(days=dias_atras)).replace(
            hour=rng.choice([8, 9, 10, 11, 13, 14, 15, 16, 17]),
            minute=rng.choice([5, 12, 23, 31, 44, 52]),
        )
        area, proprias = rng.choices(por_area, weights=[6, 5, 7, 3, 4, 4], k=1)[0]
        if not proprias:
            continue
        site = rng.choices(sites, weights=[5, 4, 3, 2, 2, 1][: len(sites)], k=1)[0]

        # O nível do alerta é o mais alto entre as categorias identificadas.
        # Para a base ficar equilibrada, sorteia-se primeiro o nível e depois
        # apenas categorias compatíveis com ele.
        nivel = rng.choices(["alto", "medio", "baixo"], weights=[28, 34, 38], k=1)[0]
        ordem = {"baixo": 0, "medio": 1, "alto": 2}
        compativeis = [regra for regra in proprias if ordem[regra["risco"]] == ordem[nivel]]
        permitidas = [regra for regra in proprias if ordem[regra["risco"]] <= ordem[nivel]]
        if not compativeis:
            compativeis = permitidas or proprias
            nivel = max((regra["risco"] for regra in compativeis), key=lambda v: ordem[v])
            permitidas = [
                regra for regra in proprias if ordem[regra["risco"]] <= ordem[nivel]
            ]
        principal = rng.choice(compativeis)
        restantes = [regra for regra in permitidas if regra is not principal]
        extras = rng.sample(restantes, k=min(len(restantes), rng.randint(0, 2)))
        escolhidas = [principal] + extras
        rng.shuffle(escolhidas)

        acao = "enviou" if rng.random() < ENVIO_POR_NIVEL[nivel] else "cancelou"

        colaborador = rng.choice(COLABORADORES.get(area["nome"], ["Colaborador"]))

        alertas.append(
            {
                "id": indice + 1,
                "data_hora": dia.astimezone(timezone.utc)
                .replace(tzinfo=None)
                .isoformat(timespec="seconds")
                + "Z",
                "site": site["nome"],
                "departamento": area["nome"],
                "colaborador": colaborador,
                "nivel_risco": nivel,
                "acao": acao,
                "origem": rng.choices(ORIGENS, weights=PESOS_ORIGEM, k=1)[0],
                "itens": [
                    {
                        "tipo_detectado": regra["nome"],
                        "risco": regra["risco"],
                        "area": None,
                    }
                    for regra in escolhidas
                ],
            }
        )

    alertas.sort(key=lambda item: item["data_hora"], reverse=True)
    return alertas


def _dispositivos(alertas: list, areas: list, rng: random.Random) -> list:
    total_por_colaborador = {}
    for alerta in alertas:
        chave = (alerta["colaborador"] or "").casefold()
        total_por_colaborador[chave] = total_por_colaborador.get(chave, 0) + 1

    agora = datetime.now(timezone.utc)
    dispositivos = []
    identificador = 1
    nomes = [area["nome"] for area in areas]
    for departamento, pessoas in COLABORADORES.items():
        if departamento not in nomes:
            continue
        for pessoa in pessoas[:2]:
            minutos = rng.choice([6, 22, 51, 96, 240, 900, 4200])
            status_manual = None
            if identificador in (4, 7):
                status_manual = "desatualizada"
            if identificador == 9:
                status_manual = "removida"
            dispositivos.append(
                {
                    "id": f"demo-disp-{identificador:02d}",
                    "colaborador": pessoa,
                    "setor": departamento,
                    "ativo": status_manual != "removida",
                    "codigo_versao": 3 if status_manual == "desatualizada" else 4,
                    "primeiro_visto": (agora - timedelta(days=60 + identificador)).isoformat(),
                    "ultimo_visto": (
                        agora - timedelta(minutes=minutos if status_manual != "removida" else 41000)
                    )
                    .replace(tzinfo=None)
                    .isoformat()
                    + "Z",
                    "alertas_emitidos": total_por_colaborador.get(pessoa.casefold(), 0),
                    "_status": status_manual,
                }
            )
            identificador += 1
    return dispositivos


def _atividades(rng: random.Random) -> list:
    agora = datetime.now(timezone.utc)
    modelos = [
        ("criou", "regra", "criou a regra “Dados de cartão de crédito”."),
        ("editou", "mensagem", "editou a mensagem educativa de risco alto."),
        ("ativou", "regra", "ativou a regra “Chave de API”."),
        ("alterou", "configuracao", "alterou a tolerância para 35%."),
        ("criou", "departamento", "criou o departamento “Operações”."),
        ("atualizou", "monitoramento", "ativou o monitoramento com 6 IAs monitoradas ativas."),
        ("desativou", "regra", "desativou a regra “Endereço residencial”."),
        ("editou", "departamento", "editou o departamento “Financeiro”."),
        ("excluiu", "regra", "excluiu a regra “Documento de identidade”."),
        ("desconectou", "dispositivo", "desconectou o dispositivo de “Igor Barros”."),
        ("criou", "regra", "criou a regra “Contrato com fornecedor”."),
        ("editou", "regra", "editou a regra “CPF” e renomeou para “CPF e CNPJ”."),
        ("alterou", "configuracao", "alterou a tolerância para 30%."),
        ("atualizou", "monitoramento", "ativou o monitoramento com 5 IAs monitoradas ativas."),
        ("criou", "mensagem", "editou a mensagem educativa de risco médio."),
        ("editou", "departamento", "editou o departamento “RH”."),
    ]
    atividades = []
    for indice, (acao, entidade, descricao) in enumerate(modelos):
        atividades.append(
            {
                "id": len(modelos) - indice,
                "acao": acao,
                "entidade": entidade,
                "descricao": descricao,
                "usuario": "admin.demo",
                "criado_em": (agora - timedelta(hours=7 * indice + 2))
                .replace(tzinfo=None)
                .isoformat(timespec="seconds")
                + "Z",
            }
        )
    return atividades


def criar() -> dict:
    """Monta uma base demonstrativa nova, sempre igual no conteúdo inicial."""
    rng = random.Random(20260601)
    areas = _areas()
    regras = _regras(areas)
    sites = _sites()
    alertas = _alertas(areas, regras, sites, rng)

    return {
        "areas": areas,
        "regras": regras,
        "mensagens": dict(MENSAGENS_PADRAO),
        "sites": sites,
        "sites_ativos": [site["id"] for site in sites[:5]],
        "monitoramento_ativo": True,
        "limiar_gargalo": 30,
        "alertas": alertas,
        "dispositivos": _dispositivos(alertas, areas, rng),
        # admin.demo é quem inicia a demonstração: é o superadmin, como a
        # primeira conta criada no painel real. gestor.demo usa o painel sem
        # poderes de superadmin.
        "admins": [
            {
                "id": 1,
                "usuario": "admin.demo",
                "criado_em": "2025-01-08T09:00:00Z",
                "superadmin": True,
            },
            {
                "id": 2,
                "usuario": "gestor.demo",
                "criado_em": "2025-03-21T14:20:00Z",
                "superadmin": False,
            },
        ],
        "atividades": _atividades(rng),
        "versao_config": 7,
    }
