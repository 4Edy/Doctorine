import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { criarGlossario } from './glossario.js';
import { Memoria } from './memoria.js';
import {
  agruparPorPadrao,
  aplicarPorPadrao,
  dividirFrases,
  montarLoteDePadroes,
  padroesPendentes,
  relatorioDePadroes,
  relatorioEmMarkdown,
} from './padroes.js';
import { criarProtetor } from './protecao.js';
import { extrairUnidades, idDoTexto } from './textos.js';

const g = criarGlossario({
  versao: 1,
  termos: [{ en: 'bleeding', pt: 'sangramento', status: 'aprovado' }],
});
const protetor = criarProtetor([
  { id: 'DDInter1', nome: 'Warfarin' },
  { id: 'DDInter2', nome: 'Aspirin' },
  { id: 'DDInter3', nome: 'Ibuprofen' },
]);
const unidades = extrairUnidades({
  textos: [
    { id: 1, nivel: 'Major', texto: 'Warfarin may cause bleeding when used with Aspirin.' },
    { id: 2, nivel: 'Minor', texto: 'Ibuprofen may cause bleeding when used with Warfarin.' },
    { id: 3, nivel: 'Moderate', texto: 'Aspirin may cause bleeding when used with Ibuprofen.' },
    { id: 4, nivel: 'Minor', texto: 'Monitor the patient.' },
  ],
  manejo: [],
  alimentos: [],
  doencas: [],
});
const memoria = () => new Memoria(join(mkdtempSync(join(tmpdir(), 'p-')), 'm.jsonl'));
const meta = { modelo: 'chat', data: '2026-11-21' };
const PADRAO = '[[F1]] may cause bleeding when used with [[F2]].';

describe('agruparPorPadrao', () => {
  it('junta textos que só diferem nos nomes; o grupo herda a maior gravidade', () => {
    const grupos = agruparPorPadrao(unidades, protetor);
    expect(grupos).toHaveLength(2);
    const [maior, sozinho] = grupos;
    expect(maior?.texto).toBe(PADRAO);
    expect(maior?.id).toBe(idDoTexto(PADRAO));
    expect(maior?.unidades).toHaveLength(3);
    expect(maior?.prioridade).toBe(0);
    // texto sem nome de fármaco: o id do padrão é o id da própria unidade
    expect(sozinho?.texto).toBe('Monitor the patient.');
    expect(sozinho?.id).toBe(sozinho?.unidades[0]?.id);
  });
  it('ordena por gravidade e, dentro dela, pelos padrões que cobrem mais textos', () => {
    const u = extrairUnidades({
      textos: [
        { id: 1, nivel: 'Minor', texto: 'Warfarin a. Aspirin a.' },
        { id: 2, nivel: 'Minor', texto: 'Aspirin a. Warfarin a.' },
        { id: 3, nivel: 'Minor', texto: 'Other text.' },
        { id: 4, nivel: 'Major', texto: 'Other major text.' },
      ],
      manejo: [],
      alimentos: [],
      doencas: [],
    });
    const grupos = agruparPorPadrao(u, protetor);
    expect(grupos.map((x) => x.unidades.length)).toEqual([1, 2, 1]);
    expect(grupos[0]?.prioridade).toBe(0);
  });
});

describe('padroesPendentes', () => {
  it('só traz o padrão que ainda tem texto sem tradução', () => {
    const m = memoria();
    const grupos = agruparPorPadrao(unidades, protetor);
    expect(padroesPendentes(grupos, m)).toHaveLength(2);
    const p = grupos[0];
    for (const u of p?.unidades ?? []) m.registrarRascunho(u.id, 'x', { glossario: 'g', ...meta });
    expect(padroesPendentes(grupos, m).map((x) => x.texto)).toEqual(['Monitor the patient.']);
  });
});

describe('montarLoteDePadroes', () => {
  it('um item por padrão, com o id do padrão, quantos textos cobre e a regra de responder por id', () => {
    const lote = montarLoteDePadroes(agruparPorPadrao(unidades, protetor), g);
    expect(lote.itens.map((i) => [i.en, i.n])).toEqual([
      [PADRAO, 3],
      ['Monitor the patient.', 1],
    ]);
    expect(lote.itens[0]?.id).toBe(idDoTexto(PADRAO));
    expect(lote.regras).toMatch(/"id"/);
    expect(lote.glossario).toEqual([{ en: 'bleeding', pt: 'sangramento' }]);
    expect(JSON.stringify(lote)).not.toMatch(/Warfarin|Aspirin|Ibuprofen/);
  });
});

describe('aplicarPorPadrao', () => {
  const grupos = agruparPorPadrao(unidades, protetor);
  const id = idDoTexto(PADRAO);
  const pt = '[[F1]] pode causar sangramento quando usado com [[F2]].';

  it('grava a mesma tradução como nao-revisado em todos os textos do padrão', () => {
    const m = memoria();
    const r = aplicarPorPadrao(grupos, [{ id, pt }], m, g, meta);
    expect(r).toMatchObject({ gravados: 3, padroes: 1, protegidos: 0, iguais: 0 });
    expect(r.rejeitados).toEqual([]);
    for (const u of grupos[0]?.unidades ?? []) {
      expect(m.estado(u.id)).toMatchObject({ pt, status: 'nao-revisado', modelo: 'chat' });
    }
  });
  it('rejeita o padrão inteiro quando perde marcador, sem gravar nenhum texto', () => {
    const m = memoria();
    const r = aplicarPorPadrao(
      grupos,
      [{ id, pt: 'A varfarina causa sangramento com [[F2]].' }],
      m,
      g,
      meta,
    );
    expect(r.gravados).toBe(0);
    expect(r.rejeitados.map((x) => x.id)).toEqual([id]);
    expect(m.tamanho).toBe(0);
  });
  it('rejeita termo aprovado do glossário que faltou', () => {
    const r = aplicarPorPadrao(
      grupos,
      [{ id, pt: '[[F1]] pode causar hemorragia quando usado com [[F2]].' }],
      memoria(),
      g,
      meta,
    );
    expect(r.rejeitados[0]?.problemas.map((p) => p.tipo)).toContain('glossario');
  });
  it('não sobrescreve texto revisado ou corrigido; troca rascunho; ignora o que já é igual', () => {
    const m = memoria();
    const [a, b, c] = grupos[0]?.unidades ?? [];
    m.registrarRascunho(a?.id as string, 'rascunho antigo', { glossario: g.id, ...meta });
    m.registrarRascunho(b?.id as string, pt, { glossario: g.id, ...meta });
    m.registrarRascunho(c?.id as string, 'revisado', { glossario: g.id, ...meta });
    m.aprovar(c?.id as string, { glossario: g.id, data: meta.data });
    const r = aplicarPorPadrao(grupos, [{ id, pt }], m, g, meta);
    expect(r).toMatchObject({ gravados: 1, iguais: 1, protegidos: 1, padroes: 1 });
    expect(m.estado(a?.id as string)).toMatchObject({ pt, seq: 2 });
    expect(m.estado(c?.id as string)?.status).toBe('revisado');
  });
  it('id de padrão desconhecido e repetição na resposta', () => {
    const r = aplicarPorPadrao(
      grupos,
      [
        { id, pt },
        { id, pt },
        { id: 'f'.repeat(16), pt: 'x' },
      ],
      memoria(),
      g,
      meta,
    );
    expect(r.desconhecidos).toEqual(['f'.repeat(16)]);
    expect(r.rejeitados.map((x) => x.problemas[0]?.detalhe)).toEqual([
      'traduzido mais de uma vez na resposta',
    ]);
    expect(r.gravados).toBe(3);
  });
});

describe('dividirFrases', () => {
  it('divide em frases sem cortar abreviações nem decimais', () => {
    expect(dividirFrases('Monitor INR. Avoid use (e.g. in elderly). Dose 2.5 mg is safe!')).toEqual(
      ['Monitor INR.', 'Avoid use (e.g. in elderly).', 'Dose 2.5 mg is safe!'],
    );
    expect(dividirFrases('Use St. John wort carefully. Stop.')).toEqual([
      'Use St. John wort carefully.',
      'Stop.',
    ]);
  });
});

describe('relatorioDePadroes', () => {
  it('conta textos e padrões por gravidade, só o que falta e a cobertura', () => {
    const m = memoria();
    const grupos = agruparPorPadrao(unidades, protetor);
    const r = relatorioDePadroes(grupos, m);
    expect(r.total).toMatchObject({
      textos: 4,
      padroes: 2,
      textosSemTraducao: 4,
      padroesSemTraducao: 2,
    });
    expect(r.linhas[0]).toMatchObject({ nivel: 'Major', textos: 3, padroes: 1 });
    expect(r.cobertura).toEqual([{ padroes: 2, textos: 4 }]);
    expect(r.frases.total).toBe(2);
    const md = relatorioEmMarkdown(r);
    expect(md).toMatch(/bastam 2 traduções/);
    expect(md).toContain(PADRAO);
  });
});
