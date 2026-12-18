import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarRepositorioAutomacoes } from '../src/banco/automacoes.js';
import { criarRepositorioExecucoes } from '../src/banco/execucoes.js';
import { executarEAtualizar } from '../src/servicos/execucao.js';
import { abrirNavegador } from '../src/navegador/navegador.js';
import { calcularEspera } from '../src/erros/politica.js';
import { esperarConexao, siteAlcancavel } from '../src/erros/conexao.js';
import { iniciarServidorTeste } from './servidor-teste.js';

let site;
let tmp;
before(async () => {
  site = await iniciarServidorTeste();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-fase3-'));
});
after(async () => {
  await site.fechar();
  // No Windows o Chromium pode segurar arquivos por um instante depois de fechar.
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* pasta temporária, o sistema limpa depois */ }
});

let n = 0;
function preparar(parcial) {
  const db = abrirBanco(':memory:');
  const automacoes = criarRepositorioAutomacoes(db);
  const execucoes = criarRepositorioExecucoes(db);
  const { limites, ...resto } = parcial;
  const automacao = automacoes.criar({
    nome: `r${++n}`,
    agenda: { dias: ['seg'], horarios: ['08:00'] },
    navegador: { visivel: false },
    limites: { timeout_etapa_ms: 2000, tentativas: 3, backoff_inicial_ms: 100, backoff_max_ms: 300, ...limites },
    ...resto,
  });
  const pastas = { perfil: path.join(tmp, `perfil${n}`), screenshots: path.join(tmp, 'shots') };
  const rodar = async (opcoes = {}) => {
    const r = await executarEAtualizar({
      automacao: automacoes.buscarPorId(automacao.id), automacoes, execucoes, pastas, ...opcoes,
    });
    return { ...r, etapas: execucoes.etapas(r.execucaoId), execucao: execucoes.buscar(r.execucaoId) };
  };
  return { automacao, automacoes, execucoes, rodar };
}

const simples = (url) => ({
  url,
  etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#botao', confirmar_com: { texto: 'Pronto' } }],
  sucesso_se: { texto: 'Pronto' },
});

describe('peças', () => {
  test('backoff cresce e respeita o máximo', () => {
    const cfg = { inicial: 5000, maximo: 60000 };
    assert.deepEqual([1, 2, 3, 4].map((t) => calcularEspera(t, cfg)), [5000, 15000, 45000, 60000]);
  });

  test('esperarConexao: insiste até voltar', async () => {
    const respostas = [false, false, true];
    let chamadas = 0;
    const ok = await esperarConexao('http://x', { intervaloMs: 10, verificar: async () => respostas[chamadas++] });
    assert.equal(ok, true);
    assert.equal(chamadas, 3);
  });

  test('esperarConexao: desiste no tempo máximo', async () => {
    const ok = await esperarConexao('http://x', { intervaloMs: 20, maximoMs: 100, verificar: async () => false });
    assert.equal(ok, false);
  });

  test('siteAlcancavel distingue porta aberta de fechada', async () => {
    assert.equal(await siteAlcancavel(site.base), true);
    assert.equal(await siteAlcancavel('http://127.0.0.1:1', 1000), false);
  });
});

describe('tentativas', { concurrency: false }, () => {
  test('servidor fora na 1ª vez → tenta de novo e consegue', async () => {
    const { rodar } = preparar(simples(`${site.base}/instavel?falhas=1&chave=a`));
    const r = await rodar();
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.tentativas, 2);
    assert.equal(r.execucao.tentativas, 2);
    const t1 = r.etapas.filter((e) => e.tentativa === 1);
    assert.equal(t1.at(-1).resultado, 'erro');
    assert.match(t1.at(-1).detalhe, /SITE_FORA/);
  });

  test('botão travado na 1ª vez → recarrega e consegue', async () => {
    const { rodar } = preparar({ ...simples(`${site.base}/trava?chave=b`), limites: { timeout_etapa_ms: 1000 } });
    const r = await rodar();
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.tentativas, 2);
  });

  test('elemento inexistente NÃO é repetido (página mudou)', async () => {
    const { rodar } = preparar({ ...simples(`${site.base}/fluxo`), etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#sumiu' }] });
    const r = await rodar();
    assert.equal(r.status, 'falha');
    assert.equal(r.erro.tipo, 'ELEMENTO_NAO_ENCONTRADO');
    assert.equal(r.tentativas, 1);
  });

  test('limite de tentativas é respeitado', async () => {
    const { rodar } = preparar(simples(`${site.base}/instavel?falhas=99&chave=c`));
    const r = await rodar({ verificarConexao: async () => true });
    assert.equal(r.status, 'falha');
    assert.equal(r.tentativas, 3);
  });

  test('sem conexão: espera voltar antes de tentar de novo', async () => {
    const { rodar } = preparar(simples(`${site.base}/instavel?falhas=1&chave=d`));
    const eventos = [];
    let checagens = 0;
    const r = await rodar({
      verificarConexao: async () => ++checagens > 2, // "volta" na 3ª checagem
      aoEvento: (tipo) => eventos.push(tipo),
    });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.ok(eventos.includes('aguardando_conexao'));
    assert.equal(checagens, 3);
  });

  test('conexão nunca volta: desiste com SEM_INTERNET', async () => {
    const { rodar } = preparar({ ...simples(`${site.base}/instavel?falhas=99&chave=e`), limites: { espera_conexao_max_ms: 1000 } });
    const r = await rodar({ verificarConexao: async () => false });
    assert.equal(r.status, 'falha');
    assert.equal(r.erro.tipo, 'SEM_INTERNET');
    assert.equal(r.tentativas, 1);
  });

  test('navegador quebra no meio → reabre e consegue', async () => {
    const { rodar } = preparar({
      url: `${site.base}/fluxo`,
      etapas: [{ acao: 'abrir_url' }, { acao: 'aguardar_elemento', seletor: '#botao-inicial' }],
      sucesso_se: { elemento: '#botao-inicial' },
    });
    let aberturas = 0;
    const abrirQueQuebra = async (opcoes) => {
      const nav = await abrirNavegador(opcoes);
      // "crash" na 1ª abertura assim que a página carrega (antes do botão, que demora 600ms)
      if (++aberturas === 1) nav.pagina.once("load", () => { nav.contexto.close().catch(() => {}); });
      return nav;
    };
    const r = await rodar({ abrir: abrirQueQuebra });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.tentativas, 2);
    assert.match(r.etapas.find((e) => e.resultado === 'erro').detalhe, /NAVEGADOR_QUEBROU/);
  });

  test('interrupção segura: para, fecha o navegador e registra', async () => {
    const { rodar } = preparar({
      url: `${site.base}/fluxo`,
      etapas: [{ acao: 'abrir_url' }, { acao: 'aguardar_elemento', seletor: '#nunca', timeout_ms: 10000 }],
      sucesso_se: { texto: 'x' },
    });
    const controle = new AbortController();
    setTimeout(() => controle.abort(new Error('teste')), 1500);
    const inicio = Date.now();
    const r = await rodar({ sinal: controle.signal });
    assert.equal(r.status, 'interrompida');
    assert.equal(r.execucao.status, 'interrompida');
    assert.ok(Date.now() - inicio < 8000, 'deveria parar logo, sem esperar o timeout');
  });
});

describe('estado da automação depois da falha', { concurrency: false }, () => {
  test('disjuntor: pausa sozinha após N falhas seguidas (testes não contam)', async () => {
    const { automacao, automacoes, rodar } = preparar({
      ...simples(`${site.base}/fluxo`),
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#sumiu' }],
      limites: { falhas_para_pausar: 2 },
    });
    automacoes.mudarStatus(automacao.id, 'ativa');
    await rodar({ modo: 'teste' });
    await rodar({ modo: 'teste' });
    assert.equal(automacoes.buscarPorId(automacao.id).status, 'ativa');
    assert.equal((await rodar()).novoStatus, undefined);
    const r = await rodar();
    assert.equal(r.novoStatus, 'pausada');
    assert.equal(automacoes.buscarPorId(automacao.id).status, 'pausada');
  });

  test('sessão expirada → aguardando_login', async () => {
    const { automacao, automacoes, rodar } = preparar({
      url: `${site.base}/protegida`,
      login: { deslogado_se: { url_contem: '/login' } },
      etapas: [{ acao: 'abrir_url' }, { acao: 'verificar_login' }],
      sucesso_se: { texto: 'x' },
    });
    automacoes.mudarStatus(automacao.id, 'ativa');
    const r = await rodar();
    assert.equal(r.erro.tipo, 'SESSAO_EXPIRADA');
    assert.equal(r.tentativas, 1);
    assert.equal(automacoes.buscarPorId(automacao.id).status, 'aguardando_login');
  });
});
