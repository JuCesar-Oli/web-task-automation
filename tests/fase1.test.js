import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { validarAutomacao } from '../src/automacoes/esquema.js';
import { lerYaml, paraYaml } from '../src/automacoes/yaml.js';
import { abrirBanco } from '../src/banco/conexao.js';
import { migracoes } from '../src/banco/migracoes.js';
import { criarRepositorioAutomacoes, ErroValidacao } from '../src/banco/automacoes.js';

const exemploYaml = fs.readFileSync(new URL('../exemplos/minha-tarefa.yaml', import.meta.url), 'utf8');

function base() {
  return {
    nome: 'Teste',
    url: 'https://exemplo.com',
    agenda: { dias: ['seg'], horarios: ['08:00'] },
    etapas: [{ acao: 'abrir_url' }],
    sucesso_se: { texto: 'ok' },
  };
}

describe('esquema', () => {
  test('aceita o mínimo e preenche padrões', () => {
    const r = validarAutomacao(base());
    assert.equal(r.ok, true, r.erros?.join('\n'));
    assert.equal(r.dados.agenda.fuso, 'America/Sao_Paulo');
    assert.equal(r.dados.limites.tentativas, 3);
    assert.equal(r.dados.limites.timeout_etapa_ms, 30000);
    assert.equal(r.dados.navegador.visivel, true);
    assert.equal(r.dados.etapas[0].perigosa, false);
  });

  const casosInvalidos = [
    ['URL sem http', (c) => { c.url = 'exemplo.com'; }, /url/],
    ['horário inválido', (c) => { c.agenda.horarios = ['25:00']; }, /HH:MM/],
    ['horário repetido', (c) => { c.agenda.horarios = ['08:00', '08:00']; }, /repetidos/],
    ['dia inválido', (c) => { c.agenda.dias = ['segunda']; }, /Dia inválido/],
    ['fuso desconhecido', (c) => { c.agenda.fuso = 'Marte/Base'; }, /Fuso/],
    ['fim antes do início', (c) => { c.agenda.inicio = '2027-01-10'; c.agenda.fim = '2027-01-01'; }, /fim/],
    ['sem etapas', (c) => { c.etapas = []; }, /pelo menos uma etapa/],
    ['clicar sem seletor', (c) => { c.etapas.push({ acao: 'clicar' }); }, /etapa 2 › seletor/],
    ['preencher sem valor', (c) => { c.etapas.push({ acao: 'preencher', seletor: '#x' }); }, /valor/],
    ['ação desconhecida', (c) => { c.etapas.push({ acao: 'pular' }); }, /Ação inválida/],
    ['perigosa sem verificação', (c) => { c.etapas.push({ acao: 'clicar', seletor: '#x', perigosa: true }); }, /ja_concluido_se/],
    ['condição com dois tipos', (c) => { c.sucesso_se = { texto: 'a', elemento: '#b' }; }, /exatamente um/],
    ['sem condição de sucesso', (c) => { delete c.sucesso_se; }, /sucesso_se/],
    ['campo com erro de digitação', (c) => { c.etapas[0].seletr = '#x'; }, /seletr/],
  ];
  for (const [nome, mudar, esperado] of casosInvalidos) {
    test(`recusa: ${nome}`, () => {
      const c = base();
      mudar(c);
      const r = validarAutomacao(c);
      assert.equal(r.ok, false);
      assert.match(r.erros.join('\n'), esperado);
    });
  }
});

describe('yaml', () => {
  test('o exemplo do projeto é válido', () => {
    const r = lerYaml(exemploYaml);
    assert.equal(r.ok, true, r.erros?.join('\n'));
    assert.equal(r.dados.etapas.length, 5);
  });

  test('YAML quebrado mostra a linha', () => {
    const r = lerYaml('nome: x\n  url: [aberto');
    assert.equal(r.ok, false);
    assert.match(r.erros[0], /YAML mal formatado/);
  });

  test('exportar e importar de novo dá o mesmo resultado', () => {
    const { dados } = lerYaml(exemploYaml);
    assert.deepEqual(lerYaml(paraYaml(dados)).dados, dados);
  });
});

describe('banco', () => {
  const novoRepo = () => criarRepositorioAutomacoes(abrirBanco(':memory:'));

  test('cria desativada, na versão 1', () => {
    const repo = novoRepo();
    const a = repo.criar(base(), 'teste');
    assert.equal(a.status, 'desativada');
    assert.equal(a.versao, 1);
    assert.equal(repo.versoes(a.id).length, 1);
  });

  test('não salva configuração inválida', () => {
    const repo = novoRepo();
    assert.throws(() => repo.criar({ ...base(), url: 'x' }), ErroValidacao);
    assert.equal(repo.listar().length, 0);
  });

  test('nome é único (sem diferenciar maiúsculas)', () => {
    const repo = novoRepo();
    repo.criar(base());
    assert.throws(() => repo.criar({ ...base(), nome: 'TESTE' }), /UNIQUE/);
  });

  test('salvarPorNome atualiza e guarda versões; restaurar volta o conteúdo', () => {
    const repo = novoRepo();
    const c = base();
    assert.equal(repo.salvarPorNome(c, 'yaml').acao, 'criada');
    c.url = 'https://outro.com';
    const { acao, automacao } = repo.salvarPorNome(c, 'yaml');
    assert.equal(acao, 'atualizada');
    assert.equal(automacao.versao, 2);
    assert.equal(automacao.config.url, 'https://outro.com');

    const restaurada = repo.restaurarVersao(automacao.id, 1);
    assert.equal(restaurada.versao, 3);
    assert.equal(restaurada.config.url, 'https://exemplo.com');
    assert.equal(repo.versoes(automacao.id)[0].origem, 'restaurada da v1');
  });

  test('mudar status', () => {
    const repo = novoRepo();
    const a = repo.criar(base());
    assert.equal(repo.mudarStatus(a.id, 'ativa').status, 'ativa');
    assert.throws(() => repo.mudarStatus(a.id, 'voando'), /Status inválido/);
    assert.throws(() => repo.mudarStatus(999, 'ativa'), /não existe/);
  });

  test('migrações não rodam duas vezes', () => {
    const db = abrirBanco(':memory:');
    assert.equal(db.pragma('user_version', { simple: true }), migracoes.length);
  });
});
