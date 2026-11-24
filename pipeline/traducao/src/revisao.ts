import {
  ordenarFila,
  reprotegerNomes,
  type ItemDeRevisao,
  type PacoteDeRevisao,
  type RevisoesFeitas,
} from '@doctorine/revisao';
import type { Glossario } from './glossario.js';
import type { Memoria } from './memoria.js';
import type { Protetor } from './protecao.js';
import { NOMES_PRIORIDADE, type UnidadeTexto } from './textos.js';
import { temErro, validarTraducao, type Problema } from './validar.js';

/**
 * Ponte entre a memória de tradução e a revisão feita no app: gera o pacote de textos para a
 * farmacêutica e aplica o arquivo de decisões que volta. A memória continua sendo a única fonte;
 * o app só vê o pacote.
 */
export interface ContextoDeRevisao {
  memoria: Memoria;
  unidades: readonly UnidadeTexto[];
  protetor: Protetor;
  glossario: Glossario;
  /** id DDInter → nome em português (P7); sem ele, os nomes ficam como no inglês. */
  nomesPt?: ReadonlyMap<string, string> | undefined;
  data: string;
}

const detalhes = (p: readonly Problema[]): string[] => p.map((x) => x.detalhe);

/** Marcador (`F1`...) → nome em português que aparece no texto restaurado. */
function nomesDoTexto(
  marcas: ReadonlyArray<{ n: number; idFarmaco: string; superficie: string }>,
  nomesPt: ReadonlyMap<string, string> | undefined,
): Record<string, string> {
  const r: Record<string, string> = {};
  for (const m of marcas) r[`F${m.n}`] = nomesPt?.get(m.idFarmaco) ?? m.superficie;
  return r;
}

export interface OpcoesDoPacote {
  /** Só até esta gravidade (índice em NOMES_PRIORIDADE; padrão todas). */
  ateNivel?: number | undefined;
  limite: number;
}

/** Textos ainda não revisados, na ordem da fila; `null` se não há nada a revisar. */
export function montarPacote(ctx: ContextoDeRevisao, op: OpcoesDoPacote): PacoteDeRevisao | null {
  const itens: ItemDeRevisao[] = [];
  for (const u of ctx.unidades) {
    const e = ctx.memoria.estado(u.id);
    if (e === undefined || e.status !== 'nao-revisado') continue;
    if (op.ateNivel !== undefined && u.prioridade > op.ateNivel) continue;
    const prot = ctx.protetor.proteger(u.en);
    itens.push({
      id: u.id,
      seq: e.seq,
      nivel: NOMES_PRIORIDADE[u.prioridade] ?? 'Unknown',
      en: u.en,
      pt: ctx.protetor.restaurar(e.pt, prot.marcas, ctx.nomesPt),
      status: e.status,
      nomes: nomesDoTexto(prot.marcas, ctx.nomesPt),
      avisos: detalhes(validarTraducao(prot.texto, e.pt, ctx.glossario)),
    });
  }
  if (itens.length === 0) return null;
  return {
    versao: 1,
    geradoEm: ctx.data,
    glossario: ctx.glossario.id,
    itens: ordenarFila(itens).slice(0, op.limite),
  };
}

export interface ResultadoDeRevisoes {
  aprovados: number;
  corrigidos: number;
  pulados: number;
  /** A memória mudou desde a exportação: a decisão não vale e o texto volta no próximo pacote. */
  conflitos: string[];
  rejeitados: Array<{ id: string; problemas: string[] }>;
  desconhecidos: string[];
}

/** Aplica as decisões. Não grava arquivo: quem chama chama `memoria.gravar()`. */
export function aplicarRevisoes(
  ctx: ContextoDeRevisao,
  revisoes: RevisoesFeitas,
): ResultadoDeRevisoes {
  const r: ResultadoDeRevisoes = {
    aprovados: 0,
    corrigidos: 0,
    pulados: 0,
    conflitos: [],
    rejeitados: [],
    desconhecidos: [],
  };
  const porId = new Map(ctx.unidades.map((u) => [u.id, u]));
  const vistos = new Set<string>();
  for (const d of revisoes.itens) {
    const u = porId.get(d.id);
    const atual = ctx.memoria.estado(d.id);
    if (u === undefined || atual === undefined) {
      r.desconhecidos.push(d.id);
      continue;
    }
    if (vistos.has(d.id)) {
      r.rejeitados.push({ id: d.id, problemas: ['texto repetido no arquivo de revisões'] });
      continue;
    }
    vistos.add(d.id);
    if (d.decisao === 'pular') {
      r.pulados++;
      continue;
    }
    if (atual.seq !== d.seq) {
      r.conflitos.push(d.id);
      continue;
    }
    const meta = {
      glossario: ctx.glossario.id,
      data: ctx.data,
      revisor: revisoes.revisor,
      ...(d.nota !== undefined && d.nota !== '' ? { nota: d.nota } : {}),
    };
    if (d.decisao === 'aprovar') {
      ctx.memoria.aprovar(d.id, meta);
      r.aprovados++;
      continue;
    }
    const prot = ctx.protetor.proteger(u.en);
    const pt = reprotegerNomes(d.pt, nomesDoTexto(prot.marcas, ctx.nomesPt));
    const problemas = validarTraducao(prot.texto, pt, ctx.glossario);
    if (temErro(problemas)) {
      r.rejeitados.push({
        id: d.id,
        problemas: detalhes(problemas.filter((x) => x.gravidade === 'erro')),
      });
      continue;
    }
    const antes = ctx.memoria.estado(d.id)?.status;
    const e = ctx.memoria.corrigir(d.id, pt, meta);
    if (antes !== undefined && e.status === 'corrigido') r.corrigidos++;
    else r.aprovados++;
  }
  return r;
}
