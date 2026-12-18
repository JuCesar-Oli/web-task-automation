import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarApp } from '../src/app.js';
import { criarNotificador } from '../src/notificacoes/notificador.js';
import { ligarNotificacoes } from '../src/notificacoes/ligar.js';
import * as m from '../src/notificacoes/mensagens.js';
import { carregarAmbiente } from '../src/config/ambiente.js';

const automacao = {
  id: 1, nome: 'Minha tarefa diária',
  config: { agenda: { fuso: 'America/Sao_Paulo' } },
};
const item = { modo: 'agendada', horarioPrevisto: '2026-12-14T11:00:00.000Z', execucaoId: 1 }; // 08:00 SP

describe('textos', () => {
  test('sucesso no formato pedido', () => {
    const t = m.msgTerminada({ automacao, item, resultado: { status: 'sucesso', duracaoMs: 32_000, tentativas: 1 } });
    assert.equal(t, '✅ <b>AUTOMAÇÃO CONCLUÍDA</b>\n\nNome: Minha tarefa diária\nHorário: 08:00\nDuração: 32 segundos\nResultado: Sucesso');
  });

  test('falha com etapa, motivo simples e tentativas', () => {
    const t = m.msgTerminada({ automacao, item, resultado: {
      status: 'falha', tentativas: 3, erro: { tipo: 'ELEMENTO_NAO_ENCONTRADO', etapa: 3, message: 'Elemento "#x" não encontrado' },
    } });
    assert.match(t, /❌ <b>FALHA NA AUTOMAÇÃO<\/b>/);
    assert.match(t, /Etapa: 3/);
    assert.match(t, /Motivo: Elemento não encontrado/);
    assert.match(t, /Tentativas: 3/);
  });

  test('sessão expirada e pausa automática avisam o que fazer', () => {
    const sessao = m.msgTerminada({ automacao, item, resultado: { status: 'falha', erro: { tipo: 'SESSAO_EXPIRADA', etapa: 2 }, novoStatus: 'aguardando_login' } });
    assert.match(sessao, /SESSÃO EXPIRADA/);
    assert.match(sessao, /aguardando login/);
    const pausa = m.msgTerminada({ automacao, item, resultado: { status: 'falha', erro: { tipo: 'TIMEOUT' }, novoStatus: 'pausada', motivoPausa: '3 execuções seguidas com falha' } });
    assert.match(pausa, /pausada automaticamente/);
  });

  test('escapa HTML vindo de fora (nome ou erro com < >)', () => {
    const t = m.msgTerminada({ automacao: { ...automacao, nome: '<script>' }, item, resultado: { status: 'falha', erro: { tipo: 'X', message: 'a<b' } } });
    assert.match(t, /&lt;script&gt;/);
    assert.match(t, /a&lt;b/);
  });

  test('duração em minutos', () => {
    assert.match(m.msgTerminada({ automacao, item, resultado: { status: 'sucesso', duracaoMs: 125_000 } }), /2 min 5 s/);
  });
});

describe('caixa de saída', () => {
  test('falhou → guarda e reenvia depois; mantém a ordem', async () => {
    const db = abrirBanco(':memory:');
    const relogio = { agora: new Date('2026-12-14T12:00:00Z') };
    const enviados = [];
    let internet = false;
    const n = criarNotificador({
      db, destinos: ['111'], relogio: () => relogio.agora,
      enviar: async (msg) => { if (!internet) throw new Error('sem internet'); enviados.push(msg.texto); },
    });
    await n.avisar('primeira');
    await n.avisar('segunda');
    assert.equal(n.pendentes(), 2);
    assert.equal(enviados.length, 0);

    internet = true;
    await n.processar(); // ainda dentro da espera → não tenta
    assert.equal(enviados.length, 0);
    relogio.agora = new Date('2026-12-14T12:01:00Z');
    await n.processar();
    assert.deepEqual(enviados, ['primeira', 'segunda']);
    assert.equal(n.pendentes(), 0);
  });

  test('sobrevive a reinício (pendentes ficam no banco)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notif-'));
    const arquivo = path.join(dir, 'b.sqlite');
    const db1 = abrirBanco(arquivo);
    const n1 = criarNotificador({ db: db1, destinos: ['1'], enviar: async () => { throw new Error('fora'); } });
    await n1.avisar('importante');
    db1.close();

    const db2 = abrirBanco(arquivo);
    const recebidos = [];
    const n2 = criarNotificador({
      db: db2, destinos: ['1'], relogio: () => new Date(Date.now() + 60_000),
      enviar: async (msg) => recebidos.push(msg.texto),
    });
    await n2.processar();
    assert.deepEqual(recebidos, ['importante']);
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('erro permanente descarta (não fica tentando para sempre)', async () => {
    const db = abrirBanco(':memory:');
    const n = criarNotificador({ db, destinos: ['1'], enviar: async () => { throw Object.assign(new Error('chat not found'), { permanente: true }); } });
    await n.avisar('x');
    assert.equal(n.pendentes(), 0);
  });

  test('um aviso por destino', async () => {
    const db = abrirBanco(':memory:');
    const para = [];
    const n = criarNotificador({ db, destinos: ['1', '2'], enviar: async (msg) => para.push(msg.destino) });
    await n.avisar('oi');
    assert.deepEqual(para, ['1', '2']);
  });
});

describe('eventos do sistema viram mensagens', () => {
  async function montar(nivel, resultado) {
    const db = abrirBanco(':memory:');
    const app = criarApp({ db, pastas: {}, executarItem: async (it) => { app.execucoes.marcarRodando(it.execucaoId, 1); app.execucoes.terminar(it.execucaoId, { status: resultado.status }); return resultado; } });
    const a = app.automacoes.criar({ nome: 'Tarefa', url: 'https://x.com', agenda: { dias: ['seg'], horarios: ['08:00'] }, etapas: [{ acao: 'abrir_url' }], sucesso_se: { texto: 'ok' } });
    const enviados = [];
    const n = criarNotificador({ db, destinos: ['1'], enviar: async (msg) => enviados.push(msg) });
    ligarNotificacoes(app, n, { nivel });
    app.executarAgora(a.id);
    await app.fila.aguardarVazia();
    await new Promise((r) => setTimeout(r, 20));
    return enviados.map((e) => e.texto);
  }

  test('nível "tudo": início e conclusão', async () => {
    const textos = await montar('tudo', { status: 'sucesso', duracaoMs: 1000 });
    assert.equal(textos.length, 2);
    assert.match(textos[0], /INICIADA/);
    assert.match(textos[1], /CONCLUÍDA/);
  });

  test('nível "importante": sucesso fica quieto, falha avisa', async () => {
    assert.deepEqual(await montar('importante', { status: 'sucesso' }), []);
    const falha = await montar('importante', { status: 'falha', erro: { tipo: 'TIMEOUT', etapa: 2 } });
    assert.equal(falha.length, 1);
    assert.match(falha[0], /FALHA/);
  });
});

describe('.env', () => {
  test('lê token e IDs; recusa ID inválido', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'env-'));
    const arq = path.join(dir, '.env');
    const antes = { ...process.env };
    try {
      fs.writeFileSync(arq, 'TELEGRAM_TOKEN=abc\nTELEGRAM_ADMINS=123, 456\n');
      delete process.env.TELEGRAM_TOKEN; delete process.env.TELEGRAM_ADMINS;
      const amb = carregarAmbiente(arq);
      assert.equal(amb.telegramToken, 'abc');
      assert.deepEqual(amb.telegramAdmins, ['123', '456']);
      process.env.TELEGRAM_ADMINS = '@fulano';
      assert.throws(() => carregarAmbiente(path.join(dir, 'nao-existe')), /ID inválido/);
    } finally {
      process.env = antes;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
