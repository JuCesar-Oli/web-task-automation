import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarApp } from '../src/app.js';
import { criarServidorWeb } from '../src/web/servidor.js';
import { gerarHashSenha, conferirSenha } from '../src/web/seguranca.js';
import { criarGravador, eventoParaEtapa } from '../src/gravador/gravador.js';
import { iniciarServidorTeste } from './servidor-teste.js';

let tmp;
let site;
before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'painel-'));
  site = await iniciarServidorTeste();
});
after(async () => {
  await site.fechar();
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* temporário */ }
});

const config = (nome = 'Tarefa') => ({
  nome, url: 'https://exemplo.com', agenda: { dias: ['seg'], horarios: ['08:00'] },
  etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#ok' }], sucesso_se: { texto: 'ok' },
});

async function montar({ senha = null } = {}) {
  const db = abrirBanco(':memory:');
  const pastas = { screenshots: path.join(tmp, 'shots'), perfil: path.join(tmp, 'perfil') };
  fs.mkdirSync(pastas.screenshots, { recursive: true });
  const app = criarApp({
    db, pastas,
    executarItem: async (it) => { app.execucoes.marcarRodando(it.execucaoId, 1); app.execucoes.terminar(it.execucaoId, { status: 'sucesso' }); return { status: 'sucesso' }; },
  });
  const web = await criarServidorWeb({ app, pastas, gravador: null, senhaHash: senha ? gerarHashSenha(senha) : null });
  const pedir = (method, url, body, headers = {}) => web.inject({
    method, url, payload: body, headers: { 'x-painel': '1', ...headers },
  });
  return { app, web, pedir, pastas };
}

describe('senha', () => {
  test('hash confere só com a senha certa; senha curta é recusada', () => {
    const h = gerarHashSenha('segredo123');
    assert.ok(h.startsWith('scrypt:'));
    assert.equal(conferirSenha('segredo123', h), true);
    assert.equal(conferirSenha('errada', h), false);
    assert.throws(() => gerarHashSenha('123'), /8 caracteres/);
  });

  test('sem login → 401; com login → acesso; sair encerra', async () => {
    const { pedir } = await montar({ senha: 'segredo123' });
    assert.equal((await pedir('GET', '/api/status')).statusCode, 401);
    assert.equal((await pedir('POST', '/api/entrar', { senha: 'x' })).statusCode, 401);
    const ok = await pedir('POST', '/api/entrar', { senha: 'segredo123' });
    assert.equal(ok.statusCode, 200);
    const cookie = ok.headers['set-cookie'].split(';')[0];
    assert.match(ok.headers['set-cookie'], /HttpOnly/);
    assert.equal((await pedir('GET', '/api/status', undefined, { cookie })).statusCode, 200);
    await pedir('POST', '/api/sair', {}, { cookie });
    assert.equal((await pedir('GET', '/api/status', undefined, { cookie })).statusCode, 401);
  });

  test('muitas senhas erradas bloqueiam por um tempo', async () => {
    const { pedir } = await montar({ senha: 'segredo123' });
    for (let i = 0; i < 5; i++) await pedir('POST', '/api/entrar', { senha: 'x' });
    assert.equal((await pedir('POST', '/api/entrar', { senha: 'segredo123' })).statusCode, 429);
  });

  test('POST sem o cabeçalho X-Painel é recusado (proteção contra outros sites)', async () => {
    const { web } = await montar();
    const r = await web.inject({ method: 'POST', url: '/api/parar' });
    assert.equal(r.statusCode, 403);
  });
});

describe('API', () => {
  test('a tela é servida', async () => {
    const { web } = await montar();
    const r = await web.inject({ method: 'GET', url: '/' });
    assert.equal(r.statusCode, 200);
    assert.match(r.body, /<main id="conteudo"/);
  });

  test('validar devolve problemas por campo e a próxima execução', async () => {
    const { pedir } = await montar();
    const ruim = await pedir('POST', '/api/validar', { config: { ...config(), etapas: [{ acao: 'clicar' }] } });
    assert.equal(ruim.json().ok, false);
    assert.ok(ruim.json().problemas.some((p) => p.caminho === 'etapas.0.seletor'));
    const bom = await pedir('POST', '/api/validar', { config: config() });
    assert.equal(bom.json().ok, true);
    assert.ok(bom.json().proxima);
  });

  test('criar, editar, versões e restaurar', async () => {
    const { pedir } = await montar();
    const criada = (await pedir('POST', '/api/automacoes', { config: config() })).json();
    assert.equal(criada.status, 'desativada');
    const editada = await pedir('PUT', `/api/automacoes/${criada.id}`, { config: { ...config(), url: 'https://novo.com' } });
    assert.equal(editada.json().versao, 2);
    const invalida = await pedir('PUT', `/api/automacoes/${criada.id}`, { config: { ...config(), url: 'x' } });
    assert.equal(invalida.statusCode, 400);
    assert.ok(invalida.json().problemas.length);
    const det = (await pedir('GET', `/api/automacoes/${criada.id}`)).json();
    assert.equal(det.versoes.length, 2);
    const rest = await pedir('POST', `/api/automacoes/${criada.id}/restaurar`, { versao: 1 });
    assert.equal(rest.json().config.url, 'https://exemplo.com');
  });

  test('nome repetido dá erro claro', async () => {
    const { pedir } = await montar();
    await pedir('POST', '/api/automacoes', { config: config() });
    const r = await pedir('POST', '/api/automacoes', { config: config() });
    assert.equal(r.statusCode, 400);
    assert.match(r.json().erros[0], /Já existe/);
  });

  test('executar, ativar, pausar e histórico', async () => {
    const { pedir, app } = await montar();
    const a = (await pedir('POST', '/api/automacoes', { config: config() })).json();
    assert.equal((await pedir('POST', `/api/automacoes/${a.id}/ativar`)).json().automacao.status, 'ativa');
    assert.equal((await pedir('POST', `/api/automacoes/${a.id}/executar`, { modo: 'teste' })).json().ok, true);
    await app.fila.aguardarVazia();
    const execs = (await pedir('GET', `/api/execucoes?automacao=${a.id}`)).json();
    assert.equal(execs[0].modo, 'teste');
    const det = (await pedir('GET', `/api/execucoes/${execs[0].id}`)).json();
    assert.equal(det.status, 'sucesso');
    assert.equal((await pedir('POST', `/api/automacoes/${a.id}/pausar`)).json().status, 'pausada');
  });

  test('importar YAML e exportar', async () => {
    const { pedir } = await montar();
    const yaml = 'nome: Do arquivo\nurl: https://x.com\nagenda: { dias: [seg], horarios: ["09:00"] }\netapas: [{ acao: abrir_url }]\nsucesso_se: { texto: ok }\n';
    const r = (await pedir('POST', '/api/importar', { yaml })).json();
    assert.equal(r.acao, 'criada');
    const exp = await pedir('GET', `/api/automacoes/${r.automacao.id}/yaml`);
    assert.match(exp.body, /nome: Do arquivo/);
  });

  test('arquivos: só imagens de dentro da pasta de screenshots', async () => {
    const { pedir, pastas } = await montar();
    const img = path.join(pastas.screenshots, 'a.png');
    fs.writeFileSync(img, 'png');
    assert.equal((await pedir('GET', `/api/arquivo?caminho=${encodeURIComponent(img)}`)).statusCode, 200);
    const fora = path.join(tmp, '..', 'segredo.png');
    assert.equal((await pedir('GET', `/api/arquivo?caminho=${encodeURIComponent(fora)}`)).statusCode, 404);
    const truque = `${pastas.screenshots}${path.sep}..${path.sep}..${path.sep}x.png`;
    assert.equal((await pedir('GET', `/api/arquivo?caminho=${encodeURIComponent(truque)}`)).statusCode, 404);
  });
});

describe('gravador', () => {
  test('converte eventos em etapas', () => {
    const c = [{ seletor: '#a', qtd: 1 }];
    assert.deepEqual(eventoParaEtapa({ tipo: 'clique', candidatos: c }).etapa, { acao: 'clicar', seletor: '#a' });
    assert.deepEqual(eventoParaEtapa({ tipo: 'marcar', marcarComo: 'texto', texto: 'Pronto', candidatos: c }).etapa, { acao: 'verificar_texto', texto: 'Pronto' });
    assert.deepEqual(eventoParaEtapa({ tipo: 'marcar', marcarComo: 'sucesso', texto: 'Pronto', candidatos: c }).condicao, { texto: 'Pronto' });
    assert.deepEqual(eventoParaEtapa({ tipo: 'marcar', marcarComo: 'logado', candidatos: c }).condicao, { elemento: '#a' });
    assert.match(eventoParaEtapa({ tipo: 'clique', candidatos: [{ seletor: '.b', qtd: 3 }] }).aviso, /3 elementos/);
  });

  test('no site real: grava cliques, campos, listas e marcações (com imagem)', async () => {
    const pastas = { perfil: path.join(tmp, 'perfil-grav'), screenshots: path.join(tmp, 'shots') };
    const g = criarGravador({ pastas, visivel: false });
    const eventos = [];
    g.ouvir((e) => eventos.push(e));
    await g.iniciar({ url: `${site.base}/fluxo` });
    const p = g.pagina();
    await p.locator('#botao-inicial').click();
    await p.locator('#nome').fill('Ana');
    await p.locator('#nome').dispatchEvent('change');
    await p.locator('#cor').selectOption('vm');
    await p.locator('#confirmar').waitFor();
    await g.definirModo('marcar');
    await p.locator('#confirmar').click({ force: true });
    await p.locator('[data-gravador] >> button[data-marcar="sucesso"]').click();
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(await p.locator('#contador').textContent(), '0', 'no modo marcar o clique não pode acontecer no site');
    const teste = await g.testarSeletor('#confirmar');
    await g.parar();

    const etapas = eventos.filter((e) => e.tipo === 'etapa').map((e) => e.etapa);
    assert.deepEqual(etapas, [
      { acao: 'abrir_url' },
      { acao: 'clicar', seletor: '#botao-inicial' },
      { acao: 'preencher', seletor: '#nome', valor: 'Ana' },
      { acao: 'selecionar', seletor: '#cor', valor: 'Vermelho' },
    ]);
    assert.ok(eventos.find((e) => e.etapa?.acao === 'clicar').miniatura, 'deveria ter imagem do botão');
    assert.deepEqual(eventos.find((e) => e.tipo === 'sucesso').condicao, { texto: 'Confirmar' });
    assert.equal(teste.qtd, 1);
    assert.ok(eventos.some((e) => e.tipo === 'encerrada'));
  });

  test('campo de senha nunca é gravado', async () => {
    const pastas = { perfil: path.join(tmp, 'perfil-senha'), screenshots: path.join(tmp, 'shots') };
    const g = criarGravador({ pastas, visivel: false });
    const eventos = [];
    g.ouvir((e) => eventos.push(e));
    await g.iniciar({ url: `${site.base}/login` });
    const p = g.pagina();
    await p.evaluate(() => { document.body.insertAdjacentHTML('beforeend', '<input type="password" id="s">'); });
    await p.locator('#s').fill('minhasenha');
    await p.locator('#s').dispatchEvent('change');
    await new Promise((r) => setTimeout(r, 300));
    await g.parar();
    assert.ok(!JSON.stringify(eventos).includes('minhasenha'));
    assert.ok(eventos.some((e) => e.tipo === 'aviso' && /senha/i.test(e.texto)));
  });
});
