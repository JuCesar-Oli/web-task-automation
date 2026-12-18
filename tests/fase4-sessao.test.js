import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarRepositorioAutomacoes } from '../src/banco/automacoes.js';
import { criarRepositorioExecucoes } from '../src/banco/execucoes.js';
import { executarEAtualizar } from '../src/servicos/execucao.js';
import { fazerLogin, verificarSessao } from '../src/servicos/sessao.js';
import { abrirNavegador } from '../src/navegador/navegador.js';
import { pegarTravaPerfil } from '../src/navegador/trava.js';
import { iniciarServidorTeste } from './servidor-teste.js';

let site;
let tmp;
before(async () => {
  site = await iniciarServidorTeste();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-fase4-'));
});
after(async () => {
  await site.fechar();
  // No Windows o Chromium pode segurar arquivos por um instante depois de fechar.
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* pasta temporária, o sistema limpa depois */ }
});

describe('trava do perfil', () => {
  test('segunda trava espera e desiste; depois de liberar, consegue', async () => {
    const perfil = path.join(tmp, 'p-trava');
    const liberar = await pegarTravaPerfil(perfil);
    await assert.rejects(pegarTravaPerfil(perfil, { esperarMs: 300, intervaloMs: 50 }), { tipo: 'PERFIL_EM_USO' });
    liberar();
    const liberar2 = await pegarTravaPerfil(perfil, { esperarMs: 300 });
    liberar2();
  });

  test('trava velha (processo que morreu) é descartada', async () => {
    const perfil = path.join(tmp, 'p-velha');
    fs.writeFileSync(`${perfil}.lock`, JSON.stringify({ pid: 999_999_9, desde: 'ontem' }));
    const liberar = await pegarTravaPerfil(perfil, { esperarMs: 100 });
    liberar();
    assert.equal(fs.existsSync(`${perfil}.lock`), false);
  });

  test('navegador aberto segura a trava; ao fechar, libera', async () => {
    const perfil = path.join(tmp, 'p-nav');
    const nav = await abrirNavegador({ perfil, visivel: false });
    await assert.rejects(abrirNavegador({ perfil, visivel: false, esperarTravaMs: 200 }), { tipo: 'PERFIL_EM_USO' });
    await nav.fechar();
    const nav2 = await abrirNavegador({ perfil, visivel: false, esperarTravaMs: 200 });
    await nav2.fechar();
  });
});

describe('sessão', { concurrency: false }, () => {
  function preparar() {
    const db = abrirBanco(':memory:');
    const automacoes = criarRepositorioAutomacoes(db);
    const execucoes = criarRepositorioExecucoes(db);
    const automacao = automacoes.criar({
      nome: 'protegida',
      url: `${site.base}/protegida`,
      agenda: { dias: ['seg'], horarios: ['08:00'] },
      navegador: { visivel: false },
      limites: { timeout_etapa_ms: 2000, backoff_inicial_ms: 100 },
      login: {
        url_login: `${site.base}/login`,
        logado_se: { elemento: '#menu-usuario' },
        deslogado_se: { url_contem: '/login' },
      },
      etapas: [{ acao: 'abrir_url' }, { acao: 'verificar_login' }, { acao: 'clicar', seletor: '#acao' }],
      sucesso_se: { texto: 'Feito' },
    });
    const pastas = { perfil: path.join(tmp, `perfil-${Date.now()}`), screenshots: path.join(tmp, 'shots') };
    return { automacao, automacoes, execucoes, pastas };
  }

  // "Você" fazendo login: espera um pouco e clica em Entrar na janela aberta.
  const abrirComUsuarioQueEntra = (atrasoMs = 700) => async (opcoes) => {
    const nav = await abrirNavegador({ ...opcoes, visivel: false });
    setTimeout(() => nav.pagina.locator('#entrar').click().catch(() => {}), atrasoMs);
    return nav;
  };

  test('fluxo completo: expira → aguardando_login → login manual → ativa → executa', async () => {
    const { automacao, automacoes, execucoes, pastas } = preparar();
    automacoes.mudarStatus(automacao.id, 'ativa');

    assert.equal((await verificarSessao({ automacao, pastas })).estado, 'deslogado');

    const r1 = await executarEAtualizar({ automacao, automacoes, execucoes, pastas });
    assert.equal(r1.erro.tipo, 'SESSAO_EXPIRADA');
    assert.equal(automacoes.buscarPorId(automacao.id).status, 'aguardando_login');

    const login = await fazerLogin({
      automacao, automacoes, pastas, visivel: false, intervaloMs: 100, abrir: abrirComUsuarioQueEntra(),
    });
    assert.equal(login.ok, true, login.motivo);
    assert.equal(login.novoStatus, 'ativa');
    assert.equal(automacoes.buscarPorId(automacao.id).status, 'ativa');

    assert.equal((await verificarSessao({ automacao, pastas })).estado, 'logado');
    const r2 = await executarEAtualizar({ automacao, automacoes, execucoes, pastas });
    assert.equal(r2.status, 'sucesso', r2.erro?.message);
  });

  test('login: tempo esgotado se ninguém entrar', async () => {
    const { automacao, automacoes, pastas } = preparar();
    const r = await fazerLogin({ automacao, automacoes, pastas, visivel: false, timeoutMs: 800, intervaloMs: 100 });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /esgotado/);
    assert.equal(fs.existsSync(`${pastas.perfil}.lock`), false, 'a trava deve ser liberada');
  });

  test('login: você fechou o navegador', async () => {
    const { automacao, automacoes, pastas } = preparar();
    const abrirEFechar = async (opcoes) => {
      const nav = await abrirNavegador({ ...opcoes, visivel: false });
      setTimeout(() => nav.contexto.close().catch(() => {}), 500);
      return nav;
    };
    const r = await fazerLogin({ automacao, automacoes, pastas, visivel: false, intervaloMs: 100, abrir: abrirEFechar });
    assert.equal(r.ok, false);
    assert.match(r.motivo, /fechado/);
  });

  test('automação sem regra de login: erro claro', async () => {
    const { automacao, pastas } = preparar();
    const semRegra = { ...automacao, config: { ...automacao.config, login: undefined } };
    await assert.rejects(verificarSessao({ automacao: semRegra, pastas }), /não tem regra de login/);
  });
});
