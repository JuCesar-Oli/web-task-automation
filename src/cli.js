// Linha de comando para testar o sistema sem painel nem Telegram.
//   npm run cli -- importar exemplos/minha-tarefa.yaml
//   npm run cli -- validar exemplos/minha-tarefa.yaml
//   npm run cli -- listar
//   npm run cli -- exportar "Minha tarefa diária"
//   npm run cli -- status "Minha tarefa diária" pausada
//   npm run cli -- versoes "Minha tarefa diária"
//   npm run cli -- executar "Minha tarefa diária" [manual|teste]
//   npm run cli -- historico [10]
//   npm run cli -- etapas <id da execução>
//   npm run cli -- login "Minha tarefa diária"     (abre o navegador para você entrar)
//   npm run cli -- sessao "Minha tarefa diária"    (confere se ainda está logado)
//   npm run cli -- telegram-id       (mostra seu ID: antes, mande uma mensagem para o bot)
//   npm run cli -- testar-telegram   (envia uma mensagem de teste)
//   npm run cli -- definir-senha     (senha do painel web; grava só o hash no .env)
import fs from 'node:fs';
import path from 'node:path';
import { prepararPastas } from './config/caminhos.js';
import { abrirBanco } from './banco/conexao.js';
import { criarRepositorioAutomacoes, ErroValidacao } from './banco/automacoes.js';
import { lerYaml, paraYaml } from './automacoes/yaml.js';
import { criarRepositorioExecucoes } from './banco/execucoes.js';
import { executarEAtualizar } from './servicos/execucao.js';
import { fazerLogin, verificarSessao } from './servicos/sessao.js';
import { proximaExecucao, formatarNoFuso } from './agendador/calculo.js';
import { carregarAmbiente } from './config/ambiente.js';
import { criarEnviadorTelegram, listarQuemFalouComBot } from './notificacoes/telegram.js';
import { gerarHashSenha } from './web/seguranca.js';
import readline from 'node:readline';

const [comando, ...args] = process.argv.slice(2);

function abrirRepo() {
  const c = prepararPastas();
  const db = abrirBanco(c.banco);
  return { repo: criarRepositorioAutomacoes(db), c, db };
}

// Pergunta no terminal sem mostrar o que é digitado.
function perguntarEscondido(pergunta) {
  return new Promise((resolver) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(pergunta)) rl.output.write(s); };
    rl.question(pergunta, (r) => { rl.output.write('\n'); rl.close(); resolver(r); });
  });
}

function lerArquivo(caminho) {
  if (!caminho) throw new Error('Informe o caminho do arquivo .yaml');
  const r = lerYaml(fs.readFileSync(caminho, 'utf8'));
  if (!r.ok) throw new ErroValidacao(r.erros);
  return r.dados;
}

function buscar(repo, nome) {
  const a = repo.buscarPorNome(nome ?? '');
  if (!a) throw new Error(`Automação "${nome}" não encontrada`);
  return a;
}

const comandos = {
  validar([arq]) {
    const d = lerArquivo(arq);
    console.log(`✅ "${d.nome}" é válida (${d.etapas.length} etapas).`);
  },
  importar([arq]) {
    const { repo } = abrirRepo();
    const { acao, automacao } = repo.salvarPorNome(lerArquivo(arq), 'yaml');
    console.log(`✅ Automação ${acao}: #${automacao.id} "${automacao.nome}" (v${automacao.versao}, ${automacao.status})`);
  },
  listar() {
    const { repo, c } = abrirRepo();
    const lista = repo.listar();
    console.log(`Banco: ${c.banco}`);
    if (!lista.length) return console.log('Nenhuma automação cadastrada.');
    for (const a of lista) {
      const ag = a.config.agenda;
      console.log(`#${a.id}  ${a.nome}  [${a.status}]  v${a.versao}  ${ag.dias.join(',')} às ${ag.horarios.join(', ')}  próxima: ${formatarNoFuso(a.proxima_execucao, ag.fuso)}`);
    }
  },
  exportar([nome]) {
    const { repo } = abrirRepo();
    process.stdout.write(paraYaml(buscar(repo, nome).config));
  },
  status([nome, status]) {
    const { repo } = abrirRepo();
    const a = repo.mudarStatus(buscar(repo, nome).id, status);
    let extra = '';
    if (a.status === 'ativa') {
      const p = proximaExecucao(a.config.agenda, new Date());
      repo.definirProxima(a.id, p);
      extra = ` — próxima execução: ${formatarNoFuso(p, a.config.agenda.fuso)}`;
    }
    console.log(`✅ "${a.nome}" agora está ${a.status}${extra}`);
  },
  async 'definir-senha'() {
    const senha = await perguntarEscondido('Nova senha do painel (mín. 8 caracteres): ');
    const repetida = await perguntarEscondido('Repita a senha: ');
    if (senha !== repetida) throw new Error('As senhas não são iguais');
    const hash = gerarHashSenha(senha);
    const arquivo = path.resolve('.env');
    let texto = fs.existsSync(arquivo) ? fs.readFileSync(arquivo, 'utf8') : (fs.existsSync('.env.example') ? fs.readFileSync('.env.example', 'utf8') : '');
    texto = /^PAINEL_SENHA_HASH=.*$/m.test(texto)
      ? texto.replace(/^PAINEL_SENHA_HASH=.*$/m, `PAINEL_SENHA_HASH=${hash}`)
      : `${texto.trimEnd()}\nPAINEL_SENHA_HASH=${hash}\n`;
    fs.writeFileSync(arquivo, texto);
    console.log('✅ Senha definida (só o hash foi gravado no .env). Reinicie o npm start.');
  },
  async 'telegram-id'() {
    const { telegramToken } = carregarAmbiente();
    if (!telegramToken) throw new Error('Preencha TELEGRAM_TOKEN no arquivo .env');
    const { bot, usuarios } = await listarQuemFalouComBot(telegramToken);
    console.log(`Bot: @${bot}`);
    if (!usuarios.length) return console.log('Ninguém mandou mensagem ainda. Abra o bot no Telegram, mande "oi" e rode de novo.');
    for (const u of usuarios) console.log(`  ID ${u.id}  —  ${u.nome}`);
    console.log('Coloque o seu ID em TELEGRAM_ADMINS no .env.');
  },
  async 'testar-telegram'() {
    const { telegramToken, telegramAdmins } = carregarAmbiente();
    if (!telegramToken || !telegramAdmins.length) throw new Error('Preencha TELEGRAM_TOKEN e TELEGRAM_ADMINS no .env');
    const enviar = criarEnviadorTelegram(telegramToken);
    for (const destino of telegramAdmins) {
      await enviar({ destino, texto: '✅ <b>Teste</b>: o sistema de automação consegue falar com você.' });
      console.log(`✅ Mensagem enviada para ${destino}`);
    }
  },
  async login([nome]) {
    const { repo, c } = abrirRepo();
    const controle = new AbortController();
    process.once('SIGINT', () => controle.abort());
    const r = await fazerLogin({ automacao: buscar(repo, nome), automacoes: repo, pastas: c, log: console.log, sinal: controle.signal });
    if (!r.ok) { console.log(`❌ ${r.motivo}`); process.exitCode = 1; return; }
    if (r.novoStatus) console.log(`▶ Automação reativada (estava aguardando login).`);
  },
  async sessao([nome]) {
    const { repo, c } = abrirRepo();
    const r = await verificarSessao({ automacao: buscar(repo, nome), pastas: c });
    const icone = { logado: '✅', deslogado: '🔒', erro: '⚠️' }[r.estado];
    console.log(`${icone} ${r.estado} — ${r.detalhe}`);
    if (r.estado !== 'logado') process.exitCode = 1;
  },
  async executar([nome, modo = 'manual']) {
    const { repo, c, db } = abrirRepo();
    const execucoes = criarRepositorioExecucoes(db);
    // Ctrl+C para a execução com segurança (fecha o navegador e registra 'interrompida').
    const controle = new AbortController();
    process.once('SIGINT', () => { console.log('\n⏹ Interrompendo...'); controle.abort(new Error('Ctrl+C')); });
    const r = await executarEAtualizar({
      automacao: buscar(repo, nome), automacoes: repo, execucoes, pastas: c, modo,
      log: console.log, sinal: controle.signal,
    });
    if (r.novoStatus) console.log(`⚠️ A automação agora está ${r.novoStatus}${r.motivoPausa ? ` (${r.motivoPausa})` : ''}`);
    console.log(`Screenshots: ${path.join(c.screenshots, String(r.execucaoId))}`);
    if (r.status !== 'sucesso') process.exitCode = 1;
  },
  historico([limite = '10']) {
    const { db } = abrirRepo();
    for (const e of criarRepositorioExecucoes(db).ultimas(Number(limite))) {
      const erro = e.erro_tipo ? `  etapa ${e.erro_etapa ?? 'final'}: [${e.erro_tipo}] ${e.erro_mensagem}` : '';
      console.log(`#${e.id}  ${e.iniciada_em}  ${e.automacao_nome}  (${e.modo})  ${e.status}${erro}`);
    }
  },
  etapas([id]) {
    const { db } = abrirRepo();
    for (const e of criarRepositorioExecucoes(db).etapas(Number(id))) {
      console.log(`${e.numero || 'final'}. ${e.acao} [${e.resultado}] ${e.iniciada_em}  ${e.url ?? ''}\n   ${e.detalhe ?? ''}${e.screenshot ? `\n   📷 ${e.screenshot}` : ''}`);
    }
  },
  versoes([nome]) {
    const { repo } = abrirRepo();
    for (const v of repo.versoes(buscar(repo, nome).id)) {
      console.log(`v${v.versao}  ${v.criada_em}  (${v.origem})`);
    }
  },
};

try {
  const fn = comandos[comando];
  if (!fn) {
    console.log(`Comandos: ${Object.keys(comandos).join(', ')}`);
    process.exitCode = comando ? 1 : 0;
  } else {
    await fn(args);
  }
} catch (e) {
  console.error(`❌ ${e.message}`);
  process.exitCode = 1;
}
