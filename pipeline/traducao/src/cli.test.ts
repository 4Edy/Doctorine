import {
  appendFileSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { executar } from './cli.js';
import { criarProcessado } from './fixtures.js';
import { Memoria } from './memoria.js';

const real = join(
  fileURLToPath(new URL('.', import.meta.url)),
  '..',
  '..',
  '..',
  'data',
  'traducao',
  'glossario.json',
);

let raiz: string;
let saida: string[];
beforeEach(() => {
  raiz = mkdtempSync(join(tmpdir(), 'cli-'));
  criarProcessado(raiz);
  mkdirSync(join(raiz, 'data', 'traducao'), { recursive: true });
  copyFileSync(real, join(raiz, 'data', 'traducao', 'glossario.json'));
  saida = [];
  vi.spyOn(console, 'log').mockImplementation((...a) => void saida.push(a.join(' ')));
});
afterEach(() => vi.restoreAllMocks());
const rodar = (...a: string[]) => executar([...a, '--raiz', raiz]);
const texto = () => saida.join('\n');

describe('CLI do P8', () => {
  it('glossario não precisa dos dados', async () => {
    expect(await rodar('glossario')).toBe(0);
    expect(texto()).toMatch(/glossário v1/);
  });
  it('extrair grava as unidades; status conta tudo como sem tradução', async () => {
    expect(await rodar('extrair')).toBe(0);
    expect(texto()).toMatch(/\d+ textos distintos/);
    saida.length = 0;
    expect(await rodar('status')).toBe(0);
    expect(texto()).toMatch(/Interações graves revisadas: 0 de 2/);
  });
  it('exportar → traduzir fora → importar → validar → status, tudo ligado pelo id', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const [arq] = readdirSync(dir);
    const lote = JSON.parse(readFileSync(join(dir, arq as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    // os nomes de fármaco saem do lote como marcadores
    expect(lote.itens.some((i) => i.en.includes('[[F1]]'))).toBe(true);
    expect(JSON.stringify(lote)).not.toContain('Warfarin');
    const trad = lote.itens.map((i) => ({
      id: i.id,
      pt: i.en
        .replace(
          'Coadministration of [[F1]] with [[F2]] may increase the risk of angioedema.',
          'A coadministração de [[F1]] com [[F2]] pode aumentar o risco de angioedema.',
        )
        .replace(
          '[[F1]] may cause bleeding when used with other drugs.',
          '[[F1]] pode causar sangramento quando usado com outros medicamentos.',
        ),
    }));
    const resp = join(raiz, 'resposta.json');
    writeFileSync(resp, JSON.stringify({ itens: trad }));
    saida.length = 0;
    // os textos que não foram traduzidos de verdade (ficaram em inglês) passam: só os marcadores importam
    expect(await rodar('importar', resp, '--modelo', 'chat')).toBe(0);
    expect(texto()).toMatch(/gravados: \d+; rejeitados: 0/);
    const mem = new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl'));
    expect(mem.tamanho).toBe(lote.itens.length);
    expect([...mem.todos()].every((e) => e.status === 'nao-revisado' && e.modelo === 'chat')).toBe(
      true,
    );
    expect(await rodar('validar')).toBe(0);
    saida.length = 0;
    await rodar('status');
    expect(texto()).toMatch(/Não revisado/);
  });
  it('importar rejeita tradução que perdeu o nome do fármaco e sai com 1', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0] as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    const alvo = lote.itens.find((i) => i.en.includes('[[F1]]')) as { id: string };
    const resp = join(raiz, 'r.json');
    writeFileSync(resp, JSON.stringify([{ id: alvo.id, pt: 'A varfarina causa sangramento.' }]));
    expect(await rodar('importar', resp)).toBe(1);
    expect(texto()).toMatch(/rejeitados: 1/);
    expect(
      new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl')).estado(alvo.id),
    ).toBeUndefined();
  });
  it('validar sai com 1 quando a memória tem tradução com marcador errado', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0] as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    const alvo = lote.itens.find((i) => i.en.includes('[[F1]]')) as { id: string };
    appendFileSync(
      join(raiz, 'data', 'traducao', 'memoria.jsonl'),
      JSON.stringify({
        id: alvo.id,
        seq: 1,
        pt: 'sem marcador',
        status: 'nao-revisado',
        origem: 'ia',
        modelo: 'x',
        glossario: 'g',
        data: '2026-11-16',
        nota: null,
      }) + '\n',
    );
    expect(await rodar('validar')).toBe(1);
    expect(texto()).toMatch(/erro .*marcadores de fármaco diferem/);
  });
  it('importar resolve caminho relativo a partir da raiz e avisa quando o arquivo não existe', async () => {
    await expect(rodar('importar', 'nao-existe.json')).rejects.toThrow(
      /arquivo não encontrado: .*nao-existe\.json/,
    );
    writeFileSync(join(raiz, 'vazio.json'), '[]');
    const antes = process.cwd();
    process.chdir(tmpdir()); // como o pnpm --filter, que roda numa pasta diferente da raiz
    try {
      expect(await rodar('importar', 'vazio.json')).toBe(0);
    } finally {
      process.chdir(antes);
    }
  });
  it('comparar grava o arquivo com inglês e português lado a lado, com os nomes restaurados', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0] as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    const alvo = lote.itens.find((i) => i.en.startsWith('[[F1]] may cause bleeding')) as {
      id: string;
    };
    const resp = join(raiz, 'c.json');
    writeFileSync(
      resp,
      JSON.stringify([
        { id: alvo.id, pt: '[[F1]] pode causar sangramento quando usado com outros medicamentos.' },
      ]),
    );
    await rodar('importar', resp);
    expect(await rodar('comparar')).toBe(0);
    const md = readFileSync(join(raiz, 'data', 'traducao', 'comparacao.md'), 'utf8');
    expect(md).toContain('**EN:** Warfarin may cause bleeding');
    expect(md).toContain('**PT:** Warfarin pode causar sangramento');
  });
  it('exportar grava também o .txt para colar no chat e pede a resposta por id (é só por ele que importar liga)', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    expect(readdirSync(dir).sort()).toEqual(['lote-0001.json', 'lote-0001.txt']);
    const prompt = readFileSync(join(dir, 'lote-0001.txt'), 'utf8');
    expect(prompt).toMatch(/\[\{"id": "<id do item, copiado exatamente>"/);
    expect(prompt).toContain('Itens (JSON):');
    expect(prompt).toContain('[[F1]] may cause bleeding when used with other drugs.');
    expect(prompt).not.toContain('Warfarin');
  });
  it('padroes mede; exportar --padroes junta textos que só diferem nos nomes; importar espalha a tradução', async () => {
    const dirSite = join(raiz, 'data', 'processed', 'ddinter-site', '333333333333');
    const extra = ['Ethanol', 'Moexipril'].map((nome, k) => ({
      id: 11 + k,
      nivel: 'Moderate',
      texto: `${nome} may cause bleeding when used with other drugs.`,
      mecanismos: [],
      proveniencia: { arquivo: 'severity_2.csv', linha: 2 + k },
    }));
    appendFileSync(
      join(dirSite, 'textos-interacao.jsonl'),
      extra.map((x) => JSON.stringify(x)).join('\n') + '\n',
    );
    expect(await rodar('padroes')).toBe(0);
    // 7 textos distintos, 5 padrões: os 3 textos "... may cause bleeding ..." viram um só
    expect(texto()).toMatch(/\| Total \| 7 \| 5 \| 7 \| 5 \|/);
    expect(texto()).toMatch(/bastam 5 traduções/);
    const md = readFileSync(join(raiz, 'data', 'traducao', 'padroes.md'), 'utf8');
    expect(md).toContain('[[F1]] may cause bleeding when used with other drugs.');
    saida.length = 0;

    await rodar('exportar', '--padroes', '--limite', '50');
    expect(texto()).toMatch(/\d+ padrões \(cobrem \d+ textos\)/);
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, 'lote-0001.json'), 'utf8')) as {
      itens: Array<{ id: string; en: string; n: number }>;
    };
    const padrao = lote.itens.find((i) =>
      i.en.startsWith('[[F1]] may cause bleeding when used with other drugs'),
    ) as { id: string; n: number };
    expect(padrao.n).toBe(3);

    const resp = join(raiz, 'padroes.json');
    writeFileSync(
      resp,
      JSON.stringify([
        {
          id: padrao.id,
          pt: '[[F1]] pode causar sangramento quando usado com outros medicamentos.',
        },
      ]),
    );
    saida.length = 0;
    expect(await rodar('importar', resp, '--modelo', 'chat')).toBe(0);
    expect(texto()).toMatch(/gravados: 3; rejeitados: 0/);
    expect(texto()).toMatch(/padrões aceitos: 1/);
    const mem = new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl'));
    expect(mem.tamanho).toBe(3);
    expect([...mem.todos()].every((e) => e.status === 'nao-revisado')).toBe(true);
    expect(await rodar('validar')).toBe(0);

    // o texto de um membro mostra o nome dele de volta
    await rodar('comparar');
    const cmp = readFileSync(join(raiz, 'data', 'traducao', 'comparacao.md'), 'utf8');
    expect(cmp).toContain('**PT:** Ethanol pode causar sangramento');
    expect(cmp).toContain('**PT:** Moexipril pode causar sangramento');
    // o que já está traduzido não volta na fila de padrões
    saida.length = 0;
    await rodar('exportar', '--padroes', '--limite', '50');
    const outro = JSON.parse(readFileSync(join(dir, 'lote-0002.json'), 'utf8')) as {
      itens: Array<{ id: string }>;
    };
    expect(outro.itens.some((i) => i.id === padrao.id)).toBe(false);
  });
  it('importar rejeita o padrão que perdeu o marcador e não grava nenhum texto dele', async () => {
    await rodar('exportar', '--padroes', '--limite', '50');
    const lote = JSON.parse(
      readFileSync(join(raiz, 'data', 'traducao', 'lotes', 'lote-0001.json'), 'utf8'),
    ) as { itens: Array<{ id: string; en: string }> };
    const alvo = lote.itens.find((i) => i.en.includes('[[F1]]')) as { id: string };
    const resp = join(raiz, 'ruim.json');
    writeFileSync(resp, JSON.stringify([{ id: alvo.id, pt: 'Sangramento sem nome.' }]));
    expect(await rodar('importar', resp)).toBe(1);
    expect(texto()).toMatch(/rejeitados: 1/);
    expect(new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl')).tamanho).toBe(0);
  });
  it('rascunhar exige a chave da API; comando desconhecido sai com 2', async () => {
    const chave = process.env['ANTHROPIC_API_KEY'];
    delete process.env['ANTHROPIC_API_KEY'];
    await expect(rodar('rascunhar')).rejects.toThrow(/ANTHROPIC_API_KEY/);
    if (chave !== undefined) process.env['ANTHROPIC_API_KEY'] = chave;
    delete process.env['GEMINI_API_KEY'];
    await expect(rodar('rascunhar', '--provedor', 'gemini')).rejects.toThrow(/GEMINI_API_KEY/);
    await expect(rodar('rascunhar', '--provedor', 'xyz')).rejects.toThrow(/--provedor/);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await rodar('xyz')).toBe(2);
  });
});
