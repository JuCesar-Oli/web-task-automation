import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarRepositorioAutomacoes } from '../src/banco/automacoes.js';
import { criarRepositorioExecucoes } from '../src/banco/execucoes.js';
import { executarAutomacao } from '../src/motor/executor.js';
import { iniciarServidorTeste } from './servidor-teste.js';

let site;
let tmp;
before(async () => {
  site = await iniciarServidorTeste();
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'automacao-teste-'));
});
after(async () => {
  await site.fechar();
  // No Windows o Chromium pode segurar arquivos por um instante depois de fechar.
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch { /* pasta temporária, o sistema limpa depois */ }
});

let contador = 0;
// Monta banco em memória + automação e executa. Cada chamada usa um perfil novo,
// a não ser que "perfil" seja informado (para testar sessão persistente).
async function rodar(parcial, { perfil } = {}) {
  const db = abrirBanco(':memory:');
  const automacoes = criarRepositorioAutomacoes(db);
  const execucoes = criarRepositorioExecucoes(db);
  const automacao = automacoes.criar({
    nome: `t${++contador}`,
    agenda: { dias: ['seg'], horarios: ['08:00'] },
    limites: { timeout_etapa_ms: 3000, tentativas: 1 },
    navegador: { visivel: false },
    ...parcial,
  });
  const pastas = {
    perfil: perfil ?? path.join(tmp, `perfil${contador}`),
    screenshots: path.join(tmp, 'shots'),
  };
  const r = await executarAutomacao({ automacao, execucoes, pastas });
  return { ...r, etapas: execucoes.etapas(r.execucaoId), execucao: execucoes.buscar(r.execucaoId) };
}

const fluxoCompleto = () => [
  { acao: 'abrir_url' },
  { acao: 'aguardar_elemento', seletor: '#botao-inicial' },
  { acao: 'clicar', seletor: '#botao-inicial', confirmar_com: { elemento: '#confirmar' } },
  { acao: 'clicar', seletor: '#confirmar', perigosa: true, ja_concluido_se: { texto: 'Operação realizada' } },
  { acao: 'verificar_texto', texto: 'Operação realizada' },
];

describe('motor', { concurrency: false }, () => {
  test('passo opcional que não existe é pulado e o fluxo continua', async () => {
    const etapas = fluxoCompleto();
    etapas.splice(1, 0, { acao: 'clicar', seletor: 'button:text-is("Entrar")', opcional: true }); // não existe nessa página
    const r = await rodar({ url: `${site.base}/fluxo`, etapas, sucesso_se: { texto: 'Operação realizada' },
      limites: { timeout_etapa_ms: 3000, tentativas: 1, espera_passo_opcional_ms: 800 } });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.etapas[1].resultado, 'pulada');
    assert.match(r.etapas[1].detalhe, /Pulado/);
  });

  test('opção geral: todos os passos ausentes são pulados, mas o sucesso final ainda é exigido', async () => {
    const r = await rodar({
      url: `${site.base}/fluxo`, sucesso_se: { texto: 'Operação realizada' },
      limites: { timeout_etapa_ms: 3000, tentativas: 1, pular_se_nao_encontrar: true, espera_passo_opcional_ms: 600 },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#nao-existe-1' }, { acao: 'clicar', seletor: '#nao-existe-2' }],
    });
    assert.deepEqual(r.etapas.slice(1, 3).map((e) => e.resultado), ['pulada', 'pulada']);
    assert.equal(r.status, 'falha', 'pular passos não pode virar sucesso falso');
    assert.equal(r.erro.tipo, 'VERIFICACAO_FALHOU');
  });

  test('olhar à frente: se o elemento do próximo passo já está na tela, pula direto para ele', async () => {
    // Em /fluxo, "#confirmar" só aparece depois de clicar em "#botao-inicial".
    // O passo 2 (#ja-logado) não existe; o 3 (#botao-inicial) existe → pula o 2 sem esperar.
    const inicio = Date.now();
    const r = await rodar({
      url: `${site.base}/fluxo`, sucesso_se: { elemento: '#confirmar' },
      limites: { timeout_etapa_ms: 3000, tentativas: 1, pular_se_nao_encontrar: true, espera_passo_opcional_ms: 5000 },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#ja-logado' }, { acao: 'clicar', seletor: '#botao-inicial' }],
    });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.etapas[1].resultado, 'pulada');
    assert.match(r.etapas[1].detalhe, /passo 3 está/);
    assert.ok(Date.now() - inicio < 15000);
  });

  test('site lento depois do login: passos opcionais esperam a página carregar em vez de pular', async () => {
    const r = await rodar({
      url: `${site.base}/lento`, sucesso_se: { texto: 'Relatório gerado' },
      limites: { timeout_etapa_ms: 6000, tentativas: 1, pular_se_nao_encontrar: true },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: 'button:text-is("Entrar")' },
        { acao: 'clicar', seletor: '#menu-relatorios' }, { acao: 'clicar', seletor: '#gerar' }],
    });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.deepEqual(r.etapas.map((e) => e.resultado), ['ok', 'ok', 'ok', 'ok', 'ok']);
  });

  test('no máximo 2 passos pulados seguidos; o terceiro ausente é falha', async () => {
    const r = await rodar({
      url: `${site.base}/fluxo`, sucesso_se: { texto: 'x' },
      limites: { timeout_etapa_ms: 3000, tentativas: 1, pular_se_nao_encontrar: true, espera_passo_opcional_ms: 500 },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#a1' }, { acao: 'clicar', seletor: '#a2' }, { acao: 'clicar', seletor: '#a3' }],
    });
    assert.equal(r.status, 'falha');
    assert.deepEqual(r.etapas.slice(1).map((e) => e.resultado), ['pulada', 'pulada', 'erro']);
  });

  test('botão que fica desabilitado num passo opcional é pulado (não recomeça do zero)', async () => {
    const r = await rodar({
      url: `${site.base}/desabilitado`, sucesso_se: { texto: 'x' },
      limites: { timeout_etapa_ms: 3000, tentativas: 1, pular_se_nao_encontrar: true, espera_passo_opcional_ms: 600 },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: 'button' }],
    });
    assert.equal(r.etapas[1].resultado, 'pulada');
    assert.equal(r.erro.tipo, 'VERIFICACAO_FALHOU');
  });

  test('passo marcado como NÃO opcional falha mesmo com a opção geral ligada', async () => {
    const r = await rodar({
      url: `${site.base}/fluxo`, sucesso_se: { texto: 'x' },
      limites: { timeout_etapa_ms: 1000, tentativas: 1, pular_se_nao_encontrar: true },
      etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#nao-existe', opcional: false }],
    });
    assert.equal(r.erro.tipo, 'ELEMENTO_NAO_ENCONTRADO');
  });

  test('fluxo completo: espera elemento lento e botão desabilitado, confirma sucesso', async () => {
    const r = await rodar({ url: `${site.base}/fluxo`, etapas: fluxoCompleto(), sucesso_se: { texto: 'Operação realizada' } });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.execucao.status, 'sucesso');
    assert.deepEqual(r.etapas.map((e) => e.resultado), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok']);
    const final = r.etapas.at(-1);
    assert.equal(final.acao, 'verificacao_final');
    assert.ok(fs.existsSync(final.screenshot), 'screenshot final deveria existir');
    assert.match(r.etapas[2].detalhe, /confirmado/);
  });

  test('etapa perigosa já concluída é pulada (não clica duas vezes)', async () => {
    const etapas = [
      { acao: 'abrir_url' },
      { acao: 'clicar', seletor: '#confirmar', perigosa: true, ja_concluido_se: { texto: 'Operação realizada' } },
    ];
    const r = await rodar({ url: `${site.base}/fluxo?feito=1`, etapas, sucesso_se: { texto: 'Operação realizada' } });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.equal(r.etapas[1].resultado, 'pulada');
  });

  test('preencher e selecionar', async () => {
    const etapas = [
      { acao: 'abrir_url' },
      { acao: 'preencher', seletor: '#nome', valor: 'Maria' },
      { acao: 'selecionar', seletor: '#cor', valor: 'Vermelho' },
    ];
    const r = await rodar({ url: `${site.base}/fluxo`, etapas, sucesso_se: { elemento: '#nome' } });
    assert.equal(r.status, 'sucesso', r.erro?.message);
    assert.match(r.etapas[1].detalhe, /5 caracteres/);
    assert.doesNotMatch(r.etapas[1].detalhe, /Maria/); // valor não vai para o log
    assert.match(r.etapas[2].detalhe, /vm/);
  });

  test('elemento inexistente: para, registra o tipo e tira screenshot', async () => {
    const etapas = [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#nao-existe' }];
    const r = await rodar({ url: `${site.base}/fluxo`, etapas, sucesso_se: { texto: 'x' } });
    assert.equal(r.status, 'falha');
    assert.equal(r.erro.tipo, 'ELEMENTO_NAO_ENCONTRADO');
    assert.equal(r.execucao.erro_etapa, 2);
    assert.ok(fs.existsSync(r.etapas.at(-1).screenshot));
  });

  test('seletor ambíguo: recusa clicar', async () => {
    const r = await rodar({ url: `${site.base}/ambiguo`, etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '.btn' }], sucesso_se: { texto: 'x' } });
    assert.equal(r.erro.tipo, 'ELEMENTO_AMBIGUO');
    assert.match(r.erro.message, /2 elementos/);
  });

  test('botão sempre desabilitado', async () => {
    const r = await rodar({ url: `${site.base}/desabilitado`, etapas: [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#botao', timeout_ms: 1500 }], sucesso_se: { texto: 'x' } });
    assert.equal(r.erro.tipo, 'ELEMENTO_DESABILITADO');
  });

  test('clicou mas o resultado não veio: não conta como sucesso', async () => {
    const etapas = [{ acao: 'abrir_url' }, { acao: 'clicar', seletor: '#botao', confirmar_com: { texto: 'Pronto' }, timeout_ms: 1500 }];
    const r = await rodar({ url: `${site.base}/sem-efeito`, etapas, sucesso_se: { texto: 'Pronto' } });
    assert.equal(r.erro.tipo, 'VERIFICACAO_FALHOU');
  });

  test('servidor com erro 500', async () => {
    const r = await rodar({ url: `${site.base}/erro500`, etapas: [{ acao: 'abrir_url' }], sucesso_se: { texto: 'x' } });
    assert.equal(r.erro.tipo, 'SITE_FORA');
  });

  test('sessão: detecta deslogado, e após login manual o perfil lembra a sessão', async () => {
    const perfil = path.join(tmp, 'perfil-sessao');
    const config = {
      url: `${site.base}/protegida`,
      login: { deslogado_se: { url_contem: '/login' }, logado_se: { elemento: '#menu-usuario' } },
      etapas: [
        { acao: 'abrir_url' },
        { acao: 'verificar_login' },
        { acao: 'clicar', seletor: '#acao', confirmar_com: { texto: 'Feito' } },
      ],
      sucesso_se: { texto: 'Feito' },
    };
    const antes = await rodar(config, { perfil });
    assert.equal(antes.erro?.tipo, 'SESSAO_EXPIRADA');

    // Simula o "login manual": uma execução que só visita /entrar (grava o cookie no perfil).
    await rodar({ url: `${site.base}/entrar`, etapas: [{ acao: 'abrir_url' }], sucesso_se: { elemento: '#menu-usuario' } }, { perfil });

    const depois = await rodar(config, { perfil });
    assert.equal(depois.status, 'sucesso', depois.erro?.message);
  });
});
