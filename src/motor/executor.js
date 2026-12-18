// O motor. Duas camadas:
//  - executarTentativa: abre o navegador, roda as etapas, confirma, registra, fecha.
//    Ao primeiro erro, tira screenshot e devolve o erro (não insiste).
//  - executarAutomacao: chama executarTentativa e, conforme a política do tipo de erro,
//    espera (backoff / conexão) e tenta de novo, até o limite configurado.
// Cada tentativa recomeça do início com um navegador novo ("recuperação controlada").
// As etapas perigosas são protegidas por "ja_concluido_se", então recomeçar não duplica.
import path from 'node:path';
import fs from 'node:fs';
import { acoes } from './acoes.js';
import { localizar } from './localizar.js';
import { avaliarCondicao, esperarCondicao, descreverCondicao } from './condicoes.js';
import { abrirNavegador } from '../navegador/navegador.js';
import { ErroAutomacao, TIPOS, normalizarErro } from '../erros/erros.js';
import { politicaPara, calcularEspera, dormir } from '../erros/politica.js';
import { esperarConexao, siteAlcancavel } from '../erros/conexao.js';

// Erros que significam "este passo não pode ser feito agora na tela": num passo opcional, pula.
const IMPEDIMENTOS = [TIPOS.ELEMENTO_NAO_ENCONTRADO, TIPOS.ELEMENTO_INVISIVEL, TIPOS.ELEMENTO_DESABILITADO, TIPOS.TIMEOUT];

// Olhar à frente: espera até "ms" pelo elemento do passo atual OU dos próximos (até "quantos").
// Devolve quantos passos à frente está o primeiro que apareceu (0 = o atual), ou null se nenhum.
async function quemApareceu(pagina, etapas, i, quantos, ms) {
  const candidatos = [];
  for (let k = 0; k <= quantos && i + k < etapas.length; k++) {
    if (etapas[i + k].seletor) candidatos.push([k, etapas[i + k].seletor]);
  }
  if (!candidatos.length) return null;
  const fim = Date.now() + ms;
  do {
    for (const [k, seletor] of candidatos) {
      const loc = localizar(pagina, seletor);
      const visivel = await loc.first().isVisible().catch(() => false);
      // O atual só conta se estiver habilitado (evita o botão que pisca desabilitado e some).
      if (visivel && (k > 0 || await loc.first().isEnabled().catch(() => true))) return k;
    }
    await dormir(250);
  } while (Date.now() < fim);
  return null;
}

const agoraISO = () => new Date().toISOString();

function verificarInterrupcao(sinal) {
  if (sinal?.aborted) {
    throw new ErroAutomacao('INTERROMPIDA', `Execução interrompida: ${sinal.reason?.message ?? sinal.reason ?? 'pedido manual'}`);
  }
}

async function executarTentativa({ automacao, execucoes, execucaoId, tentativa, pastas, log, abrir, sinal }) {
  const config = automacao.config;
  const inicio = Date.now();
  const limiteTotal = inicio + config.limites.tempo_max_execucao_ms;
  const pastaShots = path.join(pastas.screenshots, String(execucaoId));
  fs.mkdirSync(pastaShots, { recursive: true });

  const ctx = { config, navegador: null, pagina: null };
  ctx.tirarScreenshot = async (nome) => {
    const arquivo = path.join(pastaShots, `t${tentativa}-${nome}.png`);
    await ctx.pagina.screenshot({ path: arquivo, fullPage: true, timeout: 10_000 });
    return arquivo;
  };
  const screenshotSeguro = (nome) => ctx.tirarScreenshot(nome).catch(() => null);
  const urlSegura = () => { try { return ctx.pagina?.url() ?? null; } catch { return null; } };
  const registrar = (dados) => execucoes.registrarEtapa({ execucao_id: execucaoId, tentativa, url: urlSegura(), ...dados });

  let numero = 0;
  let pularAte = -1;      // índice até o qual os passos são pulados (olhar à frente)
  let puladosSeguidos = 0;
  let etapaAtual = null;
  let iniciadaEtapa = agoraISO();
  // Se pedirem para parar, fecha o navegador na hora (a etapa em andamento falha e paramos).
  const aoAbortar = () => ctx.navegador?.fechar();
  sinal?.addEventListener('abort', aoAbortar, { once: true });

  try {
    verificarInterrupcao(sinal);
    ctx.navegador = await abrir({ perfil: pastas.perfil, visivel: config.navegador.visivel });
    ctx.pagina = ctx.navegador.pagina;

    for (const [i, etapa] of config.etapas.entries()) {
      numero = i + 1;
      etapaAtual = etapa;
      iniciadaEtapa = agoraISO();
      verificarInterrupcao(sinal);
      if (Date.now() > limiteTotal) {
        throw new ErroAutomacao(TIPOS.TEMPO_ESGOTADO, 'Tempo máximo da execução foi ultrapassado');
      }
      // Passo opcional: se o elemento não existir, segue para o próximo.
      // A espera é a NORMAL do passo (o site pode demorar para carregar). Não atrasa nada
      // quando dá para pular: se o elemento de um passo seguinte aparecer, pula na hora.
      const opcional = etapa.opcional ?? config.limites.pular_se_nao_encontrar;
      const timeout = Math.min(etapa.timeout_ms ?? config.limites.timeout_etapa_ms, limiteTotal - Date.now());

      // Proteção contra duplicidade: se o resultado da etapa já está na tela, não repete.
      if (etapa.ja_concluido_se && await avaliarCondicao(ctx.pagina, etapa.ja_concluido_se)) {
        const detalhe = `Pulada: já concluída (${descreverCondicao(etapa.ja_concluido_se)})`;
        registrar({ numero, acao: etapa.acao, seletor: etapa.seletor, resultado: 'pulada', detalhe,
          iniciada_em: iniciadaEtapa, terminada_em: agoraISO() });
        log(`  ${numero}. ${etapa.acao} ⏭ ${detalhe}`);
        continue;
      }

      const maxPulos = config.limites.max_passos_pulados;
      const pular = (motivo, erroOriginal) => {
        puladosSeguidos++;
        if (puladosSeguidos > maxPulos) {
          throw erroOriginal ?? new ErroAutomacao(TIPOS.ELEMENTO_NAO_ENCONTRADO,
            `${maxPulos} passos seguidos foram pulados e o passo ${numero} também não apareceu`);
        }
        registrar({ numero, acao: etapa.acao, seletor: etapa.seletor, resultado: 'pulada', detalhe: motivo,
          iniciada_em: iniciadaEtapa, terminada_em: agoraISO() });
        log(`  ${numero}. ${etapa.acao} ⏭ ${motivo}`);
      };

      if (i <= pularAte) { pular(`Pulado: o passo ${pularAte + 1} já estava na tela`); continue; }
      if (opcional && etapa.seletor) {
        const k = await quemApareceu(ctx.pagina, config.etapas, i, maxPulos - puladosSeguidos, timeout);
        if (k === null) { pular(`Pulado: nem este elemento nem os dos próximos passos apareceram em ${Math.round(timeout / 1000)}s`); continue; }
        if (k > 0) { pularAte = i + k - 1; pular(`Pulado: este elemento não está na tela, mas o do passo ${numero + k} está`); continue; }
      }

      // "ctx" vai junto para ações que precisam trocar a aba (fechar_pagina).
      let detalhe;
      try {
        detalhe = await acoes[etapa.acao]({
          ctx, pagina: ctx.pagina, config, etapa, timeout, numero, tirarScreenshot: ctx.tirarScreenshot,
        });
      } catch (e) {
        if (!opcional || !IMPEDIMENTOS.includes(e?.tipo) || sinal?.aborted) throw e;
        pular(`Pulado: não deu para fazer este passo (${e.message}); seguindo para o próximo`, e);
        continue;
      }

      // Confirmar o resultado: clicar não basta, o efeito esperado precisa aparecer.
      if (etapa.confirmar_com) {
        if (!(await esperarCondicao(ctx.pagina, etapa.confirmar_com, timeout))) {
          throw new ErroAutomacao(TIPOS.VERIFICACAO_FALHOU,
            `A ação foi feita, mas não apareceu o resultado esperado: ${descreverCondicao(etapa.confirmar_com)}`);
        }
        detalhe += ` → confirmado: ${descreverCondicao(etapa.confirmar_com)}`;
      }

      registrar({ numero, acao: etapa.acao, seletor: etapa.seletor, resultado: 'ok', detalhe,
        iniciada_em: iniciadaEtapa, terminada_em: agoraISO() });
      log(`  ${numero}. ${etapa.acao} ✔ ${detalhe}`);
      puladosSeguidos = 0;
    }

    // Verificação final obrigatória.
    numero = 0;
    etapaAtual = { acao: 'verificacao_final' };
    iniciadaEtapa = agoraISO();
    const tempoFinal = Math.max(1000, Math.min(config.limites.timeout_etapa_ms, limiteTotal - Date.now()));
    if (!(await esperarCondicao(ctx.pagina, config.sucesso_se, tempoFinal))) {
      throw new ErroAutomacao(TIPOS.VERIFICACAO_FALHOU,
        `As etapas terminaram, mas a condição de sucesso não apareceu: ${descreverCondicao(config.sucesso_se)}`);
    }
    registrar({ numero: 0, acao: 'verificacao_final', resultado: 'ok',
      detalhe: `Sucesso confirmado: ${descreverCondicao(config.sucesso_se)}`,
      screenshot: await screenshotSeguro('final-sucesso'), iniciada_em: iniciadaEtapa, terminada_em: agoraISO() });
    return { ok: true };
  } catch (bruto) {
    // Se pediram para parar, o erro real é a interrupção (o navegador foi fechado de propósito).
    let erro = sinal?.aborted
      ? new ErroAutomacao('INTERROMPIDA', `Execução interrompida: ${sinal.reason?.message ?? sinal.reason ?? 'pedido manual'}`)
      : normalizarErro(bruto);
    erro.etapa = numero || null;

    // Se caiu na tela de login, o motivo real é a sessão, não o elemento sumido.
    const deslogado = config.login?.deslogado_se;
    if (!sinal?.aborted && ctx.pagina && deslogado && erro.tipo !== TIPOS.SESSAO_EXPIRADA
        && await avaliarCondicao(ctx.pagina, deslogado).catch(() => false)) {
      erro = new ErroAutomacao(TIPOS.SESSAO_EXPIRADA,
        `Sessão expirada (${descreverCondicao(deslogado)}). Antes: ${erro.message}`, { etapa: erro.etapa });
    }

    const shot = ctx.pagina && !sinal?.aborted ? await screenshotSeguro(`erro-etapa${numero}`) : null;
    registrar({ numero, acao: etapaAtual?.acao ?? 'abrir_navegador', seletor: etapaAtual?.seletor ?? null,
      resultado: 'erro', detalhe: `[${erro.tipo}] ${erro.message}`, screenshot: shot,
      iniciada_em: iniciadaEtapa, terminada_em: agoraISO() });
    return { ok: false, erro };
  } finally {
    sinal?.removeEventListener('abort', aoAbortar);
    await ctx.navegador?.fechar();
  }
}

/**
 * Executa a automação com tentativas.
 * @param automacao  linha do banco: { id, nome, versao, config }
 * @param execucoes  repositório de execuções
 * @param pastas     { perfil, screenshots }
 * @param modo       'manual' | 'teste' | 'agendada'
 * @param execucaoId id já reservado pela fila (opcional)
 * @param sinal      AbortSignal opcional, para interromper com segurança
 * @param aoEvento   callback (tipo, dados) para notificações: 'tentativa_falhou', 'aguardando_conexao'
 * @param verificarConexao  função (url) → Promise<boolean>; trocável nos testes
 */
export async function executarAutomacao({
  automacao, execucoes, pastas, modo = 'manual', horarioPrevisto = null, execucaoId: reservada = null,
  log = () => {}, aoEvento = () => {}, abrir = abrirNavegador, sinal,
  verificarConexao = siteAlcancavel,
}) {
  const { limites, url } = automacao.config;
  // Se a fila já reservou a execução (status 'na_fila'), usa ela; senão cria agora.
  let execucaoId = reservada;
  if (execucaoId) execucoes.marcarRodando(execucaoId, automacao.versao);
  else execucaoId = execucoes.iniciar({ automacaoId: automacao.id, versao: automacao.versao, modo, horarioPrevisto });
  const inicio = Date.now();
  log(`▶ "${automacao.nome}" (execução #${execucaoId}, modo ${modo}, até ${limites.tentativas} tentativa(s))`);

  let tentativa = 0;
  let erro = null;
  while (tentativa < limites.tentativas) {
    tentativa++;
    if (tentativa > 1) log(`↻ Tentativa ${tentativa} de ${limites.tentativas}`);
    const r = await executarTentativa({ automacao, execucoes, execucaoId, tentativa, pastas, log, abrir, sinal });
    if (r.ok) {
      execucoes.terminar(execucaoId, { status: 'sucesso', tentativas: tentativa });
      const duracaoMs = Date.now() - inicio;
      log(`✅ Sucesso em ${(duracaoMs / 1000).toFixed(1)}s (tentativa ${tentativa})`);
      return { execucaoId, status: 'sucesso', tentativas: tentativa, duracaoMs };
    }

    erro = r.erro;
    log(`✖ Tentativa ${tentativa} falhou na etapa ${erro.etapa ?? 'final'}: [${erro.tipo}] ${erro.message}`);
    const politica = politicaPara(erro.tipo);
    if (!politica.repetir || tentativa >= limites.tentativas) break;
    aoEvento('tentativa_falhou', { automacao, execucaoId, tentativa, erro });

    try {
      // Sem conexão: espera a rede voltar (com limite) em vez de gastar tentativas.
      if (politica.esperarConexao && !(await verificarConexao(url))) {
        log('📡 Sem conexão com o site. Aguardando voltar...');
        aoEvento('aguardando_conexao', { automacao, execucaoId, erro });
        const voltou = await esperarConexao(url, {
          sinal, verificar: verificarConexao, maximoMs: limites.espera_conexao_max_ms,
          intervaloMs: Math.min(10_000, limites.backoff_inicial_ms * 2),
        });
        if (!voltou) {
          erro = new ErroAutomacao(TIPOS.SEM_INTERNET,
            `A conexão não voltou em ${Math.round(limites.espera_conexao_max_ms / 1000)}s`, { etapa: erro.etapa });
          break;
        }
        log('📡 Conexão restabelecida.');
      }
      const espera = calcularEspera(tentativa, { inicial: limites.backoff_inicial_ms, maximo: limites.backoff_max_ms });
      log(`⏳ Aguardando ${(espera / 1000).toFixed(1)}s antes de tentar de novo`);
      await dormir(espera, sinal);
    } catch {
      erro = new ErroAutomacao('INTERROMPIDA', 'Execução interrompida durante a espera entre tentativas', { etapa: erro.etapa });
      break;
    }
  }

  const status = erro.tipo === 'INTERROMPIDA' ? 'interrompida' : 'falha';
  execucoes.terminar(execucaoId, { status, erro, tentativas: tentativa });
  log(`❌ ${status === 'interrompida' ? 'Interrompida' : 'Falhou'} após ${tentativa} tentativa(s): [${erro.tipo}] ${erro.message}`);
  return { execucaoId, status, erro, tentativas: tentativa, duracaoMs: Date.now() - inicio };
}
