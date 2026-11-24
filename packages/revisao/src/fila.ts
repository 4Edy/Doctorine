import type { ItemDeRevisao, Nivel } from './esquema.js';

const PRIORIDADE: Record<Nivel, number> = { Major: 0, Moderate: 1, Minor: 2, Unknown: 3 };

/**
 * Ordem da revisão: gravidade primeiro; dentro dela, o que tem aviso vem antes (é onde a IA mais
 * provavelmente errou); depois por id, para a ordem ser estável entre exportações.
 */
export function ordenarFila<T extends Pick<ItemDeRevisao, 'id' | 'nivel' | 'avisos'>>(
  itens: readonly T[],
): T[] {
  return [...itens].sort(
    (a, b) =>
      PRIORIDADE[a.nivel] - PRIORIDADE[b.nivel] ||
      Number(b.avisos.length > 0) - Number(a.avisos.length > 0) ||
      a.id.localeCompare(b.id),
  );
}

export interface Progresso {
  total: number;
  feitos: number;
  restantes: number;
}

/** Quantos itens já têm decisão (aprovar ou corrigir; pular não conta). */
export function progresso(
  itens: readonly Pick<ItemDeRevisao, 'id'>[],
  decisoes: ReadonlyMap<string, 'aprovar' | 'corrigir' | 'pular'>,
): Progresso {
  const feitos = itens.filter((i) => {
    const d = decisoes.get(i.id);
    return d === 'aprovar' || d === 'corrigir';
  }).length;
  return { total: itens.length, feitos, restantes: itens.length - feitos };
}
