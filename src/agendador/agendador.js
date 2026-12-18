// Agendador: a cada X segundos olha as automações ATIVAS e coloca na fila
// as que chegaram no horário. Regras:
//  - Cada horário vira uma reserva única no banco (automacao_id + horario_previsto).
//    Se já existe, não entra de novo → sem execução duplicada, mesmo após reiniciar.
//  - Atrasou mais que a tolerância (PC desligado/dormindo)? Registra como "perdida".
//  - A mesma automação ainda rodando no próximo horário? Também "perdida" (não empilha).
import { proximaExecucao } from './calculo.js';

export function criarAgendador({
  automacoes, execucoes, fila, relogio = () => new Date(), intervaloMs = 30_000, aoEvento = () => {},
}) {
  let timer = null;

  function registrarPerdida(a, horario, motivo) {
    const id = execucoes.reservar({
      automacaoId: a.id, versao: a.versao, modo: 'agendada', horarioPrevisto: horario.toISOString(), status: 'perdida',
    });
    if (!id) return; // esse horário já tinha sido tratado
    execucoes.terminar(id, { status: 'perdida', erro: { tipo: 'PERDIDA', message: motivo }, tentativas: 0 });
    aoEvento('perdida', { automacao: a, horario, motivo });
  }

  function tratarHorario(a, horario, agora) {
    const toleranciaMs = a.config.agenda.tolerancia_min * 60_000;
    const atrasoMin = Math.round((agora - horario) / 60_000);
    if (agora - horario > toleranciaMs) {
      return registrarPerdida(a, horario, `Horário perdido (${atrasoMin} min de atraso; tolerância ${a.config.agenda.tolerancia_min} min)`);
    }
    if (fila.contem(a.id)) {
      return registrarPerdida(a, horario, 'A execução anterior desta automação ainda não tinha terminado');
    }
    const horarioPrevisto = horario.toISOString();
    const execucaoId = execucoes.reservar({ automacaoId: a.id, versao: a.versao, modo: 'agendada', horarioPrevisto });
    if (!execucaoId) return; // já reservado antes (ex.: o processo reiniciou) → não duplica
    fila.adicionar({ execucaoId, automacaoId: a.id, modo: 'agendada', horarioPrevisto });
    aoEvento('enfileirada', { automacao: a, horario, execucaoId });
  }

  function tick() {
    const agora = relogio();
    for (const a of automacoes.listar()) {
      if (a.status !== 'ativa') continue;
      const agenda = a.config.agenda;

      // Sem próxima calculada (acabou de ser ativada/editada): calcula a partir de agora.
      if (!a.proxima_execucao) {
        automacoes.definirProxima(a.id, proximaExecucao(agenda, agora));
        continue;
      }

      let proxima = new Date(a.proxima_execucao);
      let voltas = 0;
      while (proxima && proxima <= agora && voltas++ < 100) {
        tratarHorario(a, proxima, agora);
        proxima = proximaExecucao(agenda, proxima);
      }
      if (voltas >= 100) proxima = proximaExecucao(agenda, agora); // ficou muito tempo desligado
      if (proxima?.getTime() !== new Date(a.proxima_execucao).getTime()) {
        automacoes.definirProxima(a.id, proxima);
      }
    }
  }

  return {
    tick,
    iniciar() {
      if (timer) return;
      tick();
      timer = setInterval(() => {
        try { tick(); } catch (e) { aoEvento('erro_agendador', { erro: e }); }
      }, intervaloMs);
    },
    parar() {
      clearInterval(timer);
      timer = null;
    },
  };
}
