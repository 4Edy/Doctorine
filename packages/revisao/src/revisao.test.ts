import { describe, expect, it } from 'vitest';
import {
  esquemaPacote,
  esquemaRevisoes,
  ordenarFila,
  progresso,
  reprotegerNomes,
  type ItemDeRevisao,
} from './index.js';

const item = (over: Partial<ItemDeRevisao> & { id: string }): ItemDeRevisao => ({
  seq: 1,
  nivel: 'Major',
  en: 'x',
  pt: 'y',
  status: 'nao-revisado',
  nomes: {},
  avisos: [],
  ...over,
});

describe('esquemas', () => {
  it('pacote: aceita o formato e preenche nomes e avisos', () => {
    const r = esquemaPacote.parse({
      versao: 1,
      geradoEm: '2026-11-24',
      glossario: 'abc',
      itens: [
        {
          id: '0123456789abcdef',
          seq: 1,
          nivel: 'Major',
          en: 'a',
          pt: 'b',
          status: 'nao-revisado',
        },
      ],
    });
    expect(r.itens[0]?.nomes).toEqual({});
    expect(r.itens[0]?.avisos).toEqual([]);
  });
  it('pacote: recusa id fora do formato e pacote vazio', () => {
    expect(
      esquemaPacote.safeParse({ versao: 1, geradoEm: '2026-11-24', glossario: 'g', itens: [] })
        .success,
    ).toBe(false);
    expect(
      esquemaPacote.safeParse({
        versao: 1,
        geradoEm: '2026-11-24',
        glossario: 'g',
        itens: [{ id: 'xyz', seq: 1, nivel: 'Major', en: 'a', pt: 'b', status: 'revisado' }],
      }).success,
    ).toBe(false);
  });
  it('revisões: corrigir exige o texto novo; pular e aprovar não', () => {
    const base = { versao: 1, revisor: 'Ana Souza', feitoEm: '2026-11-24' };
    const id = '0123456789abcdef';
    expect(
      esquemaRevisoes.safeParse({ ...base, itens: [{ decisao: 'corrigir', id, seq: 1 }] }).success,
    ).toBe(false);
    expect(
      esquemaRevisoes.safeParse({
        ...base,
        itens: [
          { decisao: 'aprovar', id, seq: 1 },
          { decisao: 'pular', id, seq: 1, nota: 'ver com o médico' },
          { decisao: 'corrigir', id, seq: 1, pt: 'texto novo' },
        ],
      }).success,
    ).toBe(true);
  });
  it('revisões: exige nome do revisor', () => {
    expect(
      esquemaRevisoes.safeParse({
        versao: 1,
        revisor: ' ',
        feitoEm: '2026-11-24',
        itens: [{ decisao: 'aprovar', id: '0123456789abcdef', seq: 1 }],
      }).success,
    ).toBe(false);
  });
});

describe('reprotegerNomes', () => {
  const nomes = { F1: 'varfarina', F2: 'ácido acetilsalicílico' };
  it('troca os nomes por marcadores, sem diferenciar maiúscula', () => {
    expect(reprotegerNomes('A Varfarina com ácido acetilsalicílico.', nomes)).toBe(
      'A [[F1]] com [[F2]].',
    );
  });
  it('só palavra inteira', () => {
    expect(reprotegerNomes('varfarinas e antivarfarina', nomes)).toBe('varfarinas e antivarfarina');
  });
  it('nome mais longo primeiro', () => {
    expect(
      reprotegerNomes('ácido acetilsalicílico e ácido', {
        F1: 'ácido',
        F2: 'ácido acetilsalicílico',
      }),
    ).toBe('[[F2]] e [[F1]]');
  });
  it('nome apagado na edição simplesmente não volta (a conferência de marcadores acusa)', () => {
    expect(reprotegerNomes('A varfarina aumenta o risco.', nomes)).toBe(
      'A [[F1]] aumenta o risco.',
    );
    expect(reprotegerNomes('O fármaco aumenta o risco.', nomes)).toBe('O fármaco aumenta o risco.');
  });
  it('nomes com caracteres especiais', () => {
    expect(reprotegerNomes('uso de sulfa (trimetoprima)', { F1: 'sulfa (trimetoprima)' })).toBe(
      'uso de [[F1]]',
    );
  });
  it('mesmo nome com vários marcadores: ocorrências recebem os marcadores em ordem', () => {
    expect(
      reprotegerNomes('varfarina com varfarina e heparina', {
        F1: 'varfarina',
        F2: 'heparina',
        F3: 'varfarina',
      }),
    ).toBe('[[F1]] com [[F3]] e [[F2]]');
  });
  it('sem nomes, devolve o texto', () => {
    expect(reprotegerNomes('texto', {})).toBe('texto');
  });
});

describe('fila', () => {
  it('gravidade, depois avisos primeiro, depois id', () => {
    const fila = ordenarFila([
      item({ id: 'c', nivel: 'Minor' }),
      item({ id: 'b', nivel: 'Major' }),
      item({ id: 'a', nivel: 'Major' }),
      item({ id: 'd', nivel: 'Major', avisos: ['x'] }),
      item({ id: 'e', nivel: 'Moderate' }),
    ]);
    expect(fila.map((i) => i.id)).toEqual(['d', 'a', 'b', 'e', 'c']);
  });
  it('progresso: pular não conta', () => {
    const itens = [item({ id: 'a' }), item({ id: 'b' }), item({ id: 'c' })];
    const p = progresso(
      itens,
      new Map([
        ['a', 'aprovar'],
        ['b', 'pular'],
      ] as const),
    );
    expect(p).toEqual({ total: 3, feitos: 1, restantes: 2 });
  });
});
