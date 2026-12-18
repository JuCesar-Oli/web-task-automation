// Camada de serviço: o que acontece ANTES e DEPOIS de rodar o motor.
// Agendador, Telegram e painel vão chamar esta função, nunca o motor direto.
import { executarAutomacao } from '../motor/executor.js';
import { TIPOS } from '../erros/erros.js';
import { montarRelatorio, salvarRelatorio } from '../operacao/relatorio.js';

export async function executarEAtualizar(params) {
  const r = await executarEDecidir(params);
  explicar(params, r);
  return r;
}

// Sempre gera o relatório em português (sucesso ou falha). Nunca derruba a execução.
function explicar({ automacao, execucoes, pastas, log }, r) {
  try {
    if (!r.execucaoId) return;
    const execucao = execucoes.buscar(r.execucaoId);
    const etapas = execucoes.etapas(r.execucaoId);
    if (pastas?.logs) r.relatorio = salvarRelatorio({ pastaLogs: pastas.logs, automacao, execucao, etapas });
    if (log && execucao.status !== 'sucesso') {
      const texto = montarRelatorio({ automacao, execucao, etapas });
      const resumo = texto.split('\n\nPASSO A PASSO:')[0];
      log(`📝 Explicação da execução #${execucao.id}:\n${resumo}${r.relatorio ? `\n  • Relatório completo: ${r.relatorio}` : ''}`);
    } else if (log && r.relatorio) {
      log(`📝 Relatório da execução #${execucao.id}: ${r.relatorio}`);
    }
  } catch (e) {
    log?.(`Não consegui gerar o relatório: ${e.message}`);
  }
}

async function executarEDecidir({ automacao, automacoes, execucoes, pastas, modo = 'manual', ...opcoes }) {
  const r = await executarAutomacao({ automacao, execucoes, pastas, modo, ...opcoes });
  if (r.status === 'sucesso' || r.status === 'interrompida') return r;

  const atual = automacoes.buscarPorId(automacao.id);

  // Sessão expirada: não adianta rodar de novo até você fazer login.
  if (r.erro.tipo === TIPOS.SESSAO_EXPIRADA && atual.status === 'ativa') {
    automacoes.mudarStatus(automacao.id, 'aguardando_login');
    r.novoStatus = 'aguardando_login';
    return r;
  }

  // Disjuntor: muitas falhas seguidas → pausa sozinha, para não ficar falhando todo dia.
  // Execuções de teste não contam.
  if (modo !== 'teste' && atual.status === 'ativa') {
    const falhas = execucoes.falhasSeguidas(automacao.id);
    if (falhas >= automacao.config.limites.falhas_para_pausar) {
      automacoes.mudarStatus(automacao.id, 'pausada');
      r.novoStatus = 'pausada';
      r.motivoPausa = `${falhas} execuções seguidas com falha`;
    }
  }
  return r;
}
