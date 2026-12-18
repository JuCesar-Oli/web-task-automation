// Converte entre o arquivo YAML (que você edita) e o objeto validado.
import YAML from 'yaml';
import { validarAutomacao } from './esquema.js';

export function lerYaml(texto) {
  let bruto;
  try {
    bruto = YAML.parse(texto);
  } catch (e) {
    // Erro de sintaxe (indentação, aspas...) — mostra a linha.
    const linha = e.linePos?.[0]?.line;
    return { ok: false, erros: [`YAML mal formatado${linha ? ` (linha ${linha})` : ''}: ${e.message.split('\n')[0]}`] };
  }
  if (bruto === null || typeof bruto !== 'object' || Array.isArray(bruto)) {
    return { ok: false, erros: ['O arquivo precisa descrever UMA automação (campos nome, url, agenda, etapas...)'] };
  }
  return validarAutomacao(bruto);
}

export function paraYaml(automacao) {
  return YAML.stringify(automacao, { lineWidth: 0 });
}
