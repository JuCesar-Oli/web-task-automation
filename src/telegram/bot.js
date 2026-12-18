// Bot de controle remoto pelo Telegram.
// Segurança:
//  - Só responde a IDs listados no .env (TELEGRAM_ADMINS / TELEGRAM_LEITORES); os outros
//    recebem silêncio e ficam registrados no log.
//  - Só conversa em chat privado (nunca em grupos).
//  - Toda ação que muda algo pede confirmação com botão.
//  - Leitores só consultam.
import { Bot, InlineKeyboard, InputFile } from 'grammy';
import { AJUDA, textoStatus, textoListar, textoHistorico, CAMPOS_EDITAVEIS, ICONE_STATUS } from './textos.js';
import { esc } from '../notificacoes/mensagens.js';
import { validarAutomacao } from '../automacoes/esquema.js';
import { lerYaml, paraYaml } from '../automacoes/yaml.js';
import { formatarNoFuso, proximaExecucao } from '../agendador/calculo.js';
import { fazerLogin, verificarSessao } from '../servicos/sessao.js';

const EXPIRA_MS = 10 * 60_000; // conversas pendentes (edição/importação) expiram em 10 min
const TAMANHO_MAX_YAML = 200 * 1024;

export const COMANDOS_MENU = [
  ['status', 'Situação do sistema'], ['listar', 'Automações cadastradas'], ['historico', 'Últimas execuções'],
  ['executar', 'Rodar agora'], ['testar', 'Rodar em modo teste'], ['parar', 'Interromper execução'],
  ['pausar', 'Pausar agendamento'], ['ativar', 'Ativar agendamento'], ['desativar', 'Desligar automação'],
  ['editar', 'Mudar horários, dias, URL'], ['exportar', 'Receber .yaml'], ['desfazer', 'Voltar versão anterior'],
  ['login', 'Abrir navegador para login'], ['sessao', 'Conferir login no site'], ['ajuda', 'Ajuda'],
];

/**
 * @param app      o app central (src/app.js)
 * @param pastas   caminhos (perfil, screenshots...) para login/sessão
 * @param baixarArquivo  async (file) => texto. Trocável nos testes.
 * @param sessao   { fazerLogin, verificarSessao }. Trocável nos testes.
 */
export function criarBot({
  token, app, pastas, admins, leitores = [], log = () => {}, botInfo,
  baixarArquivo, sessao = { fazerLogin, verificarSessao },
}) {
  const bot = new Bot(token, botInfo ? { botInfo } : undefined);
  const { automacoes, execucoes } = app;
  const pendentes = new Map(); // chatId → { tipo, ..., expira }

  const baixar = baixarArquivo ?? (async (arquivo) => {
    const r = await fetch(`https://api.telegram.org/file/bot${token}/${arquivo.file_path}`);
    if (!r.ok) throw new Error(`Não consegui baixar o arquivo (HTTP ${r.status})`);
    return r.text();
  });

  const html = { parse_mode: 'HTML' };
  const responder = (ctx, texto, extra = {}) => ctx.reply(texto, { ...html, ...extra });

  // ---------- Controle de acesso ----------
  bot.use(async (ctx, next) => {
    const id = String(ctx.from?.id ?? '');
    if (admins.includes(id)) ctx.papel = 'admin';
    else if (leitores.includes(id)) ctx.papel = 'leitor';
    else {
      log(`Telegram: acesso NEGADO para id=${id} (@${ctx.from?.username ?? '?'})`);
      return; // silêncio: não revela que o bot existe
    }
    if (ctx.chat && ctx.chat.type !== 'private') return;
    await next();
  });

  const exigirAdmin = async (ctx) => {
    if (ctx.papel === 'admin') return true;
    if (ctx.callbackQuery) await ctx.answerCallbackQuery({ text: 'Sem permissão' });
    else await responder(ctx, '🚫 Você só tem permissão de consulta.');
    return false;
  };

  // Acha a automação pelo número (#2 ou 2) ou pelo nome (exato ou parte única).
  function resolver(arg) {
    const t = arg.trim().replace(/^#/, '');
    if (/^\d+$/.test(t)) return automacoes.buscarPorId(Number(t));
    const exata = automacoes.buscarPorNome(t);
    if (exata) return exata;
    const parecidas = automacoes.listar().filter((a) => a.nome.toLowerCase().includes(t.toLowerCase()));
    return parecidas.length === 1 ? parecidas[0] : null;
  }

  const tecladoEscolha = (acao, filtro = () => true) => {
    const kb = new InlineKeyboard();
    for (const a of automacoes.listar().filter(filtro)) kb.text(`${ICONE_STATUS[a.status] ?? ''} ${a.nome}`, `esc:${acao}:${a.id}`).row();
    return kb.text('✖ Cancelar', 'nao');
  };
  const tecladoConfirmar = (dados) => new InlineKeyboard().text('✅ Sim', dados).text('❌ Não', 'nao');

  // ---------- Ações sobre uma automação ----------
  // confirmar: texto da pergunta (se não tiver, executa direto)
  // fazer: executa e devolve o texto de resposta
  const ACOES = {
    executar: {
      confirmar: (a) => `Executar <b>${esc(a.nome)}</b> agora?`,
      fazer: (a) => {
        const r = app.executarAgora(a.id, 'manual');
        if (!r.ok) return `⚠️ ${esc(r.motivo)}`;
        return r.posicao ? `⏳ <b>${esc(a.nome)}</b> entrou na fila (posição ${r.posicao}).` : `▶️ Executando <b>${esc(a.nome)}</b>. Aviso quando terminar.`;
      },
    },
    testar: {
      confirmar: (a) => `Executar <b>${esc(a.nome)}</b> em <b>modo teste</b>? (não conta nas estatísticas, mas as ações acontecem de verdade no site)`,
      fazer: (a) => {
        const r = app.executarAgora(a.id, 'teste');
        return r.ok ? `🧪 Teste de <b>${esc(a.nome)}</b> ${r.posicao ? `na fila (posição ${r.posicao})` : 'iniciado'}.` : `⚠️ ${esc(r.motivo)}`;
      },
    },
    pausar: {
      filtro: (a) => a.status === 'ativa',
      confirmar: (a) => `Pausar <b>${esc(a.nome)}</b>? Os horários agendados deixam de rodar.`,
      fazer: (a) => { app.pausar(a.id); return `⏸ <b>${esc(a.nome)}</b> pausada.`; },
    },
    ativar: {
      filtro: (a) => a.status !== 'ativa',
      confirmar: (a) => {
        const p = proximaExecucao(a.config.agenda, new Date());
        return `Ativar <b>${esc(a.nome)}</b>?\nPróxima execução seria: <b>${formatarNoFuso(p, a.config.agenda.fuso)}</b>`;
      },
      fazer: (a) => {
        const { proxima } = app.ativar(a.id);
        return `🟢 <b>${esc(a.nome)}</b> ativa. Próxima: <b>${formatarNoFuso(proxima, a.config.agenda.fuso)}</b>`;
      },
    },
    desativar: {
      filtro: (a) => a.status !== 'desativada',
      confirmar: (a) => `Desativar <b>${esc(a.nome)}</b>?`,
      fazer: (a) => { app.desativar(a.id); return `⚪ <b>${esc(a.nome)}</b> desativada.`; },
    },
    desfazer: {
      confirmar: (a) => {
        const v = automacoes.versoes(a.id);
        if (v.length < 2) return null;
        return `Voltar <b>${esc(a.nome)}</b> da v${v[0].versao} para a configuração da <b>v${v[1].versao}</b> (${esc(v[1].origem)})?`;
      },
      fazer: (a) => {
        const v = automacoes.versoes(a.id);
        if (v.length < 2) return 'Não há versão anterior.';
        const r = automacoes.restaurarVersao(a.id, v[1].versao);
        return `↩️ <b>${esc(a.nome)}</b> restaurada (agora v${r.versao}).`;
      },
    },
    login: {
      confirmar: (a) => (a.config.login
        ? `Abrir o navegador <b>no computador</b> na página de login de <b>${esc(a.nome)}</b>? Você terá 10 min para entrar.`
        : null),
      semRegra: 'Essa automação não tem regra de login configurada (login.logado_se).',
      fazer: (a, ctx) => {
        // Roda em segundo plano: o bot responde já e avisa quando terminar.
        sessao.fazerLogin({ automacao: a, automacoes, pastas })
          .then((r) => responder(ctx, r.ok
            ? `✅ Login em <b>${esc(a.nome)}</b> concluído.${r.novoStatus ? ' Automação reativada.' : ''}`
            : `❌ Login não concluído: ${esc(r.motivo)}`))
          .catch((e) => responder(ctx, `❌ Erro no login: ${esc(e.message)}`));
        return '🔑 Navegador aberto no computador. Faça login lá; aviso quando detectar.';
      },
    },
    sessao: {
      fazer: async (a, ctx) => {
        if (!a.config.login) return 'Essa automação não tem regra de login configurada.';
        await ctx.replyWithChatAction('typing');
        const r = await sessao.verificarSessao({ automacao: a, pastas });
        const icone = { logado: '✅', deslogado: '🔒', erro: '⚠️' }[r.estado];
        return `${icone} <b>${esc(a.nome)}</b>: ${r.estado}\n<i>${esc(r.detalhe)}</i>`;
      },
    },
    exportar: {
      leitura: true,
      fazer: async (a, ctx) => {
        const nome = `${a.nome.normalize('NFD').replace(/[^\w-]+/g, '_')}.yaml`;
        await ctx.replyWithDocument(new InputFile(Buffer.from(paraYaml(a.config), 'utf8'), nome), {
          caption: `${a.nome} (v${a.versao}). Edite e envie de volta para atualizar.`,
        });
        return null;
      },
    },
    editar: {
      fazer: (a, ctx) => {
        const kb = new InlineKeyboard();
        for (const [chave, campo] of Object.entries(CAMPOS_EDITAVEIS)) kb.text(campo.titulo, `campo:${a.id}:${chave}`).row();
        kb.text('✖ Cancelar', 'nao');
        return { texto: `O que mudar em <b>${esc(a.nome)}</b>?\n<i>Para mudar as etapas, use /exportar, edite o arquivo e envie de volta.</i>`, teclado: kb };
      },
    },
  };

  // Executa a ação (depois de escolhida a automação). Pergunta antes, se for o caso.
  async function iniciarAcao(ctx, acao, a, { editar = false } = {}) {
    const def = ACOES[acao];
    const enviar = (texto, extra) => (editar ? ctx.editMessageText(texto, { ...html, ...extra }) : responder(ctx, texto, extra));
    if (!a) return enviar('Automação não encontrada. Use /listar para ver os nomes.');
    if (def.confirmar) {
      const pergunta = def.confirmar(a);
      if (pergunta === null) return enviar(def.semRegra ?? 'Nada a fazer.');
      return enviar(pergunta, { reply_markup: tecladoConfirmar(`ok:${acao}:${a.id}`) });
    }
    return concluirAcao(ctx, acao, a, { editar });
  }

  async function concluirAcao(ctx, acao, a, { editar = false } = {}) {
    const r = await ACOES[acao].fazer(a, ctx);
    if (r === null) return;
    const texto = typeof r === 'string' ? r : r.texto;
    const extra = typeof r === 'string' ? {} : { reply_markup: r.teclado };
    log(`Telegram: ${ctx.from.id} → ${acao} "${a.nome}"`);
    return editar ? ctx.editMessageText(texto, { ...html, ...extra }) : responder(ctx, texto, extra);
  }

  // ---------- Comandos de consulta ----------
  bot.command(['start', 'ajuda', 'help'], (ctx) => responder(ctx, AJUDA));
  bot.command('status', (ctx) => responder(ctx, textoStatus(app.status())));
  bot.command('listar', (ctx) => responder(ctx, textoListar(automacoes.listar())));
  bot.command('historico', (ctx) => {
    const n = Math.min(30, Math.max(1, Number(ctx.match) || 10));
    return responder(ctx, textoHistorico(execucoes.ultimas(n)));
  });

  // ---------- Comandos de ação (com ou sem nome) ----------
  for (const acao of Object.keys(ACOES)) {
    bot.command(acao, async (ctx) => {
      if (!ACOES[acao].leitura && !(await exigirAdmin(ctx))) return;
      if (ctx.match?.trim()) return iniciarAcao(ctx, acao, resolver(ctx.match));
      const filtro = ACOES[acao].filtro ?? (() => true);
      if (!automacoes.listar().some(filtro)) return responder(ctx, 'Nenhuma automação disponível para isso.');
      return responder(ctx, 'Escolha a automação:', { reply_markup: tecladoEscolha(acao, filtro) });
    });
  }

  bot.command('parar', async (ctx) => {
    if (!(await exigirAdmin(ctx))) return;
    const atual = app.fila.emExecucao();
    if (!atual) return responder(ctx, 'Nada está rodando agora.');
    const nome = automacoes.buscarPorId(atual.automacaoId)?.nome;
    return responder(ctx, `Interromper <b>${esc(nome)}</b> agora? O navegador será fechado.`, { reply_markup: tecladoConfirmar('ok:parar:0') });
  });

  // ---------- Botões ----------
  bot.on('callback_query:data', async (ctx) => {
    const dados = ctx.callbackQuery.data;
    await ctx.answerCallbackQuery().catch(() => {});
    if (dados === 'nao') {
      pendentes.delete(ctx.chat.id);
      return ctx.editMessageText('Cancelado.');
    }
    if (!(await exigirAdmin(ctx)) && !dados.startsWith('esc:exportar')) return;

    const [tipo, acao, idTexto, extra] = dados.split(':');
    const id = Number(idTexto);

    if (tipo === 'esc') return iniciarAcao(ctx, acao, automacoes.buscarPorId(id), { editar: true });
    if (tipo === 'ok' && acao === 'parar') {
      return ctx.editMessageText(app.interromper('pedido pelo Telegram') ? '⏹ Interrompendo...' : 'Nada estava rodando.');
    }
    if (tipo === 'ok' && ACOES[acao]) {
      const a = automacoes.buscarPorId(id);
      if (!a) return ctx.editMessageText('Automação não existe mais.');
      return concluirAcao(ctx, acao, a, { editar: true });
    }

    // Edição: escolheu o campo → pergunta o novo valor.
    if (tipo === 'campo') {
      const a = automacoes.buscarPorId(Number(acao));
      const campo = CAMPOS_EDITAVEIS[idTexto];
      if (!a || !campo) return ctx.editMessageText('Opção inválida.');
      pendentes.set(ctx.chat.id, { tipo: 'aguardando_valor', id: a.id, campo: idTexto, expira: Date.now() + EXPIRA_MS });
      return ctx.editMessageText(`<b>${esc(a.nome)}</b> – ${campo.titulo}\nAtual: <code>${esc(campo.atual(a.config))}</code>\n\n${campo.pergunta}`, html);
    }

    // Confirmação de edição ou importação.
    if (tipo === 'salvar') {
      const p = pendentes.get(ctx.chat.id);
      pendentes.delete(ctx.chat.id);
      if (!p || p.expira < Date.now() || p.chave !== acao) return ctx.editMessageText('Essa alteração expirou. Comece de novo.');
      try {
        if (p.tipo === 'confirmar_edicao') {
          const a = automacoes.atualizar(p.id, p.config, 'telegram');
          log(`Telegram: ${ctx.from.id} editou "${a.nome}" → v${a.versao}`);
          return ctx.editMessageText(`💾 <b>${esc(a.nome)}</b> salva (v${a.versao}).${a.status === 'ativa' ? ' Próxima execução recalculada.' : ''}`, html);
        }
        if (p.tipo === 'confirmar_importacao') {
          const { acao: feito, automacao: a } = automacoes.salvarPorNome(p.config, 'telegram');
          log(`Telegram: ${ctx.from.id} importou "${a.nome}" (${feito}) → v${a.versao}`);
          return ctx.editMessageText(`💾 <b>${esc(a.nome)}</b> ${feito} (v${a.versao}, ${a.status}).${feito === 'criada' ? '\nTeste com /testar antes de /ativar.' : ''}`, html);
        }
      } catch (e) {
        return ctx.editMessageText(`❌ Não salvei: ${esc(e.message)}`, html);
      }
    }
    return undefined;
  });

  // ---------- Texto livre: resposta da edição ----------
  bot.on('message:text', async (ctx) => {
    const p = pendentes.get(ctx.chat.id);
    if (!p || p.tipo !== 'aguardando_valor' || p.expira < Date.now()) {
      return responder(ctx, 'Não entendi. Veja os comandos em /ajuda.');
    }
    if (!(await exigirAdmin(ctx))) return undefined;
    const a = automacoes.buscarPorId(p.id);
    const campo = CAMPOS_EDITAVEIS[p.campo];
    const novo = structuredClone(a.config);
    campo.aplicar(novo, ctx.message.text);
    const v = validarAutomacao(novo);
    if (!v.ok) {
      return responder(ctx, `❌ Valor inválido:\n${v.erros.map((e) => `• ${esc(e)}`).join('\n')}\n\nEnvie de novo ou /ajuda para sair.`);
    }
    const chave = Math.random().toString(36).slice(2, 8);
    pendentes.set(ctx.chat.id, { tipo: 'confirmar_edicao', id: a.id, config: v.dados, chave, expira: Date.now() + EXPIRA_MS });
    return responder(ctx,
      `<b>${esc(a.nome)}</b> – ${campo.titulo}\nAntes: <code>${esc(campo.atual(a.config))}</code>\nDepois: <code>${esc(campo.atual(v.dados))}</code>\n\nSalvar?`,
      { reply_markup: tecladoConfirmar(`salvar:${chave}`) });
  });

  // ---------- Arquivo .yaml: criar/atualizar automação ----------
  bot.on('message:document', async (ctx) => {
    if (!(await exigirAdmin(ctx))) return undefined;
    const doc = ctx.message.document;
    if (!/\.ya?ml$/i.test(doc.file_name ?? '')) return responder(ctx, 'Envie um arquivo .yaml de automação.');
    if (doc.file_size > TAMANHO_MAX_YAML) return responder(ctx, 'Arquivo grande demais.');
    let texto;
    try {
      texto = await baixar(await ctx.getFile());
    } catch (e) {
      return responder(ctx, `❌ ${esc(e.message)}`);
    }
    const r = lerYaml(texto);
    if (!r.ok) return responder(ctx, `❌ Arquivo inválido:\n${r.erros.map((e) => `• ${esc(e)}`).join('\n')}`);

    const existente = automacoes.buscarPorNome(r.dados.nome);
    const ag = r.dados.agenda;
    const resumo = [
      existente
        ? `Atualizar <b>${esc(existente.nome)}</b> (v${existente.versao} → v${existente.versao + 1}, continua ${existente.status})`
        : `Criar nova automação <b>${esc(r.dados.nome)}</b> (começa desativada)`,
      `URL: ${esc(r.dados.url)}`,
      `Agenda: ${ag.dias.join(', ')} às ${ag.horarios.join(', ')} (${ag.fuso})`,
      `Etapas: ${r.dados.etapas.length} · Sucesso se: ${esc(JSON.stringify(r.dados.sucesso_se))}`,
      '', 'Salvar?',
    ].join('\n');
    const chave = Math.random().toString(36).slice(2, 8);
    pendentes.set(ctx.chat.id, { tipo: 'confirmar_importacao', config: r.dados, chave, expira: Date.now() + EXPIRA_MS });
    return responder(ctx, resumo, { reply_markup: tecladoConfirmar(`salvar:${chave}`) });
  });

  bot.catch((err) => log(`Telegram: erro tratando mensagem: ${err.error?.message ?? err.message}`));
  return bot;
}
