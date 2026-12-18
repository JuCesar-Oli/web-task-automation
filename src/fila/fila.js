// Fila única: só UMA automação usa o navegador por vez. As outras esperam a vez.
// Cada item já tem uma execução reservada no banco (status 'na_fila'), então
// se o processo cair, sabemos o que estava esperando.

/**
 * @param executar  async (item, sinal) => resultado. Quem roda de fato (o motor).
 * @param aoTerminar (item, resultado | erro) => void
 */
export function criarFila({ executar, aoTerminar = () => {} }) {
  const pendentes = [];
  let atual = null;        // { item, controle }
  let parada = false;
  const esperando = [];    // promessas de quem chamou aguardarVazia()

  function avisarSeVazia() {
    if (!atual && !pendentes.length) esperando.splice(0).forEach((f) => f());
  }

  async function processar() {
    if (atual || parada) return;
    const item = pendentes.shift();
    if (!item) return avisarSeVazia();
    const controle = new AbortController();
    atual = { item, controle };
    let resultado;
    try {
      resultado = await executar(item, controle.signal);
    } catch (e) {
      resultado = { status: 'falha', erro: e };
    } finally {
      atual = null;
    }
    try { aoTerminar(item, resultado); } catch { /* um aviso que falhou não pode travar a fila */ }
    queueMicrotask(processar);
  }

  return {
    // Não aceita a mesma automação duas vezes ao mesmo tempo (na fila ou rodando).
    contem: (automacaoId) => atual?.item.automacaoId === automacaoId
      || pendentes.some((p) => p.automacaoId === automacaoId),

    adicionar(item) {
      if (parada) return false;
      pendentes.push(item);
      queueMicrotask(processar);
      return true;
    },

    emExecucao: () => atual?.item ?? null,
    pendentes: () => [...pendentes],

    // Interrompe a execução atual com segurança (o motor fecha o navegador e registra).
    interromperAtual(motivo = 'pedido manual') {
      if (!atual) return false;
      atual.controle.abort(new Error(motivo));
      return true;
    },

    // Remove da fila algo que ainda não começou. Devolve o item removido.
    cancelar(automacaoId) {
      const i = pendentes.findIndex((p) => p.automacaoId === automacaoId);
      return i >= 0 ? pendentes.splice(i, 1)[0] : null;
    },

    aguardarVazia: () => new Promise((resolver) => { esperando.push(resolver); avisarSeVazia(); }),

    // Para de aceitar itens e interrompe o atual (usado ao desligar o sistema).
    async parar(motivo = 'sistema desligando') {
      parada = true;
      const restantes = pendentes.splice(0);
      atual?.controle.abort(new Error(motivo));
      while (atual) await new Promise((r) => setTimeout(r, 50));
      return restantes;
    },
  };
}
