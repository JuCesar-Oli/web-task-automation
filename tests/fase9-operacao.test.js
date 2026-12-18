import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { criarLog, limparAntigos, nomeDoDia } from '../src/operacao/logs.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'operacao-'));
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* temporário */ } });

const DIA = 24 * 60 * 60 * 1000;
const envelhecer = (arquivo, dias) => { const t = new Date(Date.now() - dias * DIA); fs.utimesSync(arquivo, t, t); };

test('log grava um arquivo por dia e troca de arquivo à meia-noite', () => {
  const pasta = path.join(tmp, 'logs1');
  let agora = new Date(2026, 11, 10, 23, 59, 0);
  const log = criarLog({ pasta, tela: false, agora: () => agora });
  log('antes da meia-noite');
  log.erro('deu ruim');
  agora = new Date(2026, 11, 11, 0, 0, 5);
  log('depois da meia-noite');
  const dia1 = fs.readFileSync(path.join(pasta, '2026-12-10.log'), 'utf8');
  assert.match(dia1, /antes da meia-noite/);
  assert.match(dia1, /ERRO deu ruim/);
  assert.match(fs.readFileSync(path.join(pasta, '2026-12-11.log'), 'utf8'), /depois da meia-noite/);
  assert.equal(nomeDoDia(new Date(2026, 0, 5)), '2026-01-05');
});

test('log apaga arquivos mais velhos que o limite e mantém os novos', () => {
  const pasta = path.join(tmp, 'logs2');
  fs.mkdirSync(pasta);
  for (const [nome, dias] of [['velho.log', 40], ['recente.log', 5], ['outro.csv', 40]]) {
    fs.writeFileSync(path.join(pasta, nome), 'x');
    envelhecer(path.join(pasta, nome), dias);
  }
  criarLog({ pasta, dias: 30, tela: false })('oi');
  const sobrou = fs.readdirSync(pasta).sort();
  assert.ok(!sobrou.includes('velho.log'));
  assert.ok(sobrou.includes('recente.log'));
  assert.ok(sobrou.includes('outro.csv'), 'só apaga .log e .txt');
});

test('limpeza de screenshots entra nas subpastas e remove pastas vazias', () => {
  const pasta = path.join(tmp, 'shots');
  const sub = path.join(pasta, 'exec-1');
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(path.join(sub, 'a.png'), 'x');
  envelhecer(path.join(sub, 'a.png'), 60);
  fs.writeFileSync(path.join(pasta, 'novo.png'), 'x');
  assert.equal(limparAntigos(pasta, 30, { extensoes: ['.png'] }), 1);
  assert.ok(!fs.existsSync(sub));
  assert.ok(fs.existsSync(path.join(pasta, 'novo.png')));
});

// Liga o sistema de verdade (npm start) com uma pasta de dados própria.
function ligar(dados) {
  const env = { ...process.env, AUTOMACAO_DADOS: dados, PAINEL_PORTA: '0', TELEGRAM_TOKEN: '', TELEGRAM_ADMINS: '' };
  const p = spawn(process.execPath, ['src/index.js'], { env, cwd: process.cwd() });
  p.saida = '';
  p.stdout.on('data', (d) => { p.saida += d; });
  p.stderr.on('data', (d) => { p.saida += d; });
  p.terminou = new Promise((r) => p.on('exit', r));
  return p;
}
async function esperarTexto(p, re, ms = 40000) {
  const fim = Date.now() + ms;
  while (!re.test(p.saida)) {
    if (Date.now() > fim) throw new Error(`não apareceu ${re}: ${p.saida}`);
    await new Promise((r) => setTimeout(r, 100));
  }
}

test('só uma cópia do sistema roda por vez; ao desligar, a trava é liberada', async () => {
  const dados = path.join(tmp, 'dados');
  const primeira = ligar(dados);
  try {
    await esperarTexto(primeira, /Sistema iniciado/);
    const segunda = ligar(dados);
    assert.equal(await segunda.terminou, 2);
    assert.match(segunda.saida, /já está rodando/);
  } finally {
    primeira.kill('SIGTERM');
    await primeira.terminou;
  }
  // No Windows o SIGTERM mata o processo na hora (sem desligar com calma):
  // a trava fica com um PID morto e precisa ser reconhecida como velha.
  const terceira = ligar(dados);
  await esperarTexto(terceira, /Sistema iniciado/);
  terceira.kill('SIGTERM');
  await terceira.terminou;
  const logs = fs.readdirSync(path.join(dados, 'logs'));
  assert.ok(logs.some((f) => f.endsWith('.log')), 'deveria ter arquivo de log');
});

test('seletor por texto acha botão com o texto dentro de um <span> (caso do "Entrar")', async () => {
  const { chromium } = await import('playwright');
  const { localizar } = await import('../src/motor/localizar.js');
  const b = await chromium.launch();
  try {
    const p = await b.newPage();
    await p.setContent(`<button><div><span> Entrar </span></div></button><button>Entrar agora</button>
      <a>Gerar   relatório</a><button>Diz "oi"</button>`);
    assert.equal(await localizar(p, 'button:text-is("Entrar")').count(), 1, 'exato, ignorando o span e espaços');
    assert.equal(await localizar(p, 'button:text-is("Entrar agora")').count(), 1);
    assert.equal(await localizar(p, 'a:text-is("Gerar relatório")').count(), 1, 'espaços repetidos contam como um');
    assert.equal(await localizar(p, 'button:text-is("Diz \\"oi\\"")').count(), 1, 'aspas escapadas');
    assert.equal(await localizar(p, 'button:text-is("Entra")').count(), 0, 'pedaço do texto não vale');
    assert.equal(await localizar(p, '#nada').count(), 0);
  } finally {
    await b.close();
  }
});

test('relatório explica a falha em português, com passo, causa e foto', async () => {
  const { montarRelatorio, salvarRelatorio } = await import('../src/operacao/relatorio.js');
  const execucao = {
    id: 7, modo: 'teste', status: 'falha', tentativas: 1, iniciada_em: '2026-12-11T12:00:00Z', terminada_em: '2026-12-11T12:00:31Z',
    erro_tipo: 'ELEMENTO_NAO_ENCONTRADO', erro_etapa: 2, erro_mensagem: 'Elemento "button:text-is("Entrar")" não encontrado na página',
  };
  const etapas = [
    { numero: 1, acao: 'abrir_url', resultado: 'ok', detalhe: 'Página aberta', tentativa: 1, iniciada_em: '2026-12-11T12:00:00Z' },
    { numero: 2, acao: 'clicar', seletor: 'button:text-is("Entrar")', resultado: 'erro', detalhe: 'não achou', tentativa: 1, url: 'https://site/#/login', screenshot: 'C:/x/erro.png', iniciada_em: '2026-12-11T12:00:01Z' },
  ];
  const texto = montarRelatorio({ automacao: { nome: 'Gerar relatório' }, execucao, etapas });
  assert.match(texto, /❌ RESULTADO: não deu certo/);
  assert.match(texto, /parou no passo 2 \(Clicar\)/);
  assert.match(texto, /O que fazer/);
  assert.match(texto, /https:\/\/site\/#\/login/);
  assert.match(texto, /C:\/x\/erro\.png/);
  const arquivo = salvarRelatorio({ pastaLogs: path.join(tmp, 'rel'), automacao: { nome: 'X' }, execucao: { ...execucao, status: 'sucesso', erro_tipo: null }, etapas: [] });
  assert.match(fs.readFileSync(arquivo, 'utf8'), /✅ RESULTADO: deu certo/);
});

test('"Clicar duas vezes" dispara o clique duplo; dois "Clicar" separados não', async () => {
  const { chromium } = await import('playwright');
  const { acoes } = await import('../src/motor/acoes.js');
  const { validarAutomacao } = await import('../src/automacoes/esquema.js');
  const b = await chromium.launch();
  try {
    const pagina = await b.newPage();
    await pagina.setContent(`<div id="gerar" style="width:120px;height:120px;background:#036">Gerar relatório</div><p id="r">nada</p>
      <script>document.getElementById('gerar').addEventListener('dblclick', () => { document.getElementById('r').textContent = 'Relatório gerado'; });</script>`);
    const etapa = { acao: 'clicar', seletor: '#gerar' };
    await acoes.clicar({ pagina, etapa, timeout: 5000 });
    await pagina.waitForTimeout(800); // o motor leva tempo entre um passo e outro
    await acoes.clicar({ pagina, etapa, timeout: 5000 });
    assert.equal(await pagina.textContent('#r'), 'nada', 'dois cliques separados não são clique duplo');
    const msg = await acoes.clicar_duas_vezes({ pagina, etapa: { acao: 'clicar_duas_vezes', seletor: '#gerar' }, timeout: 5000 });
    assert.match(msg, /duas vezes/);
    assert.equal(await pagina.textContent('#r'), 'Relatório gerado');
  } finally {
    await b.close();
  }
  const r = validarAutomacao({
    nome: 'x', url: 'https://x.com', agenda: { dias: ['seg'], horarios: ['08:00'] }, sucesso_se: { texto: 'ok' },
    etapas: [{ acao: 'clicar_duas_vezes' }],
  });
  assert.equal(r.ok, false, 'precisa de seletor');
});
