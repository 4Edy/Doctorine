import { z } from 'zod';

/**
 * Formato dos dois arquivos que ligam o pipeline ao app na revisão das traduções:
 *
 * - **pacote de revisão** (pipeline → app): textos para a farmacêutica conferir, com os nomes de
 *   fármaco já escritos (sem `[[F1]]`);
 * - **revisões feitas** (app → pipeline): o que ela decidiu em cada texto.
 *
 * O app não precisa conhecer a memória de tradução nem os marcadores: tudo que ele precisa está no
 * pacote, e a volta só carrega decisões.
 */
export const NIVEIS = ['Major', 'Moderate', 'Minor', 'Unknown'] as const;
export type Nivel = (typeof NIVEIS)[number];

const id = z.string().regex(/^[0-9a-f]{16}$/);
const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const esquemaItem = z.object({
  id,
  /** Versão da tradução no momento da exportação; a importação recusa se a memória já mudou. */
  seq: z.number().int().positive(),
  nivel: z.enum(NIVEIS),
  en: z.string().min(1),
  /** Tradução atual, com os nomes de fármaco escritos. */
  pt: z.string().min(1),
  status: z.enum(['nao-revisado', 'revisado', 'corrigido']),
  /** Marcador (`F1`, `F2`...) → nome em português que aparece em `pt`; serve para a volta. */
  nomes: z.record(z.string().regex(/^F\d+$/), z.string().min(1)).default({}),
  /** Avisos automáticos da validação, em texto curto. */
  avisos: z.array(z.string()).default([]),
});
export type ItemDeRevisao = z.infer<typeof esquemaItem>;

export const esquemaPacote = z.object({
  versao: z.literal(1),
  geradoEm: data,
  /** Identificador do glossário vigente na exportação. */
  glossario: z.string(),
  itens: z.array(esquemaItem).min(1),
});
export type PacoteDeRevisao = z.infer<typeof esquemaPacote>;

const comum = { id, seq: z.number().int().positive(), nota: z.string().max(2000).optional() };

export const esquemaDecisao = z.discriminatedUnion('decisao', [
  /** A tradução está certa como está. */
  z.object({ decisao: z.literal('aprovar'), ...comum }),
  /** A tradução foi corrigida; `pt` é o texto novo, com os nomes escritos. */
  z.object({ decisao: z.literal('corrigir'), ...comum, pt: z.string().min(1) }),
  /** Deixou para depois; não muda nada na memória. */
  z.object({ decisao: z.literal('pular'), ...comum }),
]);
export type Decisao = z.infer<typeof esquemaDecisao>;

export const esquemaRevisoes = z.object({
  versao: z.literal(1),
  revisor: z.string().trim().min(2),
  feitoEm: data,
  itens: z.array(esquemaDecisao).min(1),
});
export type RevisoesFeitas = z.infer<typeof esquemaRevisoes>;
