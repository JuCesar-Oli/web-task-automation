// Regras fixas: para cada tipo de erro, o que fazer. Nada de "decidir na hora".
import { TIPOS } from './erros.js';

// repetir: vale a pena tentar de novo?
// esperarConexao: antes de repetir, esperar a internet/site voltar?
const POLITICA = {
  // Problemas passageiros → tenta de novo (com limite).
  [TIPOS.SEM_INTERNET]:          { repetir: true,  esperarConexao: true },
  [TIPOS.SITE_FORA]:             { repetir: true,  esperarConexao: true },
  [TIPOS.TIMEOUT]:               { repetir: true,  esperarConexao: false },
  [TIPOS.NAVEGADOR_QUEBROU]:     { repetir: true,  esperarConexao: false },
  [TIPOS.ELEMENTO_DESABILITADO]: { repetir: true,  esperarConexao: false }, // botão que não responde
  [TIPOS.ELEMENTO_INVISIVEL]:    { repetir: true,  esperarConexao: false },
  // O clique pode ter funcionado; ao repetir, as etapas perigosas
  // são protegidas por "ja_concluido_se".
  [TIPOS.VERIFICACAO_FALHOU]:    { repetir: true,  esperarConexao: false },
  [TIPOS.ERRO_INESPERADO]:       { repetir: true,  esperarConexao: false },
  PERFIL_EM_USO:                 { repetir: true,  esperarConexao: false }, // outra execução está usando o navegador

  // Problemas que repetir não resolve → para e avisa.
  [TIPOS.ELEMENTO_NAO_ENCONTRADO]: { repetir: false }, // página mudou: precisa de você
  [TIPOS.ELEMENTO_AMBIGUO]:        { repetir: false },
  [TIPOS.SESSAO_EXPIRADA]:         { repetir: false }, // precisa de login manual
  [TIPOS.TEMPO_ESGOTADO]:          { repetir: false },
  INTERROMPIDA:                    { repetir: false },
};

export function politicaPara(tipo) {
  return POLITICA[tipo] ?? { repetir: false };
}

// Intervalo progressivo (exponential backoff): 5s, 15s, 45s... até o máximo.
export function calcularEspera(tentativaQueFalhou, { inicial, maximo, fator = 3 }) {
  return Math.min(maximo, inicial * fator ** (tentativaQueFalhou - 1));
}

// Espera que pode ser cancelada (para "parar agora" não ficar preso no backoff).
export function dormir(ms, sinal) {
  return new Promise((resolver, rejeitar) => {
    if (sinal?.aborted) return rejeitar(sinal.reason);
    const t = setTimeout(() => { sinal?.removeEventListener('abort', aoAbortar); resolver(); }, ms);
    function aoAbortar() { clearTimeout(t); rejeitar(sinal.reason); }
    sinal?.addEventListener('abort', aoAbortar, { once: true });
  });
}
