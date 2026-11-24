import type { Problema } from './validar.js';

export interface ItemComAviso {
  id: string;
  /** Inglês com os nomes de fármaco como marcadores. */
  en: string;
  pt: string;
  p: readonly Problema[];
}

const TITULOS: Record<Problema['tipo'], string> = {
  vazio: 'Tradução em branco',
  marcador: 'Marcadores de fármaco diferentes',
  glossario: 'Termo do glossário sem a tradução prevista',
  genero: 'Artigo antes de nome de fármaco (o gênero só se conhece depois)',
  proporcao: 'Tamanho muito diferente do original',
  'sem-traducao': 'Sem tradução',
};

const ORDEM: Problema['tipo'][] = [
  'glossario',
  'marcador',
  'proporcao',
  'genero',
  'vazio',
  'sem-traducao',
];

/** Relatório dos textos com aviso, agrupado por tipo; um texto com dois tipos aparece nos dois. */
export function avisosEmMarkdown(itens: readonly ItemComAviso[]): string {
  const linhas = [
    '# Textos com aviso',
    '',
    `${itens.length} texto(s). Nomes de fármaco aparecem como [[F1]], [[F2]]...`,
    '',
  ];
  for (const tipo of ORDEM) {
    const doTipo = itens.filter((i) => i.p.some((x) => x.tipo === tipo));
    if (doTipo.length === 0) continue;
    linhas.push(`## ${TITULOS[tipo]} (${doTipo.length})`, '');
    for (const i of doTipo) {
      const motivo = i.p
        .filter((x) => x.tipo === tipo)
        .map((x) => x.detalhe)
        .join('; ');
      linhas.push(`- \`${i.id}\`: ${motivo}`, `  - EN: ${i.en}`, `  - PT: ${i.pt}`);
    }
    linhas.push('');
  }
  return linhas.join('\n');
}
