// O "coração" do sistema: junta banco, fila, agendador e motor, e oferece
// as operações que o Telegram e o painel vão usar (executar, pausar, ativar, status...).
// Tudo que acontece vira um evento em app.eventos (as notificações vão escutar isso).
import { EventEmitter } from 'node:events';
import { criarRepositorioAutomacoes } from './banco/automacoes.js';
import { criarRepositorioExecucoes } from './banco/execucoes.js';
import { criarFila } from './fila/fila.js';
import { criarAgendador } from './agendador/agendador.js';
import { proximaExecucao } from './agendador/calculo.js';
import { executarEAtualizar } from './servicos/execucao.js';

/**
 * @param executarItem  opcional, troca o motor (usado nos testes)
 * @param relogio       opcional, troca o relógio (usado nos testes)
 */
export function criarApp({ db, pastas, relogio = () => new Date(), intervaloMs = 30_000, log = () => {}, executarItem }) {
  const automacoes = criarRepositorioAutomacoes(db);
  const execucoes = criarRepositorioExecucoes(db);
  const eventos = new EventEmitter();
  const emitir = (tipo, dados = {}) => {
    try { eventos.emit(tipo, dados); eventos.emit('*', tipo, dados); } catch (e) { log(`Erro num aviso (${tipo}): ${e.message}`); }
  };

  const executarPadrao = (item, sinal) => {
    const automacao = automacoes.buscarPorId(item.automacaoId);
    if (!automacao) throw new Error(`Automação ${item.automacaoId} não existe mais`);
    return executarEAtualizar({
      automacao, automacoes, execucoes, pastas, sinal, log,
      modo: item.modo, execucaoId: item.execucaoId, horarioPrevisto: item.horarioPrevisto,
      aoEvento: (tipo, dados) => emitir(tipo, dados),
    });
  };

  const fila = criarFila({
    executar: async (item, sinal) => {
      emitir('execucao_iniciada', { automacao: automacoes.buscarPorId(item.automacaoId), item });
      return (executarItem ?? executarPadrao)(item, sinal);
    },
    aoTerminar: (item, resultado) => {
      // Se o motor nem chegou a registrar (erro antes de começar), fecha a reserva.
      if (execucoes.buscar(item.execucaoId)?.status === 'na_fila') {
        execucoes.terminar(item.execucaoId, { status: 'falha', erro: { tipo: 'ERRO_INESPERADO', message: String(resultado?.erro?.message ?? resultado?.erro) }, tentativas: 0 });
      }
      emitir('execucao_terminada', { automacao: automacoes.buscarPorId(item.automacaoId), item, resultado });
    },
  });

  const agendador = criarAgendador({ automacoes, execucoes, fila, relogio, intervaloMs, aoEvento: emitir });

  // Ao ligar: arruma o que ficou pela metade quando o sistema caiu.
  function recuperar() {
    for (const e of execucoes.porStatus('rodando')) {
      // Nunca reexecuta sozinho algo que estava no meio: poderia duplicar uma operação.
      execucoes.terminar(e.id, { status: 'interrompida', erro: { tipo: 'INTERROMPIDA', message: 'O sistema foi desligado durante a execução' }, tentativas: e.tentativas });
      emitir('interrompida_no_reinicio', { automacao: automacoes.buscarPorId(e.automacao_id), execucao: e });
    }
    const agora = relogio();
    for (const e of execucoes.porStatus('na_fila')) {
      const a = automacoes.buscarPorId(e.automacao_id);
      const dentroDaTolerancia = e.modo === 'agendada' && e.horario_previsto && a
        && agora - new Date(e.horario_previsto) <= a.config.agenda.tolerancia_min * 60_000;
      if (dentroDaTolerancia && !fila.contem(a.id)) {
        fila.adicionar({ execucaoId: e.id, automacaoId: a.id, modo: e.modo, horarioPrevisto: e.horario_previsto });
      } else {
        execucoes.terminar(e.id, { status: 'perdida', erro: { tipo: 'PERDIDA', message: 'Estava na fila quando o sistema foi desligado' }, tentativas: 0 });
      }
    }
  }

  function exigir(id) {
    const a = automacoes.buscarPorId(id);
    if (!a) throw new Error(`Automação ${id} não encontrada`);
    return a;
  }

  const app = {
    automacoes, execucoes, fila, agendador, eventos,

    iniciar() {
      recuperar();
      agendador.iniciar();
      emitir('sistema_iniciado', {});
    },

    async parar() {
      agendador.parar();
      await fila.parar('sistema desligando');
      // Itens que ficaram na fila continuam 'na_fila' no banco; recuperar() decide na próxima vez.
    },

    // Rodar agora (manual) ou em modo teste. Entra na mesma fila do agendador.
    executarAgora(id, modo = 'manual') {
      const a = exigir(id);
      if (fila.contem(a.id)) return { ok: false, motivo: 'Essa automação já está na fila ou rodando' };
      const execucaoId = execucoes.reservar({ automacaoId: a.id, versao: a.versao, modo });
      fila.adicionar({ execucaoId, automacaoId: a.id, modo });
      const posicao = fila.emExecucao()?.execucaoId === execucaoId ? 0 : fila.pendentes().length;
      return { ok: true, execucaoId, posicao };
    },

    ativar(id) {
      const a = exigir(id);
      automacoes.mudarStatus(a.id, 'ativa');
      const proxima = proximaExecucao(a.config.agenda, relogio());
      automacoes.definirProxima(a.id, proxima);
      return { automacao: automacoes.buscarPorId(a.id), proxima };
    },

    pausar(id) {
      const a = exigir(id);
      automacoes.mudarStatus(a.id, 'pausada');
      const cancelado = fila.cancelar(a.id);
      if (cancelado) {
        execucoes.terminar(cancelado.execucaoId, { status: 'interrompida', erro: { tipo: 'INTERROMPIDA', message: 'Automação pausada antes de começar' }, tentativas: 0 });
      }
      return automacoes.buscarPorId(a.id);
    },

    desativar(id) {
      app.pausar(id);
      automacoes.mudarStatus(id, 'desativada');
      return automacoes.buscarPorId(id);
    },

    // Para a execução que está rodando agora (navegador fecha, fica 'interrompida').
    interromper: (motivo) => fila.interromperAtual(motivo),

    // Foto do sistema para /status e para o painel.
    status() {
      const atual = fila.emExecucao();
      return {
        emExecucao: atual ? { ...atual, nome: automacoes.buscarPorId(atual.automacaoId)?.nome } : null,
        naFila: fila.pendentes().map((p) => ({ ...p, nome: automacoes.buscarPorId(p.automacaoId)?.nome })),
        automacoes: automacoes.listar().map((a) => ({
          id: a.id, nome: a.nome, status: a.status, versao: a.versao,
          fuso: a.config.agenda.fuso,
          proxima: a.proxima_execucao,
          ultima: execucoes.ultimaDaAutomacao(a.id) ?? null,
          estatisticas: execucoes.estatisticas(a.id),
        })),
      };
    },
  };
  return app;
}
