import type { Glossario } from './glossario.js';
import type { Memoria } from './memoria.js';
import type { Protetor } from './protecao.js';
import {
  glossarioDosItens,
  REGRAS,
  REGRAS_ARQUIVO,
  type Lote,
  type ResultadoAplicacao,
} from './rascunho.js';
import { idDoTexto, NOMES_PRIORIDADE, type UnidadeTexto } from './textos.js';
import { temErro, validarTraducao } from './validar.js';

/**
 * Tradução por padrão de frase. Quase todo texto do DDInter é um modelo com nomes de fármaco no meio
 * ("[[F1]] pode aumentar a atividade hipotensiva de [[F2]]"). Depois que os nomes viram marcadores,
 * textos que só diferem nos nomes ficam idênticos: um **padrão**. Traduz-se o padrão uma vez e a
 * tradução vale para todos os textos dele, sem IA extra e sem cota. A validação é a mesma de
 * sempre, feita uma vez contra o padrão (que é, por construção, o texto protegido de cada membro).
 */
export interface GrupoPadrao {
  /**
   * Hash do texto com marcadores. Quando o texto não tem nome de fármaco, é o próprio id da
   * unidade (padrão de um membro só).
   */
  id: string;
  /** Inglês com os nomes de fármaco trocados por marcadores. */
  texto: string;
  unidades: UnidadeTexto[];
  /** O mais grave entre os membros (0 = Major ... 3 = Unknown). */
  prioridade: number;
}

/** Agrupa as unidades pelo texto protegido. Ordem: mais grave, mais textos cobertos, id. */
export function agruparPorPadrao(
  unidades: readonly UnidadeTexto[],
  protetor: Protetor,
): GrupoPadrao[] {
  const porId = new Map<string, GrupoPadrao>();
  for (const u of unidades) {
    const texto = protetor.proteger(u.en).texto;
    const id = idDoTexto(texto);
    let g = porId.get(id);
    if (g === undefined) {
      g = { id, texto, unidades: [], prioridade: u.prioridade };
      porId.set(id, g);
    }
    g.unidades.push(u);
    g.prioridade = Math.min(g.prioridade, u.prioridade);
  }
  return [...porId.values()].sort(
    (a, b) =>
      a.prioridade - b.prioridade ||
      b.unidades.length - a.unidades.length ||
      a.id.localeCompare(b.id),
  );
}

/** Padrões com pelo menos um texto ainda sem nenhuma tradução. */
export function padroesPendentes(grupos: readonly GrupoPadrao[], memoria: Memoria): GrupoPadrao[] {
  return grupos.filter((g) => g.unidades.some((u) => memoria.estado(u.id) === undefined));
}

/**
 * Lote em que cada item é um padrão (`n` = quantos textos ele cobre). `formato` 'arquivo' (padrão):
 * a resposta traz o `id`; 'api': traz a posição `i`, como nos lotes de texto.
 */
export function montarLoteDePadroes(
  grupos: readonly GrupoPadrao[],
  g: Glossario,
  formato: 'api' | 'arquivo' = 'arquivo',
): Lote {
  const itens = grupos.map((p, k) => ({
    i: k + 1,
    id: p.id,
    en: p.texto,
    n: p.unidades.length,
  }));
  return {
    regras: formato === 'arquivo' ? REGRAS_ARQUIVO : REGRAS,
    glossario: glossarioDosItens(itens, g),
    itens,
  };
}

/** Liga a resposta ao padrão pelo `id` ou, se vier só a posição `i`, pelo item do lote. */
export function traducoesPorId(
  lote: Lote,
  traducoes: ReadonlyArray<{ i?: number; id?: string; pt: string }>,
): Array<{ id: string; pt: string }> {
  return traducoes.flatMap((t) => {
    const id = t.id ?? (t.i === undefined ? undefined : lote.itens[t.i - 1]?.id);
    return id === undefined ? [] : [{ id, pt: t.pt }];
  });
}

export interface ResultadoPadroes extends ResultadoAplicacao {
  /** Padrões cuja tradução foi aceita. */
  padroes: number;
  /** Textos que já estavam revisados ou corrigidos e ficaram como estavam. */
  protegidos: number;
  /** Textos que já tinham exatamente esta tradução (nada a gravar). */
  iguais: number;
}

/**
 * Valida a tradução de cada padrão (uma vez) e a grava como `nao-revisado` em todos os textos do
 * padrão. Regras iguais às de `aplicarTraducoes`: texto revisado ou corrigido nunca é sobrescrito;
 * rascunho anterior é substituído (a memória guarda a versão antiga). Tradução que reprova não é
 * gravada em nenhum texto. `gravados` conta textos, não padrões.
 */
export function aplicarPorPadrao(
  grupos: readonly GrupoPadrao[],
  traducoes: ReadonlyArray<{ id: string; pt: string }>,
  memoria: Memoria,
  g: Glossario,
  meta: { modelo: string; data: string },
): ResultadoPadroes {
  const porId = new Map(grupos.map((p) => [p.id, p]));
  const r: ResultadoPadroes = {
    gravados: 0,
    rejeitados: [],
    avisos: [],
    faltando: [],
    desconhecidos: [],
    padroes: 0,
    protegidos: 0,
    iguais: 0,
  };
  const vistos = new Set<string>();
  for (const t of traducoes) {
    const p = porId.get(t.id);
    if (p === undefined) {
      r.desconhecidos.push(t.id);
      continue;
    }
    if (vistos.has(p.id)) {
      r.rejeitados.push({
        id: p.id,
        problemas: [
          { gravidade: 'erro', tipo: 'vazio', detalhe: 'traduzido mais de uma vez na resposta' },
        ],
      });
      continue;
    }
    vistos.add(p.id);
    const problemas = validarTraducao(p.texto, t.pt, g);
    if (temErro(problemas)) {
      r.rejeitados.push({ id: p.id, problemas });
      continue;
    }
    const pt = t.pt.trim();
    for (const u of p.unidades) {
      const atual = memoria.estado(u.id);
      if (atual !== undefined && atual.status !== 'nao-revisado') {
        r.protegidos++;
        continue;
      }
      if (atual !== undefined && atual.pt === pt) {
        r.iguais++;
        continue;
      }
      memoria.registrarRascunho(u.id, pt, {
        modelo: meta.modelo,
        glossario: g.id,
        data: meta.data,
      });
      r.gravados++;
    }
    r.padroes++;
    if (problemas.length > 0) r.avisos.push({ id: p.id, problemas });
  }
  return r;
}

// ------------------------------------------------------------------------ medição

const ABREVIACOES = /(?:\be\.g|\bi\.e|\bvs|\bSt|\bapprox|\bDr|\bet al)\.$/;

/** Divide um texto em frases (estimativa: serve para medir, não para traduzir). */
export function dividirFrases(texto: string): string[] {
  const frases: string[] = [];
  for (const parte of texto.split(/(?<=[.!?])\s+(?=[A-Z[(])/)) {
    const anterior = frases[frases.length - 1];
    if (anterior !== undefined && ABREVIACOES.test(anterior)) {
      frases[frases.length - 1] = `${anterior} ${parte}`;
    } else {
      frases.push(parte);
    }
  }
  return frases;
}

export interface LinhaPadroes {
  nivel: string;
  textos: number;
  padroes: number;
  textosSemTraducao: number;
  padroesSemTraducao: number;
}
export interface RelatorioPadroes {
  linhas: LinhaPadroes[];
  total: LinhaPadroes;
  /** Com os N maiores padrões pendentes, quantos textos sem tradução ficam cobertos. */
  cobertura: Array<{ padroes: number; textos: number }>;
  /** Estimativa por frase, sobre os padrões pendentes: o que sobraria se traduzíssemos frase a frase. */
  frases: { total: number; distintas: number };
  /** Os maiores padrões pendentes, para conferir a olho. */
  maiores: Array<{ id: string; nivel: string; textos: number; texto: string }>;
}

export function relatorioDePadroes(
  grupos: readonly GrupoPadrao[],
  memoria: Memoria,
  topo = 15,
): RelatorioPadroes {
  const vazia = (nivel: string): LinhaPadroes => ({
    nivel,
    textos: 0,
    padroes: 0,
    textosSemTraducao: 0,
    padroesSemTraducao: 0,
  });
  const linhas = NOMES_PRIORIDADE.map((n) => vazia(n));
  const total = vazia('Total');
  const pendentes: Array<{ g: GrupoPadrao; semTraducao: number }> = [];
  for (const g of grupos) {
    const semTraducao = g.unidades.filter((u) => memoria.estado(u.id) === undefined).length;
    for (const l of [linhas[g.prioridade] as LinhaPadroes, total]) {
      l.textos += g.unidades.length;
      l.padroes++;
      l.textosSemTraducao += semTraducao;
      if (semTraducao > 0) l.padroesSemTraducao++;
    }
    if (semTraducao > 0) pendentes.push({ g, semTraducao });
  }
  pendentes.sort((a, b) => b.semTraducao - a.semTraducao || a.g.id.localeCompare(b.g.id));
  const cobertura: RelatorioPadroes['cobertura'] = [];
  let acumulado = 0;
  const marcos = new Set([10, 50, 100, 200, 500, 1000, 2000, 5000, pendentes.length]);
  pendentes.forEach((p, k) => {
    acumulado += p.semTraducao;
    if (marcos.has(k + 1)) cobertura.push({ padroes: k + 1, textos: acumulado });
  });
  const distintas = new Set<string>();
  let totalFrases = 0;
  for (const { g } of pendentes) {
    for (const f of dividirFrases(g.texto)) {
      totalFrases++;
      distintas.add(f);
    }
  }
  return {
    linhas,
    total,
    cobertura,
    frases: { total: totalFrases, distintas: distintas.size },
    maiores: pendentes.slice(0, topo).map(({ g, semTraducao }) => ({
      id: g.id,
      nivel: NOMES_PRIORIDADE[g.prioridade] as string,
      textos: semTraducao,
      texto: g.texto,
    })),
  };
}

export function relatorioEmMarkdown(r: RelatorioPadroes): string {
  const pct = (a: number, b: number): string => (b === 0 ? '0%' : `${((100 * a) / b).toFixed(1)}%`);
  const linha = (l: LinhaPadroes): string =>
    `| ${l.nivel} | ${l.textos} | ${l.padroes} | ${l.textosSemTraducao} | ${l.padroesSemTraducao} |`;
  const t = r.total;
  return [
    '# Tradução por padrão de frase',
    'Padrão = texto com os nomes de fármaco trocados por marcadores. Traduz-se o padrão uma vez; a tradução vale para todos os textos dele.',
    [
      '| Gravidade | Textos | Padrões | Textos sem tradução | Padrões a traduzir |',
      '| --- | --- | --- | --- | --- |',
      ...r.linhas.map(linha),
      linha(t),
    ].join('\n'),
    `Para cobrir os ${t.textosSemTraducao} textos sem tradução bastam ${t.padroesSemTraducao} traduções (${pct(t.padroesSemTraducao, t.textosSemTraducao)} do trabalho por texto).`,
    r.cobertura.length === 0
      ? ''
      : [
          'Cobertura pelos maiores padrões pendentes:',
          '',
          '| Padrões traduzidos | Textos cobertos |',
          '| --- | --- |',
          ...r.cobertura.map((c) => `| ${c.padroes} | ${c.textos} |`),
        ].join('\n'),
    `Estimativa por frase (só para decidir se vale ir além): os padrões pendentes têm ${r.frases.total} frases, das quais ${r.frases.distintas} são distintas.`,
    r.maiores.length === 0
      ? ''
      : [
          'Maiores padrões pendentes:',
          '',
          ...r.maiores.map(
            (m) =>
              `- ${m.id} (${m.nivel}, ${m.textos} textos): ${m.texto.length > 200 ? `${m.texto.slice(0, 200)}...` : m.texto}`,
          ),
        ].join('\n'),
  ]
    .filter((x) => x !== '')
    .join('\n\n');
}
