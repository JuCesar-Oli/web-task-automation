// Tipos de erro que o sistema conhece. Cada tipo terá uma regra de tratamento
// própria (fase 3). Aqui só damos nome claro a cada situação.
export const TIPOS = {
  ELEMENTO_NAO_ENCONTRADO: 'ELEMENTO_NAO_ENCONTRADO', // seletor não achou nada
  ELEMENTO_AMBIGUO: 'ELEMENTO_AMBIGUO',               // seletor achou mais de um
  ELEMENTO_INVISIVEL: 'ELEMENTO_INVISIVEL',           // existe mas não aparece na tela
  ELEMENTO_DESABILITADO: 'ELEMENTO_DESABILITADO',     // botão/campo desabilitado
  VERIFICACAO_FALHOU: 'VERIFICACAO_FALHOU',           // ação feita, resultado esperado não veio
  SESSAO_EXPIRADA: 'SESSAO_EXPIRADA',
  SEM_INTERNET: 'SEM_INTERNET',
  SITE_FORA: 'SITE_FORA',
  TIMEOUT: 'TIMEOUT',
  TEMPO_ESGOTADO: 'TEMPO_ESGOTADO',                   // passou do tempo máximo da execução
  NAVEGADOR_QUEBROU: 'NAVEGADOR_QUEBROU',
  ERRO_INESPERADO: 'ERRO_INESPERADO',
};

export class ErroAutomacao extends Error {
  constructor(tipo, mensagem, extra = {}) {
    super(mensagem);
    this.name = 'ErroAutomacao';
    this.tipo = tipo;
    Object.assign(this, extra);
  }
}

// Converte qualquer erro (do Playwright, do Node...) para um ErroAutomacao.
export function normalizarErro(e) {
  if (e instanceof ErroAutomacao) return e;
  const msg = String(e?.message ?? e);
  const primeiraLinha = msg.split('\n')[0];
  if (/ERR_INTERNET_DISCONNECTED|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED|ERR_ADDRESS_UNREACHABLE/.test(msg)) {
    return new ErroAutomacao(TIPOS.SEM_INTERNET, `Sem conexão com a internet (${primeiraLinha})`);
  }
  if (/net::ERR_/.test(msg)) {
    return new ErroAutomacao(TIPOS.SITE_FORA, `O site não respondeu (${primeiraLinha})`);
  }
  if (/has been closed|Target closed|browser has disconnected/i.test(msg)) {
    return new ErroAutomacao(TIPOS.NAVEGADOR_QUEBROU, 'O navegador foi fechado ou travou');
  }
  if (e?.name === 'TimeoutError') {
    return new ErroAutomacao(TIPOS.TIMEOUT, `Tempo de espera esgotado (${primeiraLinha})`);
  }
  return new ErroAutomacao(TIPOS.ERRO_INESPERADO, primeiraLinha);
}
