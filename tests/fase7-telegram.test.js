// Testa o bot SEM internet: as mensagens "chegam" via bot.handleUpdate e
// tudo que o bot tentaria mandar ao Telegram é capturado numa lista.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { abrirBanco } from '../src/banco/conexao.js';
import { criarApp } from '../src/app.js';
import { criarBot } from '../src/telegram/bot.js';
import { paraYaml } from '../src/automacoes/yaml.js';

const ADMIN = 111;
const LEITOR = 222;
const ESTRANHO = 999;
const botInfo = {
  id: 1, is_bot: true, first_name: 'Bot', username: 'teste_bot', can_join_groups: false,
  can_read_all_group_messages: false, supports_inline_queries: false, can_connect_to_business: false, has_main_web_app: false,
};

let app; let bot; let enviados; let logs; let arquivoParaBaixar; let sessaoChamadas; let updateId = 0;

function base(nome = 'Minha tarefa') {
  return {
    nome, url: 'https://exemplo.com', agenda: { dias: ['seg'], horarios: ['08:00'] },
    login: { logado_se: { elemento: '#eu' } },
    etapas: [{ acao: 'abrir_url' }], sucesso_se: { texto: 'ok' },
  };
}

beforeEach(async () => {
  const db = abrirBanco(':memory:');
  app = criarApp({
    db, pastas: {},
    executarItem: async (it) => { app.execucoes.marcarRodando(it.execucaoId, 1); app.execucoes.terminar(it.execucaoId, { status: 'sucesso' }); return { status: 'sucesso' }; },
  });
  app.automacoes.criar(base());
  enviados = []; logs = []; sessaoChamadas = [];
  bot = criarBot({
    token: '1:x', app, pastas: {}, admins: [String(ADMIN)], leitores: [String(LEITOR)], botInfo,
    log: (m) => logs.push(m),
    baixarArquivo: async () => arquivoParaBaixar,
    sessao: {
      fazerLogin: async ({ automacao }) => { sessaoChamadas.push(['login', automacao.nome]); return { ok: true }; },
      verificarSessao: async ({ automacao }) => { sessaoChamadas.push(['sessao', automacao.nome]); return { estado: 'logado', detalhe: 'ok' }; },
    },
  });
  // Intercepta TODAS as chamadas à API do Telegram.
  bot.api.config.use(async (_prev, method, payload) => {
    enviados.push({ method, payload });
    if (method === 'getFile') return { ok: true, result: { file_id: 'f', file_unique_id: 'u', file_path: 'x.yaml' } };
    return { ok: true, result: { message_id: 1, date: 0, chat: { id: payload.chat_id ?? 0, type: 'private' } } };
  });
  await bot.init();
});

const chat = (de) => ({ id: de, type: 'private', first_name: 'X' });
const usuario = (de) => ({ id: de, is_bot: false, first_name: 'X' });

async function texto(t, de = ADMIN) {
  const entidades = t.startsWith('/') ? [{ type: 'bot_command', offset: 0, length: t.split(' ')[0].length }] : undefined;
  await bot.handleUpdate({ update_id: ++updateId, message: { message_id: updateId, date: 0, chat: chat(de), from: usuario(de), text: t, entities: entidades } });
  await new Promise((r) => setTimeout(r, 5));
}
async function botao(dados, de = ADMIN) {
  await bot.handleUpdate({
    update_id: ++updateId,
    callback_query: { id: String(updateId), from: usuario(de), chat_instance: 'c', data: dados, message: { message_id: 1, date: 0, chat: chat(de), text: '...' } },
  });
  await new Promise((r) => setTimeout(r, 5));
}
async function documento(nome, de = ADMIN) {
  await bot.handleUpdate({ update_id: ++updateId, message: { message_id: updateId, date: 0, chat: chat(de), from: usuario(de), document: { file_id: 'f', file_unique_id: 'u', file_name: nome, file_size: 100 } } });
  await new Promise((r) => setTimeout(r, 5));
}

const respostas = () => enviados.filter((e) => ['sendMessage', 'editMessageText'].includes(e.method));
const ultima = () => respostas().at(-1)?.payload;
const botoesDe = (payload) => payload.reply_markup?.inline_keyboard.flat().map((b) => b.callback_data) ?? [];

describe('acesso', () => {
  test('estranho recebe silêncio e fica no log', async () => {
    await texto('/status', ESTRANHO);
    assert.equal(enviados.length, 0);
    assert.match(logs.join('\n'), /NEGADO.*999/);
  });

  test('leitor consulta, mas não executa', async () => {
    await texto('/status', LEITOR);
    assert.match(ultima().text, /Status do sistema/);
    await texto('/executar 1', LEITOR);
    assert.match(ultima().text, /só tem permissão de consulta/);
    await botao('ok:executar:1', LEITOR);
    assert.equal(app.execucoes.ultimas().length, 0);
  });

  test('não responde em grupo, nem para admin', async () => {
    await bot.handleUpdate({ update_id: ++updateId, message: { message_id: 1, date: 0, chat: { id: -5, type: 'group', title: 'g' }, from: usuario(ADMIN), text: '/status', entities: [{ type: 'bot_command', offset: 0, length: 7 }] } });
    assert.equal(enviados.length, 0);
  });
});

describe('consultas', () => {
  test('/ajuda, /listar, /historico', async () => {
    await texto('/ajuda');
    assert.match(ultima().text, /Comandos/);
    await texto('/listar');
    assert.match(ultima().text, /#1 Minha tarefa/);
    await texto('/historico');
    assert.match(ultima().text, /Nenhuma execução/);
  });
});

describe('ações com confirmação', () => {
  test('/executar com nome → pergunta → Sim → roda', async () => {
    await texto('/executar minha tarefa');
    assert.match(ultima().text, /Executar <b>Minha tarefa<\/b> agora\?/);
    assert.deepEqual(botoesDe(ultima()), ['ok:executar:1', 'nao']);
    assert.equal(app.execucoes.ultimas().length, 0, 'não pode rodar antes do Sim');
    await botao('ok:executar:1');
    await app.fila.aguardarVazia();
    assert.equal(app.execucoes.ultimas()[0].status, 'sucesso');
  });

  test('/pausar sem nome mostra botões só das ativas; Não cancela', async () => {
    await texto('/pausar');
    assert.match(ultima().text, /Nenhuma automação disponível/);
    app.ativar(1);
    await texto('/pausar');
    assert.deepEqual(botoesDe(ultima()), ['esc:pausar:1', 'nao']);
    await botao('esc:pausar:1');
    assert.match(ultima().text, /Pausar/);
    await botao('nao');
    assert.equal(ultima().text, 'Cancelado.');
    assert.equal(app.automacoes.buscarPorId(1).status, 'ativa');
  });

  test('/ativar mostra a próxima execução antes de confirmar', async () => {
    await texto('/ativar 1');
    assert.match(ultima().text, /Próxima execução seria/);
    await botao('ok:ativar:1');
    assert.equal(app.automacoes.buscarPorId(1).status, 'ativa');
    assert.match(ultima().text, /ativa\. Próxima/);
  });

  test('nome inexistente', async () => {
    await texto('/executar nada disso');
    assert.match(ultima().text, /não encontrada/);
  });

  test('/login e /sessao usam o serviço de sessão', async () => {
    await texto('/login 1');
    await botao('ok:login:1');
    await texto('/sessao 1');
    assert.deepEqual(sessaoChamadas, [['login', 'Minha tarefa'], ['sessao', 'Minha tarefa']]);
  });

  test('/desfazer volta a versão anterior', async () => {
    app.automacoes.atualizar(1, { ...base(), url: 'https://novo.com' });
    await texto('/desfazer 1');
    await botao('ok:desfazer:1');
    assert.equal(app.automacoes.buscarPorId(1).config.url, 'https://exemplo.com');
  });
});

describe('edição por conversa', () => {
  test('horários: pergunta, valida, mostra antes/depois e salva só com Sim', async () => {
    await texto('/editar 1');
    assert.ok(botoesDe(ultima()).includes('campo:1:horarios'));
    await botao('campo:1:horarios');
    assert.match(ultima().text, /Atual: <code>08:00<\/code>/);

    await texto('25:00');
    assert.match(ultima().text, /Valor inválido/);

    await texto('07:30, 18:00');
    assert.match(ultima().text, /Antes: <code>08:00<\/code>\nDepois: <code>07:30, 18:00<\/code>/);
    assert.equal(app.automacoes.buscarPorId(1).versao, 1, 'ainda não salvou');
    const [salvar] = botoesDe(ultima());
    await botao(salvar);
    const a = app.automacoes.buscarPorId(1);
    assert.deepEqual(a.config.agenda.horarios, ['07:30', '18:00']);
    assert.equal(a.versao, 2);
    assert.equal(app.automacoes.versoes(1)[0].origem, 'telegram');

    await botao(salvar); // clique repetido no mesmo botão
    assert.match(ultima().text, /expirou/);
    assert.equal(app.automacoes.buscarPorId(1).versao, 2);
  });

  test('dias aceita "uteis"', async () => {
    await botao('campo:1:dias');
    await texto('uteis');
    await botao(botoesDe(ultima())[0]);
    assert.deepEqual(app.automacoes.buscarPorId(1).config.agenda.dias, ['seg', 'ter', 'qua', 'qui', 'sex']);
  });
});

describe('arquivos YAML', () => {
  test('/exportar manda o arquivo', async () => {
    await texto('/exportar 1');
    assert.ok(enviados.some((e) => e.method === 'sendDocument'));
  });

  test('importar: cria nova (desativada) só depois do Sim', async () => {
    arquivoParaBaixar = paraYaml(base('Nova pelo celular'));
    await documento('nova.yaml');
    assert.match(ultima().text, /Criar nova automação <b>Nova pelo celular<\/b>/);
    assert.equal(app.automacoes.buscarPorNome('Nova pelo celular'), null);
    await botao(botoesDe(ultima())[0]);
    const a = app.automacoes.buscarPorNome('Nova pelo celular');
    assert.equal(a.status, 'desativada');
  });

  test('importar: arquivo inválido mostra os erros e não salva', async () => {
    arquivoParaBaixar = 'nome: X\nurl: semhttp\n';
    await documento('x.yaml');
    assert.match(ultima().text, /Arquivo inválido/);
    assert.match(ultima().text, /url/);
  });

  test('importar: leitor não pode', async () => {
    arquivoParaBaixar = paraYaml(base('Y'));
    await documento('y.yaml', LEITOR);
    assert.match(ultima().text, /só tem permissão/);
  });
});

describe('/parar', () => {
  test('sem nada rodando', async () => {
    await texto('/parar');
    assert.match(ultima().text, /Nada está rodando/);
  });
});
