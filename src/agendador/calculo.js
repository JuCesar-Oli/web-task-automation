// Calcula o próximo horário de execução a partir da agenda, respeitando:
// dias da semana, vários horários por dia, data de início/fim e fuso horário.
// Função "pura": mesma entrada → mesma saída. Fácil de testar.
import { DateTime } from 'luxon';
import { DIAS } from '../automacoes/esquema.js';

// Luxon: 1 = segunda ... 7 = domingo. DIAS = ['seg', ..., 'dom'] → índice + 1.
const numeroDoDia = (dia) => DIAS.indexOf(dia) + 1;

/**
 * @param agenda    { dias, horarios, fuso, inicio?, fim? }
 * @param depoisDe  Date: devolve o primeiro horário ESTRITAMENTE depois deste momento
 * @returns Date ou null (se a agenda já terminou)
 */
export function proximaExecucao(agenda, depoisDe) {
  const fuso = agenda.fuso;
  const referencia = DateTime.fromJSDate(depoisDe, { zone: fuso });
  const dias = new Set(agenda.dias.map(numeroDoDia));
  const horarios = [...agenda.horarios].sort();
  const inicio = agenda.inicio ? DateTime.fromISO(agenda.inicio, { zone: fuso }).startOf('day') : null;
  const fim = agenda.fim ? DateTime.fromISO(agenda.fim, { zone: fuso }).endOf('day') : null;

  // Começa no dia de referência (ou no início da agenda, se for depois) e anda dia a dia.
  let dia = referencia.startOf('day');
  if (inicio && inicio > dia) dia = inicio;

  for (let i = 0; i < 400; i++, dia = dia.plus({ days: 1 })) {
    if (fim && dia > fim) return null;
    if (!dias.has(dia.weekday)) continue;
    for (const h of horarios) {
      const [hora, minuto] = h.split(':').map(Number);
      const candidato = dia.set({ hour: hora, minute: minuto, second: 0, millisecond: 0 });
      if (candidato > referencia && (!fim || candidato <= fim)) return candidato.toJSDate();
    }
  }
  return null;
}

// Mostra a data no fuso da agenda, para mensagens ("seg 15/12 08:00").
export function formatarNoFuso(data, fuso) {
  if (!data) return '—';
  return DateTime.fromJSDate(new Date(data), { zone: fuso }).setLocale('pt-BR').toFormat('ccc dd/LL HH:mm');
}
