// Relatório em português de cada execução: o que foi feito, onde parou, por quê
// e o que fazer. Gravado SEMPRE (sucesso ou falha) em logs/execucoes/<id>.txt
// e resumido no log do dia.
import fs from 'node:fs';
import path from 'node:path';

const NOMES_ACAO = {
  abrir_url: 'Abrir a página', aguardar_carregamento: 'Esperar a página carregar', clicar: 'Clicar', clicar_duas_vezes: 'Clicar duas vezes',
  preencher: 'Preencher campo', selecionar: 'Escolher opção', aguardar_elemento: 'Esperar elemento aparecer',
  aguardar_sumir: 'Esperar elemento sumir', verificar_texto: 'Conferir texto', verificar_login: 'Conferir login',
  screenshot: 'Tirar foto da tela', atualizar: 'Atualizar página', voltar: 'Voltar', avancar: 'Avançar',
  fechar_pagina: 'Fechar página',
};

// Para cada tipo de erro: o que significa e o que fazer.
const EXPLICACOES = {
  ELEMENTO_NAO_ENCONTRADO: [
    'O sistema procurou o elemento durante todo o tempo limite e ele não existia na página.',
    'Causas comuns: a página estava em outra tela (ex.: pediu login, ou já estava logado e pulou a tela), o site mudou, ou o texto do botão é diferente (idioma).',
    'O que fazer: abra a foto do erro e veja em que tela o navegador estava. No editor, use "🎯 Testar" no passo ou grave o passo de novo.',
  ],
  ELEMENTO_AMBIGUO: [
    'O seletor encontrou mais de um elemento, e o sistema não clica "no chute".',
    'O que fazer: no editor, troque o seletor por uma das "Outras opções" marcadas como ✔ único.',
  ],
  ELEMENTO_INVISIVEL: [
    'O elemento existe na página, mas estava escondido (menu fechado, aba não aberta, coberto).',
    'O que fazer: adicione antes um passo que abra o menu/aba onde ele fica.',
  ],
  ELEMENTO_DESABILITADO: [
    'O elemento apareceu, mas ficou desabilitado (cinza) o tempo todo.',
    'Causa comum: um botão "Entrar"/"Enviar" só libera depois que os campos são preenchidos. Senha preenchida automaticamente pelo navegador muitas vezes não conta para o site até alguém clicar na página.',
    'O que fazer: confira na foto quais campos estavam vazios. Para login, prefira fazer o login manual (botão "Fazer login agora") com "Manter conectado" marcado.',
  ],
  VERIFICACAO_FALHOU: [
    'A ação foi feita, mas o resultado esperado não apareceu na tela.',
    'O que fazer: veja a foto. Se o site mostrou outra mensagem, ajuste a conferência ("Como saber que deu certo" ou a do passo).',
  ],
  SESSAO_EXPIRADA: [
    'O site pediu login de novo: a sessão salva expirou.',
    'O que fazer: no painel, abra a automação e clique em "🔑 Fazer login agora".',
  ],
  SEM_INTERNET: ['O computador estava sem internet e ela não voltou dentro do tempo de espera.'],
  SITE_FORA: ['O site respondeu com erro ou não respondeu. Provavelmente o problema era do lado do site.'],
  TIMEOUT: [
    'Um passo demorou mais que o tempo limite (elemento coberto por outro, animação ou site lento).',
    'O que fazer: veja a foto; se o site for lento, aumente o "Tempo máximo deste passo".',
  ],
  TEMPO_ESGOTADO: ['A execução inteira passou do tempo máximo configurado e foi encerrada.'],
  NAVEGADOR_QUEBROU: ['O navegador fechou ou travou no meio. O sistema tentou de novo quando era seguro.'],
  PERFIL_EM_USO: ['O navegador da automação já estava aberto em outro uso (gravação, login ou outra execução).', 'O que fazer: feche a gravação/login e tente de novo.'],
  INTERROMPIDA: ['Alguém pediu para parar (painel, Telegram ou Ctrl+C).'],
  ERRO_INESPERADO: ['Aconteceu um erro que o sistema não esperava. Os detalhes técnicos estão abaixo.'],
};

const hora = (iso) => (iso ? new Date(iso).toLocaleTimeString('pt-BR') : '');
const nomeAcao = (a) => NOMES_ACAO[a] ?? a ?? 'Verificação final';

export function montarRelatorio({ automacao, execucao, etapas }) {
  const linhas = [];
  const ok = execucao.status === 'sucesso';
  const dur = execucao.terminada_em ? Math.round((new Date(execucao.terminada_em) - new Date(execucao.iniciada_em)) / 1000) : null;
  linhas.push(`Execução #${execucao.id} de "${automacao.nome}" (modo ${execucao.modo})`);
  linhas.push(`Começou ${new Date(execucao.iniciada_em).toLocaleString('pt-BR')}${dur !== null ? `, durou ${dur}s` : ''}, ${execucao.tentativas} tentativa(s).`);
  linhas.push('');
  linhas.push(ok ? '✅ RESULTADO: deu certo. Todos os passos foram feitos e a confirmação final apareceu.'
    : execucao.status === 'interrompida' ? '⏹ RESULTADO: interrompida antes de terminar.'
      : '❌ RESULTADO: não deu certo.');

  if (!ok && execucao.erro_tipo) {
    const passo = execucao.erro_etapa
      ? `no passo ${execucao.erro_etapa} (${nomeAcao(etapas.find((e) => e.numero === execucao.erro_etapa)?.acao)})`
      : 'na verificação final';
    linhas.push('');
    linhas.push(`O QUE ACONTECEU: parou ${passo}.`);
    linhas.push(`Mensagem: ${execucao.erro_mensagem}`);
    for (const l of EXPLICACOES[execucao.erro_tipo] ?? EXPLICACOES.ERRO_INESPERADO) linhas.push(`  • ${l}`);
    const ultimaErro = [...etapas].reverse().find((e) => e.resultado === 'erro');
    if (ultimaErro?.url) linhas.push(`  • Página em que o navegador estava: ${ultimaErro.url}`);
    if (ultimaErro?.screenshot) linhas.push(`  • Foto da tela no momento do erro: ${ultimaErro.screenshot}`);
  }

  linhas.push('');
  linhas.push('PASSO A PASSO:');
  let tentativa = null;
  for (const e of etapas) {
    if (execucao.tentativas > 1 && e.tentativa !== tentativa) { tentativa = e.tentativa; linhas.push(`  — Tentativa ${tentativa} —`); }
    const icone = { ok: '✔', pulada: '⏭', erro: '✖' }[e.resultado] ?? '•';
    const alvo = e.seletor ? ` [${e.seletor}]` : '';
    linhas.push(`  ${hora(e.iniciada_em)} ${icone} ${e.numero ? `${e.numero}. ` : ''}${nomeAcao(e.acao)}${alvo}`);
    if (e.detalhe) linhas.push(`           ${e.detalhe}`);
  }
  if (!etapas.length) linhas.push('  (nenhum passo chegou a rodar)');
  return linhas.join('\n');
}

// Grava o relatório e devolve o caminho do arquivo.
export function salvarRelatorio({ pastaLogs, automacao, execucao, etapas }) {
  const pasta = path.join(pastaLogs, 'execucoes');
  fs.mkdirSync(pasta, { recursive: true });
  const arquivo = path.join(pasta, `${execucao.id}.txt`);
  fs.writeFileSync(arquivo, `${montarRelatorio({ automacao, execucao, etapas })}\n`);
  return arquivo;
}
