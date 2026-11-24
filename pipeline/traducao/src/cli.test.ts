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
  it('validar --avisos resume por tipo e grava avisos.md com os textos', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0] as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    const alvo = lote.itens.find((i) => i.en.includes('[[F1]]')) as { id: string; en: string };
    // artigo antes do marcador gera aviso de gênero, não erro
    const resp = join(raiz, 'r.json');
    writeFileSync(
      resp,
      JSON.stringify([{ id: alvo.id, pt: alvo.en.replace('[[F1]]', 'o [[F1]]') }]),
    );
    await rodar('importar', resp);
    saida.length = 0;
    expect(await rodar('validar')).toBe(0);
    expect(texto()).toMatch(/com aviso: 1/);
    expect(texto()).toMatch(/avisos por tipo: .*genero 1/);
    expect(texto()).toMatch(/use --avisos/);
    saida.length = 0;
    expect(await rodar('validar', '--avisos')).toBe(0);
    const md = readFileSync(join(raiz, 'data', 'traducao', 'avisos.md'), 'utf8');
    expect(md).toContain(alvo.id);
    expect(md).toMatch(/## Artigo antes de nome de fármaco/);
  });
  it('revisão pelo app: exportar-revisao → decisões → importar-revisao grava revisado/corrigido com o revisor', async () => {
    await rodar('exportar', '--limite', '50');
    const dir = join(raiz, 'data', 'traducao', 'lotes');
    const lote = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0] as string), 'utf8')) as {
      itens: Array<{ id: string; en: string }>;
    };
    const comNomes = lote.itens.filter((i) => i.en.includes('[[F1]]'));
    const resp = join(raiz, 'rascunho.json');
    writeFileSync(
      resp,
      JSON.stringify(lote.itens.map((i) => ({ id: i.id, pt: i.en.replace(/^/, '') }))),
    );
    await rodar('importar', resp, '--modelo', 'chat');
    saida.length = 0;
    expect(await rodar('exportar-revisao', '--limite', '50')).toBe(0);
    const pasta = join(raiz, 'data', 'traducao', 'revisao');
    const arqPacote = join(pasta, readdirSync(pasta)[0] as string);
    const pacote = JSON.parse(readFileSync(arqPacote, 'utf8')) as {
      itens: Array<{
        id: string;
        seq: number;
        nivel: string;
        pt: string;
        nomes: Record<string, string>;
      }>;
    };
    expect(pacote.itens.length).toBe(lote.itens.length);
    // Major primeiro, e sem marcadores: os nomes aparecem escritos
    expect(pacote.itens[0]?.nivel).toBe('Major');
    expect(JSON.stringify(pacote)).not.toContain('[[F');
    const [a, b] = comNomes.map((x) => pacote.itens.find((i) => i.id === x.id)!);
    expect(a && b).toBeTruthy();
    const feitas = join(raiz, 'revisoes.json');
    const semNomes = pacote.itens.filter(
      (i) => i.id !== a!.id && i.id !== b!.id && Object.keys(i.nomes).length === 0,
    );
    const [ok, velho] = semNomes;
    expect(ok && velho).toBeTruthy();
    writeFileSync(
      feitas,
      JSON.stringify({
        versao: 1,
        revisor: 'Ana Souza',
        feitoEm: '2026-11-24',
        itens: [
          { decisao: 'aprovar', id: ok!.id, seq: ok!.seq },
          // corrigida com os nomes escritos: volta a marcador e fica "corrigido"
          {
            decisao: 'corrigir',
            id: b!.id,
            seq: b!.seq,
            pt: `${b!.pt} Revisado pela farmacêutica.`,
            nota: 'ajuste de redação',
          },
          // perdeu os nomes dos fármacos: rejeitada
          { decisao: 'corrigir', id: a!.id, seq: a!.seq, pt: 'Texto sem nome nenhum.' },
          // seq antigo: conflito
          { decisao: 'aprovar', id: velho!.id, seq: velho!.seq + 5 },
        ],
      }),
    );
    saida.length = 0;
    expect(await rodar('importar-revisao', feitas)).toBe(1);
    expect(texto()).toMatch(
      /revisor: Ana Souza; aprovados: 1; corrigidos: 1; pulados: 0; conflitos: 1; rejeitados: 1/,
    );
    const mem = new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl'));
    expect(mem.estado(ok!.id)).toMatchObject({
      status: 'revisado',
      origem: 'humano',
      revisor: 'Ana Souza',
    });
    const eb = mem.estado(b!.id)!;
    expect(eb).toMatchObject({
      status: 'corrigido',
      nota: 'ajuste de redação',
      revisor: 'Ana Souza',
    });
    expect(eb.pt).toContain('[[F1]]');
    expect(mem.historico(b!.id)).toHaveLength(2);
    expect(mem.estado(a!.id)?.status).toBe('nao-revisado');
    expect(mem.estado(velho!.id)?.status).toBe('nao-revisado');
    // importar de novo o mesmo arquivo não duplica: o seq já avançou
    saida.length = 0;
    await rodar('importar-revisao', feitas);
    expect(texto()).toMatch(/aprovados: 0; corrigidos: 0/);
    // o que já foi revisado sai do próximo pacote
    await rodar('exportar-revisao');
    const pasta2 = readdirSync(pasta).sort();
    const pacote2 = JSON.parse(readFileSync(join(pasta, pasta2[1] as string), 'utf8')) as {
      itens: Array<{ id: string }>;
    };
    expect(pacote2.itens.some((i) => i.id === ok!.id || i.id === b!.id)).toBe(false);
    expect(pacote2.itens.some((i) => i.id === a!.id)).toBe(true);
  });
  it('importar-revisao recusa arquivo fora do formato', async () => {
    writeFileSync(join(raiz, 'ruim.json'), JSON.stringify({ versao: 1, revisor: 'A', itens: [] }));
    await expect(rodar('importar-revisao', 'ruim.json')).rejects.toThrow(/ruim\.json/);
    await expect(rodar('importar-revisao', 'nao-existe.json')).rejects.toThrow(/não encontrado/);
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
  describe('rascunhar com várias chaves', () => {
    /** API de mentira: devolve o inglês do lote como "tradução" e anota chave e modelo de cada pedido. */
    function apiDeMentira(primeiro?: () => Response) {
      const pedidos: Array<{ chave: string; modelo: string }> = [];
      let primeira = true;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        pedidos.push({
          chave: (init.headers as Record<string, string>)['x-goog-api-key'] as string,
          modelo: /models\/([^:]+):/.exec(url)?.[1] as string,
        });
        if (primeira && primeiro !== undefined) {
          primeira = false;
          return primeiro();
        }
        const corpo = JSON.parse(init.body as string) as {
          contents: Array<{ parts: Array<{ text: string }> }>;
        };
        const itens = JSON.parse(
          (corpo.contents[0]?.parts[0]?.text as string).split('Itens (JSON):\n')[1] as string,
        ) as Array<{ i: number; en: string }>;
        const texto = JSON.stringify(itens.map((x) => ({ i: x.i, pt: x.en })));
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text: texto }] } }] }),
        );
      });
      return pedidos;
    }
    afterEach(() => vi.unstubAllGlobals());
    const guardarChaves = (...linhas: string[]) =>
      writeFileSync(join(raiz, 'data', 'traducao', 'chaves.txt'), linhas.join('\n') + '\n');

    it('lê as chaves de data/traducao/chaves.txt, troca de chave no limite e de modelo a cada lote', async () => {
      delete process.env['GEMINI_API_KEY'];
      guardarChaves('# contas do Gmail', 'AIza-segredo-1', '', '"AIza-segredo-2"');
      const pedidos = apiDeMentira(
        () =>
          new Response('{"error":{"details":[{"quotaId":"RequestsPerDayPerProject"}]}}', {
            status: 429,
          }),
      );
      expect(
        await rodar(
          'rascunhar',
          '--provedor',
          'gemini',
          '--modelo',
          'm1,m2',
          '--padroes',
          '--lote',
          '2',
          '--ate-acabar',
        ),
      ).toBe(0);
      expect(pedidos[0]).toEqual({ chave: 'AIza-segredo-1', modelo: 'm1' }); // bateu o limite do dia
      expect(pedidos[1]).toEqual({ chave: 'AIza-segredo-2', modelo: 'm1' }); // a outra conta assumiu
      expect(pedidos.map((p) => p.modelo)).toContain('m2'); // e o segundo modelo entrou no rodízio
      expect(texto()).toMatch(
        /2 chave\(s\) × 2 modelo\(s\) = 4 credencial\(is\); por padrão; até acabar/,
      );
      expect(texto()).toMatch(/chave 1 · m1: limite do dia; trocando/);
      expect(texto()).toMatch(/total: gravados 5, rejeitados 0/);
      expect(texto()).not.toContain('segredo'); // a chave nunca aparece na tela
      const mem = new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl'));
      expect(mem.tamanho).toBe(5);
      expect(
        [...mem.todos()].every(
          (e) => e.status === 'nao-revisado' && /^gemini:m[12]$/.test(e.modelo ?? ''),
        ),
      ).toBe(true);
      expect(await rodar('validar')).toBe(0);
    });
    it('aceita a lista de modelos com vírgula, com espaço ou com os dois (o PowerShell junta "a, b" em "a b")', async () => {
      delete process.env['GEMINI_API_KEY'];
      guardarChaves('AIza-segredo-1');
      for (const lista of ['m1,m2', 'm1 m2', 'm1, m2']) {
        saida.length = 0;
        apiDeMentira();
        // nenhuma resposta é aplicada em 0 pendentes? aqui só interessa o rótulo da rodada
        await rodar(
          'rascunhar',
          '--provedor',
          'gemini',
          '--modelo',
          lista,
          '--padroes',
          '--limite',
          '1',
        );
        expect(texto()).toMatch(/1 chave\(s\) × 2 modelo\(s\) = 2 credencial\(is\)/);
        vi.unstubAllGlobals();
      }
    });
    it('--ate-nivel Major traduz só os graves', async () => {
      delete process.env['GEMINI_API_KEY'];
      guardarChaves('AIza-segredo-1');
      apiDeMentira();
      expect(
        await rodar(
          'rascunhar',
          '--provedor',
          'gemini',
          '--modelo',
          'm1',
          '--padroes',
          '--ate-nivel',
          'Major',
        ),
      ).toBe(0);
      const mem = new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl'));
      expect(mem.tamanho).toBe(2); // a interação e o manejo do texto 9, os dois Major do exemplo
      await expect(
        rodar('rascunhar', '--provedor', 'gemini', '--modelo', 'm1', '--ate-nivel', 'Grave'),
      ).rejects.toThrow(/--ate-nivel/);
    });
    it('por texto (sem --padroes) também usa o rodízio; a variável de ambiente aceita várias chaves', async () => {
      process.env['GEMINI_API_KEY'] = 'AIza-segredo-1, AIza-segredo-2';
      try {
        const pedidos = apiDeMentira();
        expect(
          await rodar('rascunhar', '--provedor', 'gemini', '--modelo', 'm1', '--lote', '2'),
        ).toBe(0);
        expect(new Set(pedidos.map((p) => p.chave))).toEqual(
          new Set(['AIza-segredo-1', 'AIza-segredo-2']),
        );
        expect(new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl')).tamanho).toBe(5);
      } finally {
        delete process.env['GEMINI_API_KEY'];
      }
    });
    it('erros de uso: sem chave, sem modelo, --ate-acabar com --limite, arquivo de chaves que não existe', async () => {
      delete process.env['GEMINI_API_KEY'];
      await expect(rodar('rascunhar', '--provedor', 'gemini', '--modelo', 'm1')).rejects.toThrow(
        /data\/traducao\/chaves\.txt/,
      );
      guardarChaves('AIza-segredo-1');
      await expect(rodar('rascunhar', '--provedor', 'gemini')).rejects.toThrow(/informe --modelo/);
      await expect(
        rodar(
          'rascunhar',
          '--provedor',
          'gemini',
          '--modelo',
          'm1',
          '--ate-acabar',
          '--limite',
          '5',
        ),
      ).rejects.toThrow(/--ate-acabar não combina com --limite/);
      await expect(
        rodar('rascunhar', '--provedor', 'gemini', '--modelo', 'm1', '--chaves', 'nao-existe.txt'),
      ).rejects.toThrow(/arquivo de chaves não encontrado/);
    });
    it('chave recusada pela API: sai com 1 e explica', async () => {
      delete process.env['GEMINI_API_KEY'];
      guardarChaves('AIza-segredo-1');
      apiDeMentira(
        () => new Response('{"error":{"message":"API key not valid"}}', { status: 400 }),
      );
      expect(await rodar('rascunhar', '--provedor', 'gemini', '--modelo', 'm1')).toBe(1);
      expect(texto()).toMatch(/chave recusada pela API; removida do rodízio/);
      expect(texto()).toMatch(/parou: a API recusou todas as combinações/);
    });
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
