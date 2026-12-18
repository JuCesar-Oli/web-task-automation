// Liga os eventos do sistema (app.eventos) às mensagens.
// nivel 'tudo': início e fim de cada execução. 'importante': só problemas.
import * as m from './mensagens.js';

export function ligarNotificacoes(app, notificador, { nivel = 'tudo' } = {}) {
  const tudo = nivel === 'tudo';
  const avisar = (texto, opcoes) => notificador.avisar(texto, opcoes).catch(() => {});

  // Screenshot do erro (o último tirado nessa execução), para mandar junto com a falha.
  const screenshotDoErro = (execucaoId) => app.execucoes.etapas(execucaoId)
    .filter((e) => e.resultado === 'erro' && e.screenshot).at(-1)?.screenshot ?? null;

  const tratadores = {
    sistema_iniciado: () => tudo && avisar(m.msgSistemaIniciado({
      quantidadeAtivas: app.automacoes.listar().filter((a) => a.status === 'ativa').length,
    })),
    execucao_iniciada: (d) => tudo && d.automacao && avisar(m.msgIniciada(d)),
    execucao_terminada: (d) => {
      if (!d.automacao) return;
      const sucesso = d.resultado?.status === 'sucesso';
      if (sucesso && !tudo) return;
      const execucao = app.execucoes.buscar(d.item.execucaoId);
      avisar(m.msgTerminada({ ...d, execucao }), { foto: sucesso ? null : screenshotDoErro(d.item.execucaoId) });
    },
    tentativa_falhou: (d) => tudo && avisar(m.msgTentativaFalhou(d)),
    aguardando_conexao: (d) => avisar(m.msgSemConexao(d)),
    perdida: (d) => avisar(m.msgPerdida(d)),
    interrompida_no_reinicio: (d) => avisar(m.msgInterrompidaNoReinicio(d)),
  };

  const ouvinte = (tipo, dados) => tratadores[tipo]?.(dados);
  app.eventos.on('*', ouvinte);
  return () => app.eventos.off('*', ouvinte); // para desligar
}
