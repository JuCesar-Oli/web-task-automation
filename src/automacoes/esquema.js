// Esquema de uma automação: descreve EXATAMENTE o que é aceito.
// Tudo que entra (YAML, painel, Telegram) passa por aqui antes de ser salvo.
// .strict() faz campos desconhecidos (ex.: erro de digitação "seletr") darem erro
// em vez de serem ignorados em silêncio.
import { z } from 'zod';

export const DIAS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sab', 'dom'];

export const ACOES = [
  'abrir_url', 'aguardar_carregamento', 'clicar', 'clicar_duas_vezes', 'preencher', 'selecionar',
  'aguardar_elemento', 'aguardar_sumir', 'verificar_texto', 'screenshot',
  'atualizar', 'voltar', 'avancar', 'fechar_pagina', 'verificar_login',
];

// Quais campos cada ação exige.
const ACOES_COM_SELETOR = ['clicar', 'clicar_duas_vezes', 'preencher', 'selecionar', 'aguardar_elemento', 'aguardar_sumir'];
const ACOES_COM_VALOR = ['preencher', 'selecionar'];

const urlHttp = z.string().refine((u) => /^https?:\/\//i.test(u) && URL.canParse(u), {
  error: 'URL inválida (precisa começar com http:// ou https://)',
});

const textoNaoVazio = z.string().trim().min(1, { error: 'Não pode ficar vazio' });

// Condição: algo que pode ser verificado na página sem IA.
// Exatamente UM tipo por condição, para não haver ambiguidade.
export const condicaoEsquema = z.object({
  elemento: textoNaoVazio.optional(),      // seletor que precisa estar visível
  sem_elemento: textoNaoVazio.optional(),  // seletor que NÃO pode estar visível
  texto: textoNaoVazio.optional(),         // texto que precisa aparecer na página
  url_contem: textoNaoVazio.optional(),    // trecho que precisa estar na URL atual
}).strict().refine(
  (c) => Object.values(c).filter((v) => v !== undefined).length === 1,
  { error: 'Use exatamente um tipo de condição: elemento, sem_elemento, texto ou url_contem' },
);

export const etapaEsquema = z.object({
  acao: z.enum(ACOES, { error: `Ação inválida. Use uma destas: ${ACOES.join(', ')}` }),
  descricao: z.string().optional(),
  seletor: textoNaoVazio.optional(),
  valor: z.string().optional(),
  texto: textoNaoVazio.optional(),
  url: urlHttp.optional(),                 // para abrir_url; se faltar, usa a URL da automação
  timeout_ms: z.number().int().min(500).max(600_000).optional(),
  confirmar_com: condicaoEsquema.optional(),   // como saber que a etapa deu certo
  perigosa: z.boolean().default(false),        // repetir pode gerar duplicidade?
  // Se o elemento não aparecer, pula para o próximo passo em vez de falhar.
  // Sem valor: segue a opção geral limites.pular_se_nao_encontrar.
  opcional: z.boolean().optional(),
  ja_concluido_se: condicaoEsquema.optional(), // se verdadeiro, pula a etapa
}).strict().superRefine((e, ctx) => {
  if (ACOES_COM_SELETOR.includes(e.acao) && !e.seletor) {
    ctx.addIssue({ code: 'custom', path: ['seletor'], message: `A ação "${e.acao}" precisa de um seletor` });
  }
  if (ACOES_COM_VALOR.includes(e.acao) && e.valor === undefined) {
    ctx.addIssue({ code: 'custom', path: ['valor'], message: `A ação "${e.acao}" precisa de um valor` });
  }
  if (e.acao === 'verificar_texto' && !e.texto) {
    ctx.addIssue({ code: 'custom', path: ['texto'], message: 'A ação "verificar_texto" precisa do texto' });
  }
  if (e.perigosa && !e.ja_concluido_se) {
    ctx.addIssue({
      code: 'custom', path: ['ja_concluido_se'],
      message: 'Etapa perigosa precisa de "ja_concluido_se" para evitar repetir uma operação já feita',
    });
  }
});

function fusoValido(fuso) {
  try {
    new Intl.DateTimeFormat('pt-BR', { timeZone: fuso });
    return true;
  } catch {
    return false;
  }
}

const dataISO = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, { error: 'Data no formato AAAA-MM-DD' })
  .refine((d) => !Number.isNaN(Date.parse(d)), { error: 'Data inexistente' });

export const agendaEsquema = z.object({
  dias: z.array(z.enum(DIAS, { error: `Dia inválido. Use: ${DIAS.join(', ')}` }))
    .min(1, { error: 'Informe pelo menos um dia' }),
  horarios: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: 'Horário no formato HH:MM (ex.: 08:00)' }))
    .min(1, { error: 'Informe pelo menos um horário' })
    .refine((h) => new Set(h).size === h.length, { error: 'Há horários repetidos' }),
  fuso: z.string().default('America/Sao_Paulo')
    .refine(fusoValido, { error: 'Fuso horário desconhecido (ex.: America/Sao_Paulo)' }),
  inicio: dataISO.optional(),
  fim: dataISO.optional(),
  // Se o PC estava desligado/dormindo no horário: até quantos minutos de atraso
  // ainda vale executar. Passou disso, a execução é registrada como "perdida".
  tolerancia_min: z.number().int().min(0).max(1440).default(15),
}).strict().refine((a) => !a.inicio || !a.fim || a.inicio <= a.fim, {
  error: 'A data de fim precisa ser igual ou depois da data de início', path: ['fim'],
});

export const automacaoEsquema = z.object({
  nome: textoNaoVazio.max(80),
  url: urlHttp,
  agenda: agendaEsquema,
  login: z.object({
    url_login: urlHttp.optional(),         // página para fazer login (padrão: a url da automação)
    logado_se: condicaoEsquema.optional(),
    deslogado_se: condicaoEsquema.optional(),
  }).strict().optional(),
  limites: z.object({
    timeout_etapa_ms: z.number().int().min(1000).max(600_000).default(30_000),
    tentativas: z.number().int().min(1).max(10).default(3),
    tempo_max_execucao_ms: z.number().int().min(10_000).max(3_600_000).default(600_000),
    // Intervalo entre tentativas: começa em backoff_inicial_ms e triplica até backoff_max_ms.
    backoff_inicial_ms: z.number().int().min(100).max(600_000).default(5_000),
    backoff_max_ms: z.number().int().min(100).max(3_600_000).default(120_000),
    // Quanto tempo esperar a internet voltar antes de desistir.
    espera_conexao_max_ms: z.number().int().min(1_000).max(3_600_000).default(600_000),
    // Depois de N execuções seguidas com falha, a automação se pausa sozinha.
    falhas_para_pausar: z.number().int().min(1).max(50).default(3),
    // Vale para todos os passos: se o elemento não existir, pula para o próximo.
    pular_se_nao_encontrar: z.boolean().default(false),
    // (Antigo, não é mais usado: o passo opcional espera o tempo normal do passo.
    //  Fica aqui para automações salvas com ele continuarem válidas.)
    espera_passo_opcional_ms: z.number().int().min(500).max(120_000).default(8_000),
    // Quantos passos seguidos podem ser pulados antes de considerar falha.
    max_passos_pulados: z.number().int().min(1).max(10).default(2),
  }).strict().prefault({}),
  navegador: z.object({
    visivel: z.boolean().default(true),
  }).strict().prefault({}),
  etapas: z.array(etapaEsquema).min(1, { error: 'A automação precisa de pelo menos uma etapa' }),
  // Obrigatório: nunca considerar sucesso só porque um botão foi clicado.
  sucesso_se: condicaoEsquema,
}).strict();

// Valida e devolve { ok: true, dados } ou { ok: false, erros: ['etapas.2.seletor: ...'] }.
// "dados" já vem com os valores padrão preenchidos.
export function validarAutomacao(entrada) {
  const r = automacaoEsquema.safeParse(entrada);
  if (r.success) return { ok: true, dados: r.data };
  return {
    ok: false,
    erros: r.error.issues.map(formatarErro),
    // Versão "por campo", para o painel marcar em vermelho o campo exato.
    problemas: r.error.issues.map((i) => ({ caminho: i.path.map(String).join('.'), mensagem: i.message })),
  };
}

function formatarErro(issue) {
  // Mostra "etapa 3" (contando de 1) em vez de "etapas.2", mais fácil de ler.
  const partes = issue.path.map((p, i) =>
    issue.path[i - 1] === 'etapas' && typeof p === 'number' ? `etapa ${p + 1}` : p,
  ).filter((p, i) => !(p === 'etapas' && typeof issue.path[i + 1] === 'number'));
  const onde = partes.length ? partes.join(' › ') : '(raiz)';
  return `${onde}: ${issue.message}`;
}
