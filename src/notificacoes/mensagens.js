// Textos das notificações. Funções "puras": recebem dados, devolvem texto.
// Formato HTML do Telegram (<b>negrito</b>), então tudo que vem de fora é escapado.
import { DateTime } from 'luxon';

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Motivos em linguagem simples, a partir do tipo de erro.
const MOTIVOS = {
  ELEMENTO_NAO_ENCONTRADO: 'Elemento não encontrado',
  ELEMENTO_AMBIGUO: 'Seletor encontrou mais de um elemento',
  ELEMENTO_INVISIVEL: 'Elemento não ficou visível',
  ELEMENTO_DESABILITADO: 'Botão não respondeu (desabilitado)',
  VERIFICACAO_FALHOU: 'Resultado esperado não apareceu',
  SESSAO_EXPIRADA: 'Sessão expirada',
  SEM_INTERNET: 'Sem conexão com a internet',
  SITE_FORA: 'Site indisponível',
  TIMEOUT: 'Página demorou demais para responder',
  TEMPO_ESGOTADO: 'Tempo máximo da execução esgotado',
  NAVEGADOR_QUEBROU: 'O navegador fechou ou travou',
  PERFIL_EM_USO: 'Navegador ocupado por outra execução',
  INTERROMPIDA: 'Interrompida',
  ERRO_INESPERADO: 'Erro inesperado',
};
export const motivoSimples = (tipo) => MOTIVOS[tipo] ?? tipo ?? 'Desconhecido';

const MODOS = { agendada: 'Agendada', manual: 'Manual', teste: 'Teste' };

function horarioNoFuso(data, fuso) {
  if (!data) return '—';
  return DateTime.fromJSDate(new Date(data), { zone: fuso }).toFormat('HH:mm');
}

function duracaoTexto(ms) {
  if (ms == null) return '—';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} segundo${s === 1 ? '' : 's'}`;
  const m = Math.floor(s / 60);
  return `${m} min ${s % 60} s`;
}

const linhas = (...l) => l.filter((x) => x !== null && x !== undefined && x !== false).join('\n');

export function msgIniciada({ automacao, item }) {
  const fuso = automacao.config.agenda.fuso;
  return linhas(
    '▶️ <b>AUTOMAÇÃO INICIADA</b>', '',
    `Nome: ${esc(automacao.nome)}`,
    `Horário: ${horarioNoFuso(item.horarioPrevisto ?? new Date(), fuso)}`,
    `Modo: ${MODOS[item.modo] ?? item.modo}`,
  );
}

export function msgTerminada({ automacao, item, resultado, execucao }) {
  const fuso = automacao.config.agenda.fuso;
  const horario = horarioNoFuso(item.horarioPrevisto ?? execucao?.iniciada_em ?? new Date(), fuso);
  const r = resultado ?? {};

  if (r.status === 'sucesso') {
    return linhas(
      '✅ <b>AUTOMAÇÃO CONCLUÍDA</b>', '',
      `Nome: ${esc(automacao.nome)}`,
      `Horário: ${horario}`,
      `Duração: ${duracaoTexto(r.duracaoMs)}`,
      'Resultado: Sucesso',
      r.tentativas > 1 && `Tentativas: ${r.tentativas}`,
      item.modo === 'teste' && '<i>(execução de teste)</i>',
    );
  }

  if (r.status === 'interrompida') {
    return linhas(
      '⏹ <b>AUTOMAÇÃO INTERROMPIDA</b>', '',
      `Nome: ${esc(automacao.nome)}`,
      `Horário: ${horario}`,
      r.erro?.etapa && `Etapa: ${r.erro.etapa}`,
      `Motivo: ${esc(r.erro?.message ?? 'pedido manual')}`,
    );
  }

  const tipo = r.erro?.tipo;
  const titulo = tipo === 'SESSAO_EXPIRADA' ? '🔒 <b>SESSÃO EXPIRADA</b>' : '❌ <b>FALHA NA AUTOMAÇÃO</b>';
  return linhas(
    titulo, '',
    `Nome: ${esc(automacao.nome)}`,
    `Horário: ${horario}`,
    `Etapa: ${r.erro?.etapa ?? 'verificação final'}`,
    `Motivo: ${esc(motivoSimples(tipo))}`,
    r.erro?.message && `Detalhe: <i>${esc(r.erro.message.slice(0, 300))}</i>`,
    `Tentativas: ${r.tentativas ?? 1}`,
    r.novoStatus === 'aguardando_login'
      && `\n🔑 A automação ficou <b>aguardando login</b>. Faça login com /login ${esc(automacao.nome)}`,
    r.novoStatus === 'pausada'
      && `\n⏸ A automação foi <b>pausada automaticamente</b> (${esc(r.motivoPausa ?? 'falhas seguidas')}). Reative com /ativar.`,
    item.modo === 'teste' && '<i>(execução de teste)</i>',
  );
}

export function msgTentativaFalhou({ automacao, tentativa, erro }) {
  return linhas(
    `↻ <b>${esc(automacao.nome)}</b>: tentativa ${tentativa} falhou (${esc(motivoSimples(erro.tipo))}). Tentando de novo...`,
  );
}

export function msgSemConexao({ automacao }) {
  return linhas(
    '📡 <b>FALHA DE CONEXÃO</b>', '',
    `Nome: ${esc(automacao.nome)}`,
    'Sem acesso ao site. Aguardando a conexão voltar para tentar de novo.',
  );
}

export function msgPerdida({ automacao, horario, motivo }) {
  return linhas(
    '⚠️ <b>HORÁRIO NÃO EXECUTADO</b>', '',
    `Nome: ${esc(automacao.nome)}`,
    `Horário: ${horarioNoFuso(horario, automacao.config.agenda.fuso)}`,
    `Motivo: ${esc(motivo)}`,
  );
}

export function msgInterrompidaNoReinicio({ automacao, execucao }) {
  return linhas(
    '⚠️ <b>EXECUÇÃO INTERROMPIDA</b>', '',
    `Nome: ${esc(automacao?.nome ?? `#${execucao.automacao_id}`)}`,
    'O sistema foi desligado no meio da execução.',
    'Ela <b>não</b> foi repetida automaticamente, para evitar duplicidade. Confira o site.',
  );
}

export function msgSistemaIniciado({ quantidadeAtivas }) {
  return `🟢 Sistema de automação ligado. ${quantidadeAtivas} automação(ões) ativa(s).`;
}
