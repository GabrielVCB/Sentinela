"""
Matriz de risco inicial da Sentinela.

A fonte única é `dados/regras.json`, lida pelo seed do Postgres e pela prévia
React. Este módulo só converte o JSON para o formato que `seed.py` espera.
"""
import json
from pathlib import Path

import seed

CAMINHO_MATRIZ = Path(__file__).resolve().parent / "dados" / "regras.json"

# Natureza da informação detectada. Uma categoria descreve o tipo de dado, não
# a estrutura da empresa: as regras valem para todos os departamentos.
CATEGORIAS = [
    {"slug": "dados-pessoais", "nome": "Dados pessoais"},
    {"slug": "dados-sensiveis", "nome": "Dados pessoais sensíveis"},
    {"slug": "financeiro", "nome": "Informações financeiras e comerciais"},
    {"slug": "juridico", "nome": "Documentos jurídicos"},
    {"slug": "estrategia", "nome": "Estratégia e projetos"},
    {"slug": "credenciais", "nome": "Credenciais e acessos"},
    {"slug": "infraestrutura", "nome": "Código e infraestrutura"},
]

CATEGORIAS_POR_SLUG = {item["slug"]: item["nome"] for item in CATEGORIAS}


def carregar():
    """Lê a matriz compartilhada e preenche a semente do banco."""
    dados = json.loads(CAMINHO_MATRIZ.read_text(encoding="utf-8"))
    areas = dados.get("areas", [])

    for area in areas:
        for regra in area.get("regras", []):
            seed.criar(
                regra["nome"],
                area["nome"],
                regra["tipo"],
                regra["padrao"],
                regra["risco"],
                regra.get("ativo", True),
                regra.get("categoria"),
            )

    return areas


AREAS = carregar()

# Risco padrão de cada regra da matriz. O painel usa este mapa para saber se o
# nível salvo ainda é o padrão ou foi escolhido pelo administrador.
RISCOS_PADRAO = {
    regra["nome"]: regra["risco"] for area in AREAS for regra in area["regras"]
}

# Regras que, além do termo configurado, recebem validação estrutural ou
# contextual no motor da extensão. O painel mostra o aviso para o
# administrador não achar que o termo sozinho decide a detecção.
VALIDACAO_ADICIONAL = {
    "CPF": "dígito verificador",
    "Dados bancários": "contexto de conta",
    "Documento de identidade": "contexto de documento",
    "Orçamento interno": "evidência financeira",
    "Faturamento": "evidência financeira",
    "Dados bancários da empresa": "contexto de conta",
    "Nota fiscal ou pedido": "número do documento",
    "Previsão de resultados": "evidência financeira",
    "Mensagem de erro genérica": "evidência de erro",
    "Código-fonte interno": "sinais de código",
    "Senha ou credencial": "validação estrutural",
    "Token ou chave de API": "validação estrutural",
    "Chave privada": "corpo da chave",
    "String de conexão": "validação estrutural",
    "URL com token de sessão": "validação estrutural",
    "Credencial em URL": "validação estrutural",
    "Endereço de servidor interno": "endereço privado válido",
    "Documento confidencial": "contexto documental",
    "Código de verificação ou MFA": "código numérico",
    "Dump ou backup de banco": "contexto de banco",
    "Dados de clientes": "contexto de exportação",
    "Acesso remoto ou VPN": "contexto de acesso",
    "Relatório de vulnerabilidade": "contexto de relatório",
    "Arquivo de ambiente": "conteúdo de credenciais",
    "Número de contrato": "número do contrato",
    "Cláusulas contratuais": "contexto de sigilo",
    "Processo judicial": "contexto jurídico",
    "Nome de projeto interno": "contexto interno",
    "Cronograma de projeto": "contexto interno",
    "Estratégia de negócio": "contexto de sigilo",
    "Avaliação de desempenho": "contexto pessoal",
    "Dados de saúde": "contexto pessoal",
}
