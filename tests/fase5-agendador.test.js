import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { proximaExecucao } from '../src/agendador/calculo.js';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarApp } from '../src/app.js';
import { criarFila } from '../src/fila/fila.js';

// Datas sempre em UTC nos testes. São Paulo = UTC-3 (sem horário de verão).
const utc = (s) => new Date(`${s}Z`);
const agenda = (extra = {}) => ({ dias: ['seg', 'qua'], horarios: ['08:00', '14:30'], fuso: 'America/Sao_Paulo', tolerancia_min: 15, ...extra });

describe('cálculo da próxima execução', () => {
  // 2026-12-14 é segunda-feira.
  test('mesmo dia, horário seguinte', () => {
    assert.deepEqual(proximaExecucao(agenda(), utc('2026-12-14T12:00:00')), utc('2026-12-14T17:30:00')); // 09:00 SP → 14:30 SP
  });
  test('pula para o próximo dia da semana permitido', () => {
    assert.deepEqual(proximaExecucao(agenda(), utc('2026-12-14T18:00:00')), utc('2026-12-16T11:00:00')); // qua 08:00 SP
  });
  test('exatamente no horário → vai para o próximo (não repete o mesmo)', () => {
    assert.deepEqual(proximaExecucao(agenda(), utc('2026-12-14T11:00:00')), utc('2026-12-14T17:30:00'));
  });
  test('fuso importa: 23:30 de domingo em SP já é segunda em UTC', () => {
    const a = agenda({ dias: ['seg'], horarios: ['08:00'] });
    // dom 13/12 23:30 SP = seg 14/12 02:30 UTC → próxima é seg 08:00 SP
    assert.deepEqual(proximaExecucao(a, utc('2026-12-14T02:30:00')), utc('2026-12-14T11:00:00'));
    // Mesma agenda em Lisboa (UTC+0 no inverno)
    assert.deepEqual(proximaExecucao({ ...a, fuso: 'Europe/Lisbon' }, utc('2026-12-14T02:30:00')), utc('2026-12-14T08:00:00'));
  });
  test('respeita data de início', () => {
    const a = agenda({ inicio: '2026-12-20' });
    assert.deepEqual(proximaExecucao(a, utc('2026-12-14T12:00:00')), utc('2026-12-21T11:00:00'));
  });
  test('depois da data de fim → null', () => {
    assert.equal(proximaExecucao(agenda({ fim: '2026-12-14' }), utc('2026-12-14T18:00:00')), null);
  });
  test('último horário do dia de fim ainda vale', () => {
    assert.deepEqual(proximaExecucao(agenda({ fim: '2026-12-14' }), utc('2026-12-14T12:00:00')), utc('2026-12-14T17:30:00'));
  });
});

describe('fila', () => {
  test('roda um por vez, na ordem', async () => {
    const ordem = [];
    let rodandoAoMesmoTempo = 0;
    let maximo = 0;
    const fila = criarFila({
      executar: async (item) => {
        maximo = Math.max(maximo, ++rodandoAoMesmoTempo);
        await new Promise((r) => setTimeout(r, 30));
        ordem.push(item.automacaoId);
        rodandoAoMesmoTempo--;
        return { status: 'sucesso' };
      },
    });
    [1, 2, 3].forEach((id) => fila.adicionar({ automacaoId: id }));
    assert.equal(fila.contem(2), true);
    await fila.aguardarVazia();
    assert.deepEqual(ordem, [1, 2, 3]);
    assert.equal(maximo, 1);
  });

  test('erro num item não trava a fila', async () => {
    const terminados = [];
    const fila = criarFila({
      executar: async (item) => { if (item.automacaoId === 1) throw new Error('boom'); return { status: 'sucesso' }; },
      aoTerminar: (item, r) => terminados.push([item.automacaoId, r.status]),
    });
    fila.adicionar({ automacaoId: 1 });
    fila.adicionar({ automacaoId: 2 });
    await fila.aguardarVazia();
    assert.deepEqual(terminados, [[1, 'falha'], [2, 'sucesso']]);
  });
});

describe('agendador + app (relógio simulado, sem navegador)', () => {
  function montar({ db = abrirBanco(':memory:'), agora = utc('2026-12-14T10:00:00'), duracaoMs = 0 } = {}) {
    const relogio = { agora };
    const rodadas = [];
    const app = criarApp({
      db, pastas: {}, relogio: () => relogio.agora,
      executarItem: async (item, sinal) => {
        rodadas.push(item);
        // marca como sucesso no banco, como o motor faria
        app.execucoes.marcarRodando(item.execucaoId, 1);
        if (duracaoMs) {
          await new Promise((r, rej) => {
            const t = setTimeout(r, duracaoMs);
            sinal.addEventListener('abort', () => { clearTimeout(t); rej(new Error('abortado')); });
          }).catch(() => {});
          if (sinal.aborted) { app.execucoes.terminar(item.execucaoId, { status: 'interrompida' }); return { status: 'interrompida' }; }
        }
        app.execucoes.terminar(item.execucaoId, { status: 'sucesso' });
        return { status: 'sucesso' };
      },
    });
    const a = app.automacoes.criar({
      nome: 'Tarefa', url: 'https://exemplo.com', agenda: agenda(),
      etapas: [{ acao: 'abrir_url' }], sucesso_se: { texto: 'ok' },
    });
    const eventos = [];
    app.eventos.on('*', (tipo) => eventos.push(tipo));
    return { app, a, relogio, rodadas, eventos, db };
  }

  test('desativada não agenda; ao ativar calcula a próxima a partir de agora', () => {
    const { app, a } = montar();
    app.agendador.tick();
    assert.equal(app.automacoes.buscarPorId(a.id).proxima_execucao, null);
    const { proxima } = app.ativar(a.id);
    assert.deepEqual(proxima, utc('2026-12-14T11:00:00')); // seg 08:00 SP
  });

  test('no horário entra na fila e roda; o mesmo horário nunca roda duas vezes', async () => {
    const { app, a, relogio, rodadas } = montar();
    app.ativar(a.id);
    relogio.agora = utc('2026-12-14T11:00:20'); // 20s depois das 08:00
    app.agendador.tick();
    app.agendador.tick(); // tick repetido no mesmo minuto
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 1);
    assert.equal(rodadas[0].horarioPrevisto, '2026-12-14T11:00:00.000Z');
    assert.deepEqual(new Date(app.automacoes.buscarPorId(a.id).proxima_execucao), utc('2026-12-14T17:30:00'));

    // Mesmo que alguém "volte" a próxima para o horário antigo, a reserva única impede duplicar.
    app.automacoes.definirProxima(a.id, utc('2026-12-14T11:00:00'));
    app.agendador.tick();
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 1);
  });

  test('PC desligado: horário dentro da tolerância roda; fora vira "perdida"', async () => {
    const { app, a, relogio, rodadas, eventos } = montar();
    app.ativar(a.id);
    relogio.agora = utc('2026-12-14T11:10:00'); // 10 min atrasado (tolerância 15)
    app.agendador.tick();
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 1);

    relogio.agora = utc('2026-12-16T12:00:00'); // ficou desligado até quarta 09:00 SP
    app.agendador.tick();
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 1, 'nada antigo deveria rodar');
    const perdidas = app.execucoes.porStatus('perdida');
    assert.equal(perdidas.length, 2); // seg 14:30 e qua 08:00
    assert.ok(eventos.includes('perdida'));
    assert.deepEqual(new Date(app.automacoes.buscarPorId(a.id).proxima_execucao), utc('2026-12-16T17:30:00'));
  });

  test('pausada não roda; reativar não dispara horários antigos', async () => {
    const { app, a, relogio, rodadas } = montar();
    app.ativar(a.id);
    app.pausar(a.id);
    relogio.agora = utc('2026-12-14T11:05:00');
    app.agendador.tick();
    app.ativar(a.id);
    app.agendador.tick();
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 0);
    assert.deepEqual(new Date(app.automacoes.buscarPorId(a.id).proxima_execucao), utc('2026-12-14T17:30:00'));
  });

  test('executar agora: entra na fila; não aceita a mesma automação duas vezes', async () => {
    const { app, a, rodadas } = montar({ duracaoMs: 100 });
    const r1 = app.executarAgora(a.id, 'teste');
    const r2 = app.executarAgora(a.id, 'manual');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, false);
    await app.fila.aguardarVazia();
    assert.equal(rodadas.length, 1);
    assert.equal(rodadas[0].modo, 'teste');
  });

  test('reinício: "rodando" vira interrompida (não reexecuta); "na_fila" no prazo volta para a fila', async () => {
    const db = abrirBanco(':memory:');
    const primeiro = montar({ db });
    const { a } = primeiro;
    const rodando = primeiro.app.execucoes.reservar({ automacaoId: a.id, versao: 1, modo: 'manual' });
    primeiro.app.execucoes.marcarRodando(rodando, 1);
    const naFila = primeiro.app.execucoes.reservar({ automacaoId: a.id, versao: 1, modo: 'agendada', horarioPrevisto: '2026-12-14T09:55:00.000Z' });
    const velha = primeiro.app.execucoes.reservar({ automacaoId: a.id, versao: 1, modo: 'agendada', horarioPrevisto: '2026-12-13T09:00:00.000Z' });

    // "Liga o PC de novo": novo app no mesmo banco, às 10:00 UTC.
    const relogio = { agora: utc('2026-12-14T10:00:00') };
    const rodadas = [];
    const { criarApp: novoApp } = await import('../src/app.js');
    const app2 = novoApp({
      db, pastas: {}, relogio: () => relogio.agora,
      executarItem: async (item) => { rodadas.push(item.execucaoId); app2.execucoes.terminar(item.execucaoId, { status: 'sucesso' }); return { status: 'sucesso' }; },
    });
    app2.iniciar();
    await app2.fila.aguardarVazia();
    await app2.parar();
    assert.equal(app2.execucoes.buscar(rodando).status, 'interrompida');
    assert.deepEqual(rodadas, [naFila]);
    assert.equal(app2.execucoes.buscar(velha).status, 'perdida');
  });

  test('pausar cancela o que está na fila; interromper para o que está rodando', async () => {
    const { app, a } = montar({ duracaoMs: 5000 });
    const b = app.automacoes.criar({ nome: 'Outra', url: 'https://x.com', agenda: agenda(), etapas: [{ acao: 'abrir_url' }], sucesso_se: { texto: 'ok' } });
    const r1 = app.executarAgora(a.id);
    const r2 = app.executarAgora(b.id);
    await new Promise((r) => setTimeout(r, 50));
    app.pausar(b.id);
    assert.equal(app.execucoes.buscar(r2.execucaoId).status, 'interrompida');
    assert.equal(app.interromper('teste'), true);
    await app.fila.aguardarVazia();
    assert.equal(app.execucoes.buscar(r1.execucaoId).status, 'interrompida');
  });

  test('status() reúne próxima, última e taxa de sucesso', async () => {
    const { app, a } = montar();
    app.ativar(a.id);
    app.executarAgora(a.id);
    await app.fila.aguardarVazia();
    const s = app.status().automacoes[0];
    assert.equal(s.ultima.status, 'sucesso');
    assert.equal(s.estatisticas.taxa, 1);
    assert.ok(s.proxima);
  });
});
