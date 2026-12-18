// Sessão do site: login manual feito por VOCÊ e checagem se ainda está logado.
// O sistema nunca digita nem guarda senha: ele só abre o navegador e observa.
import { abrirNavegador } from '../navegador/navegador.js';
import { avaliarCondicao, esperarCondicao, descreverCondicao } from '../motor/condicoes.js';
import { ErroAutomacao, normalizarErro } from '../erros/erros.js';
import { dormir } from '../erros/politica.js';

function exigirRegra(config) {
  const l = config.login;
  if (!l?.logado_se && !l?.deslogado_se) {
    throw new ErroAutomacao('SEM_REGRA_LOGIN',
      `A automação "${config.nome}" não tem regra de login (login.logado_se ou login.deslogado_se)`);
  }
  return l;
}

// Olha a página agora e diz se está logado, usando as regras da automação.
// Prioridade: logado_se (prova positiva). Sem ela, "não está na tela de deslogado".
async function estaLogado(pagina, login) {
  if (!/^https?:/.test(pagina.url())) return false; // ainda em about:blank
  if (login.logado_se) return avaliarCondicao(pagina, login.logado_se);
  return !(await avaliarCondicao(pagina, login.deslogado_se));
}

/**
 * Abre o navegador VISÍVEL na página de login e espera você entrar.
 * Termina quando a regra de "logado" ficar verdadeira, quando o tempo acabar
 * ou quando você fechar o navegador. Se der certo e a automação estava
 * "aguardando_login", ela volta a ficar ativa.
 */
export async function fazerLogin({
  automacao, automacoes, pastas, timeoutMs = 10 * 60_000, intervaloMs = 1000,
  visivel = true, log = () => {}, abrir = abrirNavegador, sinal,
}) {
  const config = automacao.config;
  const login = exigirRegra(config);
  const url = login.url_login ?? config.url;
  const regra = login.logado_se ? descreverCondicao(login.logado_se) : `não ${descreverCondicao(login.deslogado_se)}`;

  const nav = await abrir({ perfil: pastas.perfil, visivel });
  let fechadoPeloUsuario = false;
  nav.contexto.once('close', () => { fechadoPeloUsuario = true; });
  try {
    await nav.pagina.goto(url, { waitUntil: 'load' }).catch(() => {}); // se falhar, você ainda pode navegar
    log(`🔑 Faça login na janela do navegador. Vou esperar até: ${regra} (máx. ${Math.round(timeoutMs / 60000)} min)`);

    const limite = Date.now() + timeoutMs;
    for (;;) {
      if (fechadoPeloUsuario) return { ok: false, motivo: 'O navegador foi fechado antes de concluir o login' };
      if (sinal?.aborted) return { ok: false, motivo: 'Login cancelado' };
      // A página pode estar no meio de uma navegação; um erro aqui só significa "ainda não".
      const pagina = nav.contexto.pages().at(-1) ?? nav.pagina;
      if (await estaLogado(pagina, login).catch(() => false)) break;
      if (Date.now() > limite) return { ok: false, motivo: 'Tempo para login esgotado' };
      await dormir(intervaloMs, sinal).catch(() => {});
    }

    log('✅ Login detectado. Sessão salva no perfil do navegador.');
    let novoStatus = null;
    if (automacoes.buscarPorId(automacao.id).status === 'aguardando_login') {
      automacoes.mudarStatus(automacao.id, 'ativa');
      novoStatus = 'ativa';
    }
    return { ok: true, novoStatus };
  } finally {
    await nav.fechar(); // fechar direito grava os cookies em disco
  }
}

/**
 * Checa a sessão sem executar nada: abre a página (em segundo plano), aplica as regras e fecha.
 * Devolve { estado: 'logado' | 'deslogado' | 'erro', detalhe }.
 */
export async function verificarSessao({ automacao, pastas, timeoutMs = 30_000, abrir = abrirNavegador }) {
  const config = automacao.config;
  const login = exigirRegra(config);
  let nav;
  try {
    nav = await abrir({ perfil: pastas.perfil, visivel: false });
    await nav.pagina.goto(config.url, { waitUntil: 'load', timeout: timeoutMs });
    if (login.deslogado_se && await avaliarCondicao(nav.pagina, login.deslogado_se)) {
      return { estado: 'deslogado', detalhe: descreverCondicao(login.deslogado_se) };
    }
    if (login.logado_se) {
      // Dá um tempo para a prova de "logado" aparecer (páginas que carregam aos poucos).
      const ok = await esperarCondicao(nav.pagina, login.logado_se, Math.min(timeoutMs, 10_000));
      return ok
        ? { estado: 'logado', detalhe: descreverCondicao(login.logado_se) }
        : { estado: 'deslogado', detalhe: `faltou ${descreverCondicao(login.logado_se)}` };
    }
    return { estado: 'logado', detalhe: `não ${descreverCondicao(login.deslogado_se)}` };
  } catch (e) {
    const erro = normalizarErro(e);
    return { estado: 'erro', detalhe: `[${erro.tipo}] ${erro.message}` };
  } finally {
    await nav?.fechar();
  }
}
