// Servidor do painel web (Fastify). Serve a tela (pasta public) e a API JSON.
// Segurança:
//  - escuta só em 127.0.0.1 por padrão (o próprio PC). Para acessar de longe, use Tailscale;
//  - senha (hash scrypt no .env) + cookie de sessão HttpOnly/SameSite=Strict;
//  - toda requisição que muda algo exige o cabeçalho X-Painel (bloqueia formulários de outros sites);
//  - arquivos (screenshots) só de dentro da pasta de screenshots.
import { localizar } from '../motor/localizar.js';
import { montarRelatorio } from '../operacao/relatorio.js';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { ErroValidacao } from '../banco/automacoes.js';
import { validarAutomacao } from '../automacoes/esquema.js';
import { lerYaml, paraYaml } from '../automacoes/yaml.js';
import { proximaExecucao } from '../agendador/calculo.js';
import { abrirNavegador } from '../navegador/navegador.js';
import { verificarSessao, fazerLogin } from '../servicos/sessao.js';
import { conferirSenha, criarSessoes, lerCookie } from './seguranca.js';

const PASTA_PUBLICA = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const COOKIE = 'painel_sessao';

export async function criarServidorWeb({
  app, pastas, gravador, senhaHash, log = () => {}, abrir = abrirNavegador,
  sessao = { verificarSessao, fazerLogin },
}) {
  const { automacoes, execucoes } = app;
  const web = Fastify({ logger: false, bodyLimit: 1024 * 1024 });
  const sessoes = criarSessoes();
  const publicas = new Set(['/api/entrar', '/api/eu']);

  await web.register(fastifyStatic, { root: PASTA_PUBLICA });

  // ---------- Autenticação e proteção ----------
  web.addHook('onRequest', async (req, reply) => {
    const rota = req.url.split('?')[0];
    if (!rota.startsWith('/api/')) return;
    if (req.method !== 'GET' && req.headers['x-painel'] !== '1') {
      return reply.code(403).send({ erro: 'Requisição recusada' });
    }
    if (senhaHash && !publicas.has(rota) && !sessoes.valida(lerCookie(req.headers.cookie, COOKIE))) {
      return reply.code(401).send({ erro: 'Entre com a senha' });
    }
    return undefined;
  });

  web.setErrorHandler((erro, _req, reply) => {
    if (erro instanceof ErroValidacao) return reply.code(400).send({ erros: erro.erros, problemas: erro.problemas });
    if (/UNIQUE/.test(erro.message)) return reply.code(400).send({ erros: ['Já existe uma automação com esse nome'], problemas: [{ caminho: 'nome', mensagem: 'Nome já usado' }] });
    if (erro.statusCode && erro.statusCode < 500) return reply.code(erro.statusCode).send({ erro: erro.message });
    log(`Painel: erro ${erro.message}`);
    return reply.code(500).send({ erro: erro.message });
  });

  const falha = (codigo, msg) => Object.assign(new Error(msg), { statusCode: codigo });
  const exigir = (id) => {
    const a = automacoes.buscarPorId(Number(id));
    if (!a) throw falha(404, 'Automação não encontrada');
    return a;
  };

  web.get('/api/eu', async (req) => ({
    precisaSenha: Boolean(senhaHash),
    logado: !senhaHash || sessoes.valida(lerCookie(req.headers.cookie, COOKIE)),
  }));

  web.post('/api/entrar', async (req, reply) => {
    if (!senhaHash) return { ok: true };
    if (sessoes.bloqueado()) throw falha(429, 'Muitas tentativas erradas. Espere alguns minutos.');
    if (!conferirSenha(req.body?.senha, senhaHash)) {
      sessoes.registrarErro();
      log(`Painel: senha errada (de ${req.ip})`);
      throw falha(401, 'Senha incorreta');
    }
    reply.header('set-cookie', `${COOKIE}=${sessoes.criar()}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
    return { ok: true };
  });

  web.post('/api/sair', async (req, reply) => {
    sessoes.encerrar(lerCookie(req.headers.cookie, COOKIE));
    reply.header('set-cookie', `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
    return { ok: true };
  });

  // ---------- Consultas ----------
  web.get('/api/status', async () => ({ ...app.status(), gravacao: gravador ? { ativa: gravador.ativo(), modo: gravador.modo() } : null }));

  web.get('/api/automacoes/:id', async (req) => {
    const a = exigir(req.params.id);
    return { ...a, versoes: automacoes.versoes(a.id).map(({ versao, origem, criada_em }) => ({ versao, origem, criada_em })) };
  });

  web.get('/api/automacoes/:id/yaml', async (req, reply) => {
    const a = exigir(req.params.id);
    reply.header('content-type', 'text/yaml; charset=utf-8');
    return paraYaml(a.config);
  });

  web.get('/api/execucoes', async (req) => {
    const limite = Math.min(100, Number(req.query.limite) || 30);
    return req.query.automacao ? execucoes.daAutomacao(Number(req.query.automacao), limite) : execucoes.ultimas(limite);
  });

  web.get('/api/execucoes/:id', async (req) => {
    const e = execucoes.buscar(Number(req.params.id));
    if (!e) throw falha(404, 'Execução não encontrada');
    const automacao = automacoes.buscarPorId(e.automacao_id);
    const etapas = execucoes.etapas(e.id);
    const terminou = !['rodando', 'na_fila'].includes(e.status);
    return {
      ...e, automacao_nome: automacao?.nome, etapas,
      explicacao: terminou && automacao ? montarRelatorio({ automacao, execucao: e, etapas }).split('\n\nPASSO A PASSO:')[0] : null,
    };
  });

  // Imagens: só arquivos .png de dentro da pasta de screenshots.
  web.get('/api/arquivo', async (req, reply) => {
    const raiz = path.resolve(pastas.screenshots) + path.sep;
    const alvo = path.resolve(String(req.query.caminho ?? ''));
    if (!alvo.startsWith(raiz) || !alvo.endsWith('.png') || !fs.existsSync(alvo)) throw falha(404, 'Arquivo não encontrado');
    reply.header('content-type', 'image/png').header('cache-control', 'private, max-age=3600');
    return fs.createReadStream(alvo);
  });

  // ---------- Configuração ----------
  // Valida sem salvar (o editor chama enquanto você digita) e já mostra a próxima execução.
  web.post('/api/validar', async (req) => {
    const r = validarAutomacao(req.body?.config);
    if (!r.ok) return { ok: false, erros: r.erros, problemas: r.problemas };
    return { ok: true, proxima: proximaExecucao(r.dados.agenda, new Date()) };
  });

  web.post('/api/automacoes', async (req) => automacoes.criar(req.body?.config, 'painel'));
  web.put('/api/automacoes/:id', async (req) => automacoes.atualizar(exigir(req.params.id).id, req.body?.config, 'painel'));
  web.post('/api/importar', async (req) => {
    const r = lerYaml(String(req.body?.yaml ?? ''));
    if (!r.ok) throw new ErroValidacao(r.erros, r.problemas ?? []);
    return automacoes.salvarPorNome(r.dados, 'painel');
  });
  web.post('/api/automacoes/:id/restaurar', async (req) => automacoes.restaurarVersao(exigir(req.params.id).id, Number(req.body?.versao)));

  // ---------- Controle ----------
  web.post('/api/automacoes/:id/executar', async (req) => app.executarAgora(exigir(req.params.id).id, req.body?.modo === 'teste' ? 'teste' : 'manual'));
  web.post('/api/automacoes/:id/ativar', async (req) => app.ativar(exigir(req.params.id).id));
  web.post('/api/automacoes/:id/pausar', async (req) => app.pausar(exigir(req.params.id).id));
  web.post('/api/automacoes/:id/desativar', async (req) => app.desativar(exigir(req.params.id).id));
  web.post('/api/parar', async () => ({ ok: app.interromper('pedido pelo painel') }));

  web.post('/api/automacoes/:id/sessao', async (req) => sessao.verificarSessao({ automacao: exigir(req.params.id), pastas }));
  web.post('/api/automacoes/:id/login', async (req) => {
    const a = exigir(req.params.id);
    if (!a.config.login) throw falha(400, 'Configure a regra de login (logado_se) primeiro');
    sessao.fazerLogin({ automacao: a, automacoes, pastas, log }).catch((e) => log(`Login: ${e.message}`));
    return { ok: true };
  });

  // ---------- Gravador ----------
  web.post('/api/gravacao/iniciar', async (req) => {
    try {
      return await gravador.iniciar({ url: req.body?.url });
    } catch (e) {
      throw falha(409, e.tipo === 'PERFIL_EM_USO' ? 'O navegador está ocupado com uma execução. Tente de novo quando ela terminar.' : e.message);
    }
  });
  web.post('/api/gravacao/modo', async (req) => ({ ok: await gravador.definirModo(req.body?.modo) }));
  web.post('/api/gravacao/parar', async () => ({ ok: await gravador.parar() }));

  // Testa um seletor: na página da gravação (se aberta) ou abrindo a URL em segundo plano.
  web.post('/api/seletor/testar', async (req) => {
    const seletor = String(req.body?.seletor ?? '').trim();
    if (!seletor) throw falha(400, 'Informe o seletor');
    try {
      if (gravador?.ativo()) return { ...(await gravador.testarSeletor(seletor)), onde: 'gravacao' };
      const url = String(req.body?.url ?? '');
      if (!/^https?:\/\//.test(url)) throw falha(400, 'Sem gravação aberta: informe a URL para testar');
      const nav = await abrir({ perfil: pastas.perfil, visivel: false, esperarTravaMs: 3000 });
      try {
        await nav.pagina.goto(url, { waitUntil: 'load', timeout: 20_000 });
        const loc = localizar(nav.pagina, seletor);
        const qtd = await loc.count();
        return { qtd, visivel: qtd ? await loc.first().isVisible() : false, url: nav.pagina.url(), onde: 'url' };
      } finally {
        await nav.fechar();
      }
    } catch (e) {
      if (e.statusCode) throw e;
      if (e.tipo === 'PERFIL_EM_USO') throw falha(409, 'O navegador está ocupado agora. Tente de novo em instantes.');
      throw falha(400, `Seletor inválido ou página indisponível: ${e.message.split('\n')[0]}`);
    }
  });

  // ---------- Eventos ao vivo (Server-Sent Events) ----------
  function canalSse(req, reply, inscrever) {
    reply.hijack();
    reply.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    const enviar = (dados) => reply.raw.write(`data: ${JSON.stringify(dados)}\n\n`);
    const cancelar = inscrever(enviar);
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => { clearInterval(ping); cancelar(); });
  }

  web.get('/api/eventos', (req, reply) => canalSse(req, reply, (enviar) => {
    const ouvinte = (tipo, d) => enviar({ tipo, automacaoId: d?.automacao?.id ?? null, status: d?.resultado?.status ?? null });
    app.eventos.on('*', ouvinte);
    return () => app.eventos.off('*', ouvinte);
  }));

  web.get('/api/gravacao/eventos', (req, reply) => canalSse(req, reply, (enviar) => gravador.ouvir(enviar)));

  return web;
}
