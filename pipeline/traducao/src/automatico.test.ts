import { describe, expect, it } from 'vitest';
import { executarFila, type LoteDaFila, type OpcoesFila } from './automatico.js';
import { ErroTraducao } from './erro.js';
import type { Lote } from './rascunho.js';
import { Rodizio, type Credencial } from './rodizio.js';

const lote: Lote = { regras: 'r', glossario: [], itens: [{ i: 1, id: 'a'.repeat(16), en: 'x' }] };
const cred = (n: number, modelo = 'm'): Credencial => ({
  chave: `k${n}`,
  modelo,
  rotulo: `chave ${n} · ${modelo}`,
});
const ok = () =>
  new Response(
    JSON.stringify({ candidates: [{ content: { parts: [{ text: '[{"i":1,"pt":"x"}]' }] } }] }),
    { status: 200 },
  );
const limite = (corpo: string) => new Response(corpo, { status: 429 });
const recusada = () => new Response('{"error":{"message":"permission denied"}}', { status: 403 });

/** Relógio de mentira: `esperar` só anda o tempo, sem dormir de verdade. */
function ambiente() {
  let t = 0;
  const esperas: number[] = [];
  return {
    esperas,
    agora: () => t,
    esperar: async (ms: number) => {
      esperas.push(ms);
      t += ms;
    },
  };
}
/** Responde na ordem do roteiro e anota a chave de cada pedido. */
function roteiro(passos: Array<() => Response>) {
  const chaves: string[] = [];
  const f = (async (_url: string, init: RequestInit) => {
    chaves.push((init.headers as Record<string, string>)['x-goog-api-key'] as string);
    const passo = passos.shift();
    if (passo === undefined) throw new Error('o roteiro acabou');
    return passo();
  }) as unknown as typeof fetch;
  return { f, chaves };
}
/** Fila com `n` lotes que saem da fila quando aplicados. */
function fila(n = 1) {
  let pendentes = n;
  const modelos: Array<string | undefined> = [];
  const obterFila = (): LoteDaFila[] =>
    Array.from({ length: pendentes }, () => ({
      lote,
      aplicar: (_resposta: string, modelo: string | undefined) => {
        pendentes--;
        modelos.push(modelo);
        return { gravados: 1, rejeitados: 0 };
      },
    }));
  return { obterFila, modelos };
}
type Opcoes = Pick<OpcoesFila, 'credenciais' | 'obterFila'> &
  Partial<OpcoesFila> & { logs?: string[] };
const base = (o: Opcoes): OpcoesFila => ({
  provedor: 'gemini',
  pausaMs: 0,
  ateAcabar: false,
  gravar: () => undefined,
  log: (l: string) => o.logs?.push(l),
  ...o,
});

describe('executarFila', () => {
  it('em limite por minuto troca de chave e refaz o mesmo lote, sem esperar', async () => {
    const amb = ambiente();
    const r = roteiro([() => limite('{"retryDelay":"20s"}'), ok]);
    const logs: string[] = [];
    const f = fila();
    const resumo = await executarFila(
      base({
        credenciais: [cred(1), cred(2)],
        obterFila: f.obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        logs,
      }),
    );
    expect(r.chaves).toEqual(['k1', 'k2']);
    expect(resumo).toMatchObject({ gravados: 1, passadas: 1 });
    expect(amb.esperas).toEqual([]);
    expect(logs.join('\n')).toMatch(/chave 1 · m: limite por minuto; trocando/);
    expect(logs.join('\n')).not.toMatch(/k1|k2/); // a chave nunca vai para a tela
  });

  it('com ateAcabar, quando todas batem o limite do dia, espera e volta sozinho', async () => {
    const amb = ambiente();
    const dia = () => limite('{"error":{"details":[{"quotaId":"RequestsPerDayPerProject"}]}}');
    const r = roteiro([dia, dia, ok]);
    const f = fila();
    const resumo = await executarFila(
      base({
        credenciais: [cred(1), cred(2)],
        obterFila: f.obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        ateAcabar: true,
      }),
    );
    expect(r.chaves).toEqual(['k1', 'k2', 'k1']);
    expect(amb.esperas).toEqual([1_800_000]);
    expect(resumo.gravados).toBe(1);
    expect(resumo.interrompido).toBeUndefined();
  });

  it('sem ateAcabar, limite do dia para a execução com o motivo e sem perder nada', async () => {
    const amb = ambiente();
    const r = roteiro([() => limite('RequestsPerDay')]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: fila().obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(resumo).toMatchObject({ gravados: 0, motivo: 'limite' });
    expect(resumo.interrompido).toMatch(/--ate-acabar/);
    expect(amb.esperas).toEqual([]);
  });

  it('sem ateAcabar, limite curto (por minuto) é esperado e a execução segue', async () => {
    const amb = ambiente();
    const r = roteiro([() => limite('{"retryDelay":"13s"}'), ok]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: fila().obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(amb.esperas).toEqual([14_000]);
    expect(r.chaves).toEqual(['k1', 'k1']);
    expect(resumo.gravados).toBe(1);
  });

  it('chave recusada sai do rodízio; se todas forem recusadas, para com motivo "chaves"', async () => {
    const amb = ambiente();
    const logs: string[] = [];
    const r = roteiro([recusada, ok]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1), cred(2)],
        obterFila: fila().obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        logs,
      }),
    );
    expect(resumo.gravados).toBe(1);
    expect(logs.join('\n')).toMatch(/chave 1 · m: chave recusada pela API; removida do rodízio/);

    const r2 = roteiro([recusada]);
    const todas = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: fila().obterFila,
        fetch: r2.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(todas).toMatchObject({ gravados: 0, motivo: 'chaves' });
  });

  it('modelo recusado pela API sai do rodízio com qualquer chave; o outro modelo segue', async () => {
    const amb = ambiente();
    const logs: string[] = [];
    const ruim = () =>
      new Response(
        '{"error":{"code":400,"message":"* GenerateContentRequest.model: unexpected model name format\\n"}}',
        { status: 400 },
      );
    const r = roteiro([ruim, ok]);
    const f = fila();
    const resumo = await executarFila(
      base({
        credenciais: [cred(1, 'a b'), cred(2, 'a b'), cred(1, 'bom'), cred(2, 'bom')],
        obterFila: f.obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        logs,
      }),
    );
    // um único pedido ruim bastou: as duas chaves do modelo "a b" saíram juntas
    expect(r.chaves).toEqual(['k1', 'k1']);
    expect(f.modelos).toEqual(['bom']);
    expect(resumo.gravados).toBe(1);
    expect(logs.join('\n')).toMatch(/modelo "a b" recusado pela API.*removido do rodízio/);
    expect(amb.esperas).toEqual([]);
  });

  it('se todos os modelos forem recusados, para na hora, sem esperar nem repetir', async () => {
    const amb = ambiente();
    const r = roteiro([
      () => new Response('model not found', { status: 404 }),
      () => new Response('model not found', { status: 404 }),
    ]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1, 'x'), cred(1, 'y')],
        obterFila: fila().obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        ateAcabar: true,
      }),
    );
    expect(resumo).toMatchObject({ gravados: 0, motivo: 'chaves' });
    expect(resumo.interrompido).toMatch(/nomes de modelo/);
    expect(r.chaves).toHaveLength(2);
    expect(amb.esperas).toEqual([]);
  });

  it('erro 400 que não fala do modelo continua sendo falha comum (não derruba o modelo)', async () => {
    const amb = ambiente();
    const r = roteiro([
      () => new Response('{"error":{"message":"bad payload"}}', { status: 400 }),
      ok,
    ]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1), cred(2)],
        obterFila: fila().obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(resumo.gravados).toBe(1);
    expect(r.chaves).toEqual(['k1', 'k2']);
  });

  /** Lote de `n` itens ("i1".."in") que sabe se dividir e grava o que a "API" devolver. */
  function loteDividivel(
    ids: string[],
    gravados: string[],
    aoGravar?: (ids: string[]) => void,
  ): LoteDaFila {
    const l: Lote = {
      regras: 'r',
      glossario: [],
      itens: ids.map((id, k) => ({ i: k + 1, id, en: `texto ${id}` })),
    };
    return {
      lote: l,
      aplicar: () => {
        gravados.push(...ids);
        aoGravar?.(ids);
        return { gravados: ids.length, rejeitados: 0 };
      },
      ...(ids.length > 1
        ? {
            dividir: (): [LoteDaFila, LoteDaFila] => {
              const m = Math.ceil(ids.length / 2);
              return [
                loteDividivel(ids.slice(0, m), gravados, aoGravar),
                loteDividivel(ids.slice(m), gravados, aoGravar),
              ];
            },
          }
        : {}),
    };
  }
  const vazia = (motivo = 'MAX_TOKENS') =>
    new Response(JSON.stringify({ candidates: [{ finishReason: motivo }] }), { status: 200 });

  it('resposta vazia: divide o lote ao meio, tenta as metades e não pune a chave', async () => {
    const amb = ambiente();
    const logs: string[] = [];
    const gravados: string[] = [];
    // lote de 4 -> vazio; metade 1 (2 itens) -> vazio; os quatro itens sozinhos -> ok; metade 2 -> ok
    const r = roteiro([() => vazia(), () => vazia(), ok, ok, ok]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: () =>
          gravados.length === 4 ? [] : [loteDividivel(['a', 'b', 'c', 'd'], gravados)],
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        logs,
      }),
    );
    expect(gravados).toEqual(['a', 'b', 'c', 'd']);
    expect(resumo).toMatchObject({ gravados: 4, descartados: 0, divisoes: 2 });
    expect(r.chaves).toHaveLength(5);
    // a única chave seguiu livre o tempo todo: nenhuma espera por bloqueio
    expect(amb.esperas).toEqual([]);
    expect(logs.join('\n')).toMatch(
      /lote 1\/1: chave 1 · m: a API respondeu sem texto \(MAX_TOKENS\)|cortada/,
    );
    expect(logs.join('\n')).toMatch(/dividindo em 2 \+ 2 itens/);
    expect(logs.join('\n')).toMatch(/lote 1\/1a: .*dividindo em 1 \+ 1 itens/);
  });

  it('item que a API não traduz nem sozinho fica pendente, com o motivo, e não volta na passada seguinte', async () => {
    const amb = ambiente();
    const logs: string[] = [];
    const gravados: string[] = [];
    const vistos: string[][] = [];
    // lote de 2: vazio; "a" sozinho -> SAFETY; "b" sozinho -> ok
    const r = roteiro([() => vazia('SAFETY'), () => vazia('SAFETY'), ok]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: (ignorar) => {
          vistos.push([...ignorar]);
          return ['a', 'b'].filter((x) => !gravados.includes(x) && !ignorar.has(x)).length === 0
            ? []
            : [
                loteDividivel(
                  ['a', 'b'].filter((x) => !gravados.includes(x) && !ignorar.has(x)),
                  gravados,
                ),
              ];
        },
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        ateAcabar: true,
        logs,
      }),
    );
    expect(gravados).toEqual(['b']);
    expect(resumo).toMatchObject({ gravados: 1, descartados: 1, divisoes: 1 });
    expect(logs.join('\n')).toMatch(
      /item a não traduzido \(chave 1 · m: a API respondeu sem texto \(SAFETY\)\); continua pendente: texto a/,
    );
    // a segunda passada já recebeu "a" como ignorado e terminou sem pedir nada
    expect(vistos).toEqual([[], ['a']]);
    expect(r.chaves).toHaveLength(3);
  });

  it('resposta que não é JSON também divide o lote em vez de descartá-lo inteiro', async () => {
    const amb = ambiente();
    const gravados: string[] = [];
    let primeira = true;
    const r = roteiro([ok, ok, ok]);
    const lote2 = loteDividivel(['a', 'b'], gravados);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: () =>
          gravados.length === 2
            ? []
            : [
                {
                  ...lote2,
                  aplicar: () => {
                    if (primeira) {
                      primeira = false;
                      throw new ErroTraducao('a resposta não é JSON válido');
                    }
                    return { gravados: 0, rejeitados: 0 };
                  },
                },
              ],
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(gravados).toEqual(['a', 'b']);
    expect(resumo).toMatchObject({ gravados: 2, descartados: 0, divisoes: 1 });
  });

  it('o modelo usado em cada lote chega a quem grava', async () => {
    const amb = ambiente();
    const r = roteiro([ok, ok, ok]);
    const f = fila(3);
    await executarFila(
      base({
        credenciais: [cred(1, 'a'), cred(1, 'b')],
        obterFila: f.obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(f.modelos).toEqual(['a', 'b', 'a']);
  });

  it('resposta que não é JSON descarta o lote e a execução continua', async () => {
    const amb = ambiente();
    const r = roteiro([ok]);
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: () => [
          {
            lote,
            aplicar: () => {
              throw new ErroTraducao('a resposta não é JSON válido');
            },
          },
        ],
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
      }),
    );
    expect(resumo).toMatchObject({ gravados: 0, descartados: 1, passadas: 1 });
  });

  it('com ateAcabar, refaz uma passada para o que ficou pendente e para quando não há progresso', async () => {
    const amb = ambiente();
    const r = roteiro([ok, ok, ok]);
    let aPendente = true;
    const resumo = await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: () => [
          ...(aPendente
            ? [
                {
                  lote,
                  aplicar: () => {
                    aPendente = false;
                    return { gravados: 1, rejeitados: 0 };
                  },
                },
              ]
            : []),
          // este nunca passa na validação: volta na passada seguinte e não insiste
          { lote, aplicar: () => ({ gravados: 0, rejeitados: 1 }) },
        ],
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        ateAcabar: true,
      }),
    );
    expect(resumo).toMatchObject({ gravados: 1, rejeitados: 2, passadas: 2 });
    expect(r.chaves).toHaveLength(3);
  });

  it('espera a pausa entre os lotes', async () => {
    const amb = ambiente();
    const r = roteiro([ok, ok]);
    await executarFila(
      base({
        credenciais: [cred(1)],
        obterFila: fila(2).obterFila,
        fetch: r.f,
        esperar: amb.esperar,
        agora: amb.agora,
        pausaMs: 500,
      }),
    );
    expect(amb.esperas).toEqual([500]);
  });
});

describe('Rodizio', () => {
  it('gira entre as credenciais, pula as bloqueadas e volta quando o bloqueio vence', () => {
    let t = 0;
    const [a, b, c] = [cred(1), cred(2), cred(3)] as [Credencial, Credencial, Credencial];
    const r = new Rodizio([a, b, c], () => t);
    expect([r.proxima(), r.proxima(), r.proxima(), r.proxima()]).toEqual([a, b, c, a]);
    r.bloquear(b, 5000);
    expect([r.proxima(), r.proxima()]).toEqual([c, a]);
    t = 5000;
    expect(r.proxima()).toBe(b);
  });
  it('sem credencial livre, diz quanto falta; chave morta não volta', () => {
    let t = 0;
    const [a, b] = [cred(1), cred(2)] as [Credencial, Credencial];
    const r = new Rodizio([a, b], () => t);
    r.bloquear(a, 30_000);
    r.bloquear(b, 10_000);
    expect(r.proxima()).toBeUndefined();
    expect(r.esperaAteLiberar()).toBe(10_000);
    r.matar(b);
    expect(r.esperaAteLiberar()).toBe(30_000);
    t = 30_000;
    expect(r.proxima()).toBe(a);
    r.matar(a);
    expect(r.esperaAteLiberar()).toBeUndefined();
    expect(r.vivas).toBe(0);
  });
  it('matarModelo tira todas as credenciais do modelo e só elas', () => {
    const [a, b, c] = [cred(1, 'x'), cred(2, 'x'), cred(1, 'y')] as [
      Credencial,
      Credencial,
      Credencial,
    ];
    const r = new Rodizio([a, b, c]);
    expect(r.matarModelo('x')).toBe(2);
    expect(r.matarModelo('x')).toBe(0);
    expect(r.vivas).toBe(1);
    expect([r.proxima(), r.proxima()]).toEqual([c, c]);
  });
  it('conta falhas seguidas e zera quando funciona', () => {
    const a = cred(1);
    const r = new Rodizio([a]);
    expect([r.falhou(a), r.falhou(a)]).toEqual([1, 2]);
    r.funcionou(a);
    expect(r.falhou(a)).toBe(1);
  });
});
