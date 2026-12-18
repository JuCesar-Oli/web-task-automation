// Ponto de partida do sistema: npm start
// Fica ligado, agendando e executando. Ctrl+C desliga com segurança.
import { prepararPastas } from './config/caminhos.js';
import { abrirBanco } from './banco/conexao.js';
import { criarApp } from './app.js';
import { formatarNoFuso } from './agendador/calculo.js';
import { carregarAmbiente } from './config/ambiente.js';
import { criarNotificador } from './notificacoes/notificador.js';
import { criarEnviadorTelegram } from './notificacoes/telegram.js';
import { ligarNotificacoes } from './notificacoes/ligar.js';
import { criarBot, COMANDOS_MENU } from './telegram/bot.js';
import { criarServidorWeb } from './web/servidor.js';
import { criarGravador } from './gravador/gravador.js';
import { criarLog, limparAntigos } from './operacao/logs.js';
import { pegarTravaPerfil } from './navegador/trava.js';
import path from 'node:path';

const pastas = prepararPastas();
const ambiente = carregarAmbiente();
const log = criarLog({ pasta: pastas.logs, dias: ambiente.logsDias });

// Uma cópia só: se o sistema já estiver rodando (ex.: iniciado com o Windows), esta sai.
// Sem isso, dois agendadores disputariam o mesmo navegador.
let liberarInstancia;
try {
  liberarInstancia = await pegarTravaPerfil(path.join(pastas.raiz, 'sistema'), { esperarMs: 0 });
} catch {
  log.erro('O sistema já está rodando em outra janela/processo. Esta cópia vai fechar.');
  process.exit(2);
}

// Erros que escaparam de tudo: ficam registrados no log antes de o processo cair
// (o Agendador de Tarefas do Windows reinicia o sistema depois).
process.on('uncaughtException', (e) => { log.erro(`Erro inesperado: ${e.stack ?? e}`); liberarInstancia(); process.exit(1); });
process.on('unhandledRejection', (e) => log.erro(`Promessa sem tratamento: ${e?.stack ?? e}`));

// Limpeza diária de screenshots antigos (os logs se limpam sozinhos).
const limparScreenshots = () => {
  const n = limparAntigos(pastas.screenshots, ambiente.screenshotsDias, { extensoes: ['.png'] });
  if (n) log(`Limpeza: ${n} screenshot(s) com mais de ${ambiente.screenshotsDias} dias apagados.`);
};
limparScreenshots();
const timerLimpeza = setInterval(limparScreenshots, 24 * 60 * 60 * 1000);
timerLimpeza.unref();

const db = abrirBanco(pastas.banco);
const app = criarApp({ db, pastas, log });
log(`Log de hoje: ${log.arquivoDeHoje()}`);

// Notificações pelo Telegram (só se o .env estiver preenchido).
let notificador = null;
let bot = null;
if (ambiente.telegramToken && ambiente.telegramAdmins.length) {
  notificador = criarNotificador({
    db, enviar: criarEnviadorTelegram(ambiente.telegramToken), destinos: ambiente.telegramAdmins, log,
  });
  ligarNotificacoes(app, notificador, { nivel: ambiente.notificacoesNivel });
  notificador.iniciar();

  // Controle remoto: o bot fica escutando seus comandos (long polling: não precisa abrir porta no roteador).
  bot = criarBot({
    token: ambiente.telegramToken, app, pastas, log,
    admins: ambiente.telegramAdmins, leitores: ambiente.telegramLeitores,
  });
  bot.api.setMyCommands(COMANDOS_MENU.map(([command, description]) => ({ command, description }))).catch(() => {});
  bot.start({ drop_pending_updates: true, onStart: (info) => log(`Telegram: bot @${info.username} ouvindo comandos.`) })
    .catch((e) => log(`Telegram: o bot parou: ${e.message}`));
  log(`Telegram: notificações ligadas para ${ambiente.telegramAdmins.length} pessoa(s) (nível: ${ambiente.notificacoesNivel}).`);
} else {
  log('Telegram: não configurado (preencha TELEGRAM_TOKEN e TELEGRAM_ADMINS no .env).');
}

// Mostra no terminal o que acontece (as notificações escutam os mesmos eventos).
app.eventos.on('*', (tipo, d) => {
  const nome = d.automacao?.nome ?? '';
  const textos = {
    sistema_iniciado: () => 'Sistema iniciado.',
    enfileirada: () => `⏰ "${nome}" entrou na fila (horário ${formatarNoFuso(d.horario, d.automacao.config.agenda.fuso)})`,
    perdida: () => `⚠️ "${nome}": ${d.motivo}`,
    interrompida_no_reinicio: () => `⚠️ "${nome}": execução #${d.execucao.id} foi interrompida porque o sistema desligou`,
    execucao_iniciada: () => `▶ Iniciando "${nome}" (${d.item.modo})`,
    execucao_terminada: () => `${d.resultado?.status === 'sucesso' ? '✅' : '❌'} "${nome}" terminou: ${d.resultado?.status}`
      + (d.resultado?.novoStatus ? ` → automação agora ${d.resultado.novoStatus}` : ''),
    tentativa_falhou: () => `↻ "${nome}" tentativa ${d.tentativa} falhou: [${d.erro.tipo}]`,
    aguardando_conexao: () => `📡 "${nome}" aguardando a conexão voltar`,
    erro_agendador: () => `Erro no agendador: ${d.erro?.message}`,
  };
  if (textos[tipo]) log(textos[tipo]());
});

app.iniciar();
log(`Banco: ${pastas.banco}`);
for (const a of app.status().automacoes) {
  log(`  #${a.id} ${a.nome} [${a.status}] próxima: ${formatarNoFuso(a.proxima, a.fuso)}`);
}

// Painel web + gravador de passos.
const gravador = criarGravador({ pastas, log });
let web = null;
const soLocal = ['127.0.0.1', 'localhost', '::1'].includes(ambiente.painelHost);
if (!soLocal && !ambiente.painelSenhaHash) {
  log(`Painel: NÃO iniciado. Para abrir em ${ambiente.painelHost} é obrigatório ter senha (npm run cli -- definir-senha).`);
} else {
  web = await criarServidorWeb({ app, pastas, gravador, senhaHash: ambiente.painelSenhaHash, log });
  try {
    await web.listen({ host: ambiente.painelHost, port: ambiente.painelPorta });
    log(`Painel: http://${ambiente.painelHost}:${ambiente.painelPorta}${ambiente.painelSenhaHash ? '' : '  (sem senha: só acessível neste PC; defina com npm run cli -- definir-senha)'}`);
  } catch (e) {
    log(`Painel: não consegui abrir a porta ${ambiente.painelPorta}: ${e.message}`);
  }
}

let desligando = false;
async function desligar(sinal) {
  if (desligando) return;
  desligando = true;
  log(`Desligando (${sinal})...`);
  await bot?.stop().catch(() => {});
  await gravador.parar().catch(() => {});
  await web?.close().catch(() => {});
  await app.parar();
  // Dá uma última chance para os avisos pendentes saírem (máx. 5s).
  if (notificador) {
    await Promise.race([notificador.processar(), new Promise((r) => setTimeout(r, 5000))]);
    notificador.parar();
  }
  db.close();
  liberarInstancia();
  process.exit(0);
}
process.on('SIGINT', () => desligar('Ctrl+C'));
process.on('SIGTERM', () => desligar('SIGTERM'));
