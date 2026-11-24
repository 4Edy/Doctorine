import { describe, expect, it } from 'vitest';
import { avisosEmMarkdown } from './avisos.js';

describe('avisosEmMarkdown', () => {
  it('agrupa por tipo e mostra original, tradução e motivo', () => {
    const md = avisosEmMarkdown([
      {
        id: 'aaaaaaaaaaaaaaaa',
        en: '[[F1]] may cause bleeding.',
        pt: 'O [[F1]] pode causar sangramento.',
        p: [
          {
            gravidade: 'aviso',
            tipo: 'genero',
            detalhe: 'artigo antes de marcador de fármaco: "O [[F1]]"',
          },
        ],
      },
      {
        id: 'bbbbbbbbbbbbbbbb',
        en: 'x'.repeat(50),
        pt: 'y',
        p: [
          {
            gravidade: 'aviso',
            tipo: 'proporcao',
            detalhe: 'tradução com 2% do tamanho do original',
          },
          { gravidade: 'aviso', tipo: 'genero', detalhe: 'artigo' },
        ],
      },
    ]);
    expect(md).toMatch(/2 texto\(s\)/);
    expect(md).toMatch(/## Artigo antes de nome de fármaco .*\(2\)/);
    expect(md).toMatch(/## Tamanho muito diferente do original \(1\)/);
    expect(md).toContain('`aaaaaaaaaaaaaaaa`');
    expect(md).toContain('  - PT: O [[F1]] pode causar sangramento.');
    expect(md).not.toMatch(/## Tradução em branco/);
  });
  it('sem avisos, só o cabeçalho', () => {
    expect(avisosEmMarkdown([])).toMatch(/0 texto\(s\)/);
  });
});
