// Cada ação imita o que uma pessoa faria na interface do site.
// Nenhuma ação chama API do site nem usa JavaScript para "fingir" um resultado.
// Cada função recebe o contexto (ctx) e devolve um texto curto descrevendo o que fez,
// que vai para a trilha de auditoria.
import { localizar } from './localizar.js';
import path from 'node:path';
import { ErroAutomacao, TIPOS } from '../erros/erros.js';
import { avaliarCondicao, esperarCondicao, descreverCondicao } from './condicoes.js';

// Controla o tempo que sobra da etapa, para várias esperas seguidas
// não somarem mais que o timeout configurado.
function prazo(timeout) {
  const fim = Date.now() + timeout;
  return () => Math.max(1, fim - Date.now());
}

// Encontra o elemento e exige que seja ÚNICO. Se achar zero ou vários, para:
// clicar "no primeiro que aparecer" é o tipo de chute que não queremos.
async function localizarUnico(pagina, seletor, restante) {
  const loc = localizar(pagina, seletor);
  try {
    await loc.first().waitFor({ state: 'attached', timeout: restante() });
  } catch (e) {
    if (e?.name !== 'TimeoutError') throw e;
    throw new ErroAutomacao(TIPOS.ELEMENTO_NAO_ENCONTRADO, `Elemento "${seletor}" não encontrado na página`);
  }
  const qtd = await loc.count();
  if (qtd > 1) {
    throw new ErroAutomacao(TIPOS.ELEMENTO_AMBIGUO,
      `O seletor "${seletor}" encontrou ${qtd} elementos; é preciso um seletor que encontre só um`);
  }
  return loc;
}

async function esperarVisivel(loc, seletor, restante) {
  try {
    await loc.waitFor({ state: 'visible', timeout: restante() });
  } catch (e) {
    if (e?.name !== 'TimeoutError') throw e;
    throw new ErroAutomacao(TIPOS.ELEMENTO_INVISIVEL, `Elemento "${seletor}" existe, mas não ficou visível`);
  }
}

// Se a interação estourou o tempo, descobre o motivo para a mensagem ser útil.
async function explicarFalhaInteracao(e, loc, seletor) {
  if (e?.name !== 'TimeoutError') return e;
  if (!(await loc.isEnabled().catch(() => true))) {
    return new ErroAutomacao(TIPOS.ELEMENTO_DESABILITADO, `Elemento "${seletor}" continuou desabilitado`);
  }
  return new ErroAutomacao(TIPOS.TIMEOUT,
    `Não foi possível interagir com "${seletor}" (pode estar coberto por outro elemento ou em movimento)`);
}

async function verificarResposta(resposta, url) {
  if (resposta && resposta.status() >= 500) {
    throw new ErroAutomacao(TIPOS.SITE_FORA, `O servidor respondeu com erro ${resposta.status()} em ${url}`);
  }
}

export const acoes = {
  async abrir_url({ pagina, etapa, config, timeout }) {
    const url = etapa.url ?? config.url;
    const resp = await pagina.goto(url, { waitUntil: 'load', timeout });
    await verificarResposta(resp, url);
    return `Página aberta: ${pagina.url()} (HTTP ${resp?.status() ?? '?'})`;
  },

  async aguardar_carregamento({ pagina, etapa, timeout }) {
    // valor opcional: load (padrão), domcontentloaded ou networkidle
    const estado = etapa.valor ?? 'load';
    await pagina.waitForLoadState(estado, { timeout });
    return `Página carregada (${estado})`;
  },

  async clicar({ pagina, etapa, timeout }) {
    const restante = prazo(timeout);
    const loc = await localizarUnico(pagina, etapa.seletor, restante);
    await esperarVisivel(loc, etapa.seletor, restante);
    try {
      await loc.hover({ timeout: restante() });  // leva o cursor até o elemento
      await loc.click({ timeout: restante() });  // o Playwright espera estar habilitado e parado
    } catch (e) {
      throw await explicarFalhaInteracao(e, loc, etapa.seletor);
    }
    return `Clicou em "${etapa.seletor}"`;
  },

  // Clique duplo de verdade: os dois cliques saem colados (o site recebe o evento "dblclick").
  // Dois passos "Clicar" seguidos NÃO funcionam para isso: entre eles há segundos de intervalo.
  async clicar_duas_vezes({ pagina, etapa, timeout }) {
    const restante = prazo(timeout);
    const loc = await localizarUnico(pagina, etapa.seletor, restante);
    await esperarVisivel(loc, etapa.seletor, restante);
    try {
      await loc.hover({ timeout: restante() });
      await loc.dblclick({ timeout: restante() });
    } catch (e) {
      throw await explicarFalhaInteracao(e, loc, etapa.seletor);
    }
    return `Clicou duas vezes em "${etapa.seletor}"`;
  },

  async preencher({ pagina, etapa, timeout }) {
    const restante = prazo(timeout);
    const loc = await localizarUnico(pagina, etapa.seletor, restante);
    await esperarVisivel(loc, etapa.seletor, restante);
    try {
      await loc.click({ timeout: restante() });
      await loc.fill(etapa.valor, { timeout: restante() });
    } catch (e) {
      throw await explicarFalhaInteracao(e, loc, etapa.seletor);
    }
    // Confirma que o campo ficou com o valor (alguns sites apagam ou formatam).
    const atual = await loc.inputValue();
    if (atual !== etapa.valor) {
      throw new ErroAutomacao(TIPOS.VERIFICACAO_FALHOU, `O campo "${etapa.seletor}" não ficou com o valor informado`);
    }
    // Não grava o valor no log (pode ser algo pessoal).
    return `Preencheu "${etapa.seletor}" (${etapa.valor.length} caracteres)`;
  },

  async selecionar({ pagina, etapa, timeout }) {
    const restante = prazo(timeout);
    const loc = await localizarUnico(pagina, etapa.seletor, restante);
    await esperarVisivel(loc, etapa.seletor, restante);
    let escolhidos;
    try {
      // Aceita o value ou o texto visível da opção.
      escolhidos = await loc.selectOption(etapa.valor, { timeout: restante() });
    } catch (e) {
      if (/did not find some options/i.test(e?.message)) {
        throw new ErroAutomacao(TIPOS.ELEMENTO_NAO_ENCONTRADO, `A opção "${etapa.valor}" não existe em "${etapa.seletor}"`);
      }
      throw await explicarFalhaInteracao(e, loc, etapa.seletor);
    }
    return `Selecionou "${escolhidos.join(', ')}" em "${etapa.seletor}"`;
  },

  async aguardar_elemento({ pagina, etapa, timeout }) {
    const restante = prazo(timeout);
    const loc = await localizarUnico(pagina, etapa.seletor, restante);
    await esperarVisivel(loc, etapa.seletor, restante);
    return `Elemento "${etapa.seletor}" visível`;
  },

  async aguardar_sumir({ pagina, etapa, timeout }) {
    const ok = await esperarCondicao(pagina, { sem_elemento: etapa.seletor }, timeout);
    if (!ok) throw new ErroAutomacao(TIPOS.TIMEOUT, `O elemento "${etapa.seletor}" não sumiu a tempo`);
    return `Elemento "${etapa.seletor}" sumiu`;
  },

  async verificar_texto({ pagina, etapa, timeout }) {
    const ok = await esperarCondicao(pagina, { texto: etapa.texto }, timeout);
    if (!ok) throw new ErroAutomacao(TIPOS.VERIFICACAO_FALHOU, `O texto "${etapa.texto}" não apareceu na página`);
    return `Texto "${etapa.texto}" encontrado`;
  },

  async screenshot({ pagina, tirarScreenshot, numero }) {
    const arquivo = await tirarScreenshot(`etapa${numero}`);
    return `Screenshot salvo: ${path.basename(arquivo)}`;
  },

  async atualizar({ pagina, timeout }) {
    const resp = await pagina.reload({ waitUntil: 'load', timeout });
    await verificarResposta(resp, pagina.url());
    return 'Página atualizada';
  },

  async voltar({ pagina, timeout }) {
    await pagina.goBack({ waitUntil: 'load', timeout });
    return `Voltou para ${pagina.url()}`;
  },

  async avancar({ pagina, timeout }) {
    await pagina.goForward({ waitUntil: 'load', timeout });
    return `Avançou para ${pagina.url()}`;
  },

  async fechar_pagina({ ctx }) {
    await ctx.pagina.close();
    // Mantém o navegador aberto com uma aba em branco para as próximas etapas.
    ctx.pagina = await ctx.navegador.contexto.newPage();
    return 'Página fechada';
  },

  async verificar_login({ pagina, config, timeout }) {
    const regra = config.login;
    if (!regra?.logado_se && !regra?.deslogado_se) return 'Sem regra de login configurada (etapa ignorada)';
    if (regra.deslogado_se && await avaliarCondicao(pagina, regra.deslogado_se)) {
      throw new ErroAutomacao(TIPOS.SESSAO_EXPIRADA, `Sessão expirada: ${descreverCondicao(regra.deslogado_se)}`);
    }
    if (regra.logado_se && !(await esperarCondicao(pagina, regra.logado_se, timeout))) {
      throw new ErroAutomacao(TIPOS.SESSAO_EXPIRADA, `Não está logado: faltou ${descreverCondicao(regra.logado_se)}`);
    }
    return 'Usuário autenticado';
  },
};
