// Textos das respostas do bot (consultas). Funções puras, fáceis de testar.
import { esc, motivoSimples } from '../notificacoes/mensagens.js';
import { formatarNoFuso } from '../agendador/calculo.js';
import { DIAS } from '../automacoes/esquema.js';

export const ICONE_STATUS = { ativa: '🟢', pausada: '⏸', desativada: '⚪', aguardando_login: '🔑' };
const ICONE_EXEC = { sucesso: '✅', falha: '❌', interrompida: '⏹', perdida: '⚠️', rodando: '▶️', na_fila: '⏳' };

export const AJUDA = `<b>Comandos</b>

<b>Consultar</b>
/status – situação do sistema
/listar – automações cadastradas
/historico – últimas execuções (ex.: /historico 20)
/sessao – confere se ainda está logado no site

<b>Controlar</b>
/executar – rodar uma automação agora
/testar – rodar em modo teste
/parar – interromper a execução em andamento
/pausar – pausar o agendamento
/ativar – ativar o agendamento
/desativar – desligar a automação
/login – abre o navegador no computador para você entrar no site

<b>Configurar</b>
/editar – mudar horários, dias, URL ou tolerância
/exportar – receber a automação como arquivo .yaml
/desfazer – voltar para a versão anterior da configuração
Enviar um arquivo <b>.yaml</b> – criar ou atualizar uma automação

Nos comandos você pode escrever o nome ou o número da automação (ex.: /executar 2). Sem isso, aparecem botões para escolher.`;

export function textoStatus(status) {
  const l = ['<b>📊 Status do sistema</b>', ''];
  l.push(status.emExecucao ? `▶️ Rodando agora: <b>${esc(status.emExecucao.nome)}</b> (${status.emExecucao.modo})` : '💤 Nada rodando agora');
  if (status.naFila.length) l.push(`⏳ Na fila: ${status.naFila.map((p) => esc(p.nome)).join(', ')}`);
  l.push('');
  if (!status.automacoes.length) l.push('Nenhuma automação cadastrada.');
  for (const a of status.automacoes) {
    const taxa = a.estatisticas.taxa == null ? '—' : `${Math.round(a.estatisticas.taxa * 100)}% de ${a.estatisticas.total}`;
    const ultima = a.ultima
      ? `${ICONE_EXEC[a.ultima.status] ?? ''} ${formatarNoFuso(a.ultima.iniciada_em, a.fuso)}${a.ultima.erro_tipo ? ` (${esc(motivoSimples(a.ultima.erro_tipo))})` : ''}`
      : '—';
    l.push(`${ICONE_STATUS[a.status] ?? ''} <b>#${a.id} ${esc(a.nome)}</b> – ${a.status}`);
    l.push(`   Próxima: ${a.status === 'ativa' ? formatarNoFuso(a.proxima, a.fuso) : '—'}`);
    l.push(`   Última: ${ultima}`);
    l.push(`   Sucesso: ${taxa}`);
  }
  return l.join('\n');
}

export function textoListar(automacoes) {
  if (!automacoes.length) return 'Nenhuma automação cadastrada. Envie um arquivo .yaml para criar.';
  return ['<b>📋 Automações</b>', '', ...automacoes.map((a) => {
    const ag = a.config.agenda;
    return `${ICONE_STATUS[a.status] ?? ''} <b>#${a.id} ${esc(a.nome)}</b> (v${a.versao})\n`
      + `   ${ag.dias.join(', ')} às ${ag.horarios.join(', ')} · ${esc(a.config.url)}\n`
      + `   ${a.config.etapas.length} etapa(s)`;
  })].join('\n');
}

export function textoHistorico(execucoes, fusoPadrao = 'America/Sao_Paulo') {
  if (!execucoes.length) return 'Nenhuma execução ainda.';
  return ['<b>🕘 Últimas execuções</b>', '', ...execucoes.map((e) => {
    const erro = e.erro_tipo ? `\n   ${esc(motivoSimples(e.erro_tipo))}${e.erro_etapa ? ` (etapa ${e.erro_etapa})` : ''}` : '';
    const tent = e.tentativas > 1 ? ` · ${e.tentativas} tentativas` : '';
    return `${ICONE_EXEC[e.status] ?? ''} #${e.id} ${formatarNoFuso(e.iniciada_em, fusoPadrao)} · <b>${esc(e.automacao_nome)}</b> · ${e.modo}${tent}${erro}`;
  })].join('\n');
}

// Interpreta o que você digita na edição. Devolve { valor } ou { erro }.
export const CAMPOS_EDITAVEIS = {
  horarios: {
    titulo: 'Horários',
    pergunta: 'Envie os horários separados por vírgula. Ex.: <code>08:00, 14:30</code>',
    atual: (c) => c.agenda.horarios.join(', '),
    aplicar: (c, texto) => { c.agenda.horarios = texto.split(/[,;\s]+/).filter(Boolean); },
  },
  dias: {
    titulo: 'Dias da semana',
    pergunta: `Envie os dias separados por vírgula. Use: <code>${DIAS.join(', ')}</code> (ou <code>todos</code>, <code>uteis</code>)`,
    atual: (c) => c.agenda.dias.join(', '),
    aplicar: (c, texto) => {
      const t = texto.toLowerCase().trim();
      c.agenda.dias = t === 'todos' ? [...DIAS]
        : ['uteis', 'úteis'].includes(t) ? ['seg', 'ter', 'qua', 'qui', 'sex']
          : t.split(/[,;\s]+/).filter(Boolean).map((d) => d.normalize('NFD').replace(/[̀-ͯ]/g, '').slice(0, 3));
    },
  },
  url: {
    titulo: 'URL',
    pergunta: 'Envie a nova URL (começando com https://)',
    atual: (c) => c.url,
    aplicar: (c, texto) => { c.url = texto.trim(); },
  },
  tolerancia: {
    titulo: 'Tolerância de atraso',
    pergunta: 'Até quantos minutos de atraso ainda vale executar? Ex.: <code>15</code>',
    atual: (c) => `${c.agenda.tolerancia_min} min`,
    aplicar: (c, texto) => { c.agenda.tolerancia_min = Number(texto.replace(/\D/g, '')); },
  },
};
