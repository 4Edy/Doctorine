const escapar = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const LETRA_OU_NUMERO = '\\p{L}\\p{N}';

/**
 * Volta os nomes de fármaco de um texto editado para marcadores (`[[F1]]`), pelo mapa `nomes`
 * (marcador → nome). Compara sem diferenciar maiúscula, só palavra inteira, nome mais longo
 * primeiro. Quando o mesmo nome tem vários marcadores (o fármaco aparece mais de uma vez no
 * texto), as ocorrências recebem os marcadores em ordem crescente: o que importa é o conjunto.
 * Quem chama confere depois se o conjunto bate com o do original: se a pessoa apagou, repetiu ou
 * trocou um nome, a conferência acusa.
 */
export function reprotegerNomes(texto: string, nomes: Readonly<Record<string, string>>): string {
  const numero = (m: string): number => Number(m.slice(1));
  const porNome = new Map<string, string[]>();
  for (const [marcador, nome] of Object.entries(nomes).sort(
    (a, b) => numero(a[0]) - numero(b[0]),
  )) {
    const chave = nome.trim().toLowerCase();
    if (chave === '') continue;
    porNome.set(chave, [...(porNome.get(chave) ?? []), marcador]);
  }
  if (porNome.size === 0) return texto;
  const alternativas = [...porNome.keys()].sort(
    (a, b) => b.length - a.length || a.localeCompare(b),
  );
  const regex = new RegExp(
    `(?<![${LETRA_OU_NUMERO}])(?:${alternativas.map(escapar).join('|')})(?![${LETRA_OU_NUMERO}])`,
    'giu',
  );
  const usados = new Map<string, number>();
  return texto.replace(regex, (achado) => {
    const chave = achado.toLowerCase();
    const marcadores = porNome.get(chave) as string[];
    const k = usados.get(chave) ?? 0;
    usados.set(chave, k + 1);
    return `[[${marcadores[Math.min(k, marcadores.length - 1)] as string}]]`;
  });
}
