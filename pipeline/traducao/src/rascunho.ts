import {
  ErroChaveInvalida,
  ErroLimite,
  ErroModeloInvalido,
  ErroRespostaVazia,
  ErroTraducao,
} from './erro.js';
import type { Glossario } from './glossario.js';
import { termosNoTexto } from './glossario.js';
import type { Memoria } from './memoria.js';
import type { Protetor } from './protecao.js';
import type { UnidadeTexto } from './textos.js';
import { temErro, validarTraducao, type Problema } from './validar.js';

export const MODELO_PADRAO = 'claude-sonnet-5-5';
export const TAMANHO_LOTE_PADRAO = 20;

const REGRAS_COMUNS = [
  'Traduza do inglês para o português do Brasil, em registro técnico de farmácia clínica.',
  'Os marcadores [[F1]], [[F2]]... representam nomes de fármacos. Copie cada um exatamente como está, na mesma quantidade; nunca os traduza, remova, junte ou invente.',
  'Não coloque artigo (o, a, os, as) nem contração (do, da, no, na, pelo, pela) diretamente antes de um marcador, e evite concordância de gênero com ele (particípio, adjetivo): o gênero do nome em português só se conhece depois. Escreva "o uso de [[F1]]", "a dose de [[F1]]", "[[F1]] é eliminado pelos rins" (sem artigo), reformulando a frase se for preciso.',
  'Padronização: escreva sempre "do CYP450 3A4" (masculino: "inibidores do CYP450 3A4", "indutores do CYP450 3A4") e "período de washout".',
  'Use os termos do glossário quando o termo em inglês aparecer.',
  'Não acrescente, omita nem suavize nenhuma informação clínica (gravidade, mecanismo, conduta, doses, números, unidades). Não explique nem comente.',
  'Mantenha siglas (CYP3A4, QT, INR etc.), números e unidades como estão.',
];
/** Regras enviadas por API: a resposta liga pela posição `i` (curta, gasta menos tokens). */
export const REGRAS = [
  ...REGRAS_COMUNS,
  'Devolva somente JSON: uma lista [{"i": <número do item>, "pt": "<tradução>"}], um objeto por item, sem texto fora do JSON.',
].join('\n');
/** Regras dos lotes em arquivo (colados num chat): `importar` liga só pelo `id`, então a resposta precisa dele. */
export const REGRAS_ARQUIVO = [
  ...REGRAS_COMUNS,
  'Devolva somente JSON: uma lista [{"id": "<id do item, copiado exatamente>", "pt": "<tradução>"}], um objeto por item, sem texto fora do JSON. Não omita nenhum item.',
].join('\n');

export interface ItemLote {
  /** Posição no lote (1, 2, ...). */
  i: number;
  id: string;
  /** Texto em inglês com os nomes de fármaco já trocados por marcadores. */
  en: string;
  /** Lote por padrão: quantos textos distintos esta tradução vai cobrir. */
  n?: number;
}
export interface Lote {
  regras: string;
  glossario: Array<{ en: string; pt: string }>;
  itens: ItemLote[];
}

/** Unidades ainda sem nenhuma tradução, na ordem recebida (já por gravidade). */
export function pendentes(unidades: readonly UnidadeTexto[], memoria: Memoria): UnidadeTexto[] {
  return unidades.filter((u) => memoria.estado(u.id) === undefined);
}

/** Só os termos do glossário que aparecem nos itens, para não gastar contexto à toa. */
export function glossarioDosItens(
  itens: ReadonlyArray<{ en: string }>,
  g: Glossario,
): Array<{ en: string; pt: string }> {
  const usados = new Map<string, { en: string; pt: string }>();
  for (const it of itens) {
    for (const t of termosNoTexto(it.en, g)) usados.set(t.en, { en: t.en, pt: t.pt });
  }
  return [...usados.values()];
}

/**
 * `formato` 'api' (padrão): regras que pedem a resposta por posição `i`. 'arquivo': lote para colar
 * num chat, cuja resposta tem de trazer o `id` (é só por ele que `importar` liga a tradução).
 */
export function montarLote(
  unidades: readonly UnidadeTexto[],
  protetor: Protetor,
  g: Glossario,
  formato: 'api' | 'arquivo' = 'api',
): Lote {
  const itens = unidades.map((u, k) => ({ i: k + 1, id: u.id, en: protetor.proteger(u.en).texto }));
  return {
    regras: formato === 'arquivo' ? REGRAS_ARQUIVO : REGRAS,
    glossario: glossarioDosItens(itens, g),
    itens,
  };
}

/** Texto pronto para colar num chat: instruções, glossário e os itens (id + inglês). */
export function promptDoLote(lote: Lote): string {
  return [
    'Instruções:',
    lote.regras,
    '',
    'Glossário:',
    lote.glossario.length === 0
      ? '(nenhum termo neste lote)'
      : lote.glossario.map((t) => `- ${t.en} → ${t.pt}`).join('\n'),
    '',
    'Itens (JSON):',
    JSON.stringify(lote.itens.map((it) => ({ id: it.id, en: it.en }))),
    '',
  ].join('\n');
}

/** Extrai a lista de traduções de uma resposta (aceita cerca de código ao redor do JSON). */
export function lerRespostaJson(texto: string): Array<{ i?: number; id?: string; pt: string }> {
  // modelos gratuitos costumam acrescentar bloco de raciocínio, cerca de código ou uma frase antes
  const limpo = texto.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  const candidatos = [
    limpo,
    limpo.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''),
    limpo.slice(limpo.indexOf('['), limpo.lastIndexOf(']') + 1),
    limpo.slice(limpo.indexOf('{'), limpo.lastIndexOf('}') + 1),
  ];
  let bruto: unknown;
  let lido = false;
  for (const c of candidatos) {
    try {
      bruto = JSON.parse(c);
      lido = true;
      break;
    } catch {
      /* tenta o próximo */
    }
  }
  if (!lido) throw new ErroTraducao('a resposta não é JSON válido');
  const lista = Array.isArray(bruto)
    ? bruto
    : bruto !== null &&
        typeof bruto === 'object' &&
        Array.isArray((bruto as { itens?: unknown }).itens)
      ? (bruto as { itens: unknown[] }).itens
      : null;
  if (lista === null) throw new ErroTraducao('a resposta não é uma lista de traduções');
  return lista.map((x, k) => {
    const o = x as { i?: unknown; id?: unknown; pt?: unknown };
    if (typeof o?.pt !== 'string') throw new ErroTraducao(`item ${k + 1} da resposta sem "pt"`);
    return {
      ...(typeof o.i === 'number' ? { i: o.i } : {}),
      ...(typeof o.id === 'string' ? { id: o.id } : {}),
      pt: o.pt,
    };
  });
}

export interface Rejeicao {
  id: string;
  problemas: Problema[];
}
export interface ResultadoAplicacao {
  gravados: number;
  rejeitados: Rejeicao[];
  avisos: Array<{ id: string; problemas: Problema[] }>;
  /** Itens do lote para os quais a resposta não trouxe tradução. */
  faltando: string[];
  /** Respostas com id que não está no lote. */
  desconhecidos: string[];
}

/**
 * Valida cada tradução contra o texto protegido e grava as aprovadas na memória como
 * `nao-revisado`. O que reprova não é gravado e volta em `rejeitados`, com os motivos.
 * A tradução guardada tem os marcadores (o nome vem na hora de mostrar); ver `protecao.ts`.
 */
export function aplicarTraducoes(
  lote: Lote,
  traducoes: ReadonlyArray<{ i?: number; id?: string; pt: string }>,
  memoria: Memoria,
  g: Glossario,
  meta: { modelo: string; data: string },
): ResultadoAplicacao {
  const porId = new Map(lote.itens.map((it) => [it.id, it]));
  const porPos = new Map(lote.itens.map((it) => [it.i, it]));
  const r: ResultadoAplicacao = {
    gravados: 0,
    rejeitados: [],
    avisos: [],
    faltando: [],
    desconhecidos: [],
  };
  const vistos = new Set<string>();
  for (const t of traducoes) {
    const item =
      t.id !== undefined ? porId.get(t.id) : t.i !== undefined ? porPos.get(t.i) : undefined;
    if (item === undefined) {
      r.desconhecidos.push(t.id ?? String(t.i));
      continue;
    }
    if (vistos.has(item.id)) {
      r.rejeitados.push({
        id: item.id,
        problemas: [
          { gravidade: 'erro', tipo: 'vazio', detalhe: 'traduzido mais de uma vez na resposta' },
        ],
      });
      continue;
    }
    vistos.add(item.id);
    const problemas = validarTraducao(item.en, t.pt, g);
    if (temErro(problemas)) {
      r.rejeitados.push({ id: item.id, problemas });
      continue;
    }
    const atual = memoria.estado(item.id);
    if (atual !== undefined && atual.status !== 'nao-revisado') {
      r.rejeitados.push({
        id: item.id,
        problemas: [
          { gravidade: 'erro', tipo: 'vazio', detalhe: `já está ${atual.status}; não sobrescreve` },
        ],
      });
      continue;
    }
    memoria.registrarRascunho(item.id, t.pt.trim(), {
      modelo: meta.modelo,
      glossario: g.id,
      data: meta.data,
    });
    r.gravados++;
    if (problemas.length > 0) r.avisos.push({ id: item.id, problemas });
  }
  r.faltando = lote.itens.filter((it) => !vistos.has(it.id)).map((it) => it.id);
  return r;
}

// ---------------------------------------------------------------- API (rascunho automático)

export type Provedor =
  'anthropic' | 'gemini' | 'openai' | 'groq' | 'cerebras' | 'openrouter' | 'github' | 'mistral';
export const PROVEDORES: readonly Provedor[] = [
  'anthropic',
  'gemini',
  'openai',
  'groq',
  'cerebras',
  'openrouter',
  'github',
  'mistral',
];
/** Endereço base das APIs compatíveis com o formato "chat/completions" da OpenAI. */
export const URL_PROVEDOR: Partial<Record<Provedor, string>> = {
  openai: 'https://api.openai.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  github: 'https://models.github.ai/inference',
  mistral: 'https://api.mistral.ai/v1',
};

export interface OpcoesApi {
  chave: string;
  provedor?: Provedor;
  /** Obrigatório fora da Anthropic: os nomes dos modelos gratuitos mudam com frequência. */
  modelo?: string;
  /** Endereço base (compatíveis com OpenAI) ou endereço completo do pedido (Anthropic). */
  url?: string;
  fetch?: typeof fetch;
  /** Espera entre tentativas, em ms; injetável nos testes. */
  esperar?: (ms: number) => Promise<void>;
  /** Tempo máximo de cada pedido, em ms (padrão 180 s). Falha de rede e tempo esgotado são tentados de novo. */
  tempoLimiteMs?: number;
  /**
   * Em 429, não espera nem tenta de novo: lança `ErroLimite` na hora, para quem chama trocar de
   * chave ou de modelo (rodízio). Sem isto, espera e tenta de novo (10, 20, 40 e 80 s).
   */
  falharNoLimite?: boolean;
}

const ESPERA_LIMITE_DIARIO_MS = 30 * 60_000;
const ESPERA_LIMITE_PADRAO_MS = 60_000;

/** Quanto esperar depois de um 429: `Retry-After`, ou o `retryDelay` do corpo (Gemini), ou 60 s. */
export function esperaDoLimite(
  retryAfter: string | null,
  corpo: string,
): { esperaMs: number; diario: boolean } {
  if (/PerDay|per day|daily/i.test(corpo)) {
    return { esperaMs: ESPERA_LIMITE_DIARIO_MS, diario: true };
  }
  const ra = Number(retryAfter);
  const delay = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(corpo)?.[1];
  const segundos = Number.isFinite(ra) && ra > 0 ? ra : delay !== undefined ? Number(delay) : null;
  return {
    esperaMs: segundos === null ? ESPERA_LIMITE_PADRAO_MS : Math.ceil(segundos * 1000) + 1000,
    diario: false,
  };
}
const dormir = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function conteudoDoUsuario(lote: Lote): string {
  return (
    'Glossário:\n' +
    (lote.glossario.length === 0
      ? '(nenhum termo neste lote)'
      : lote.glossario.map((t) => `- ${t.en} → ${t.pt}`).join('\n')) +
    '\n\nItens (JSON):\n' +
    JSON.stringify(lote.itens.map((it) => ({ i: it.i, en: it.en })))
  );
}

interface Pedido {
  url: string;
  headers: Record<string, string>;
  corpo: unknown;
  extrair: (json: unknown) => string | undefined;
  /** Por que a resposta terminou (`finishReason`, `stop_reason`...), para explicar uma resposta vazia ou cortada. */
  motivo?: (json: unknown) => string | undefined;
}

/** Fim de resposta por falta de espaço: o JSON vem pela metade e não serve. */
const CORTADA_POR_TAMANHO = /MAX_TOKENS|max_tokens|^length$/;

function montarPedido(lote: Lote, o: OpcoesApi): Pedido {
  const provedor = o.provedor ?? 'anthropic';
  const usuario = conteudoDoUsuario(lote);
  if (provedor === 'anthropic') {
    return {
      url: o.url ?? 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': o.chave, 'anthropic-version': '2023-06-01' },
      corpo: {
        model: o.modelo ?? MODELO_PADRAO,
        max_tokens: 8000,
        system: lote.regras,
        messages: [{ role: 'user', content: usuario }],
      },
      extrair: (j) =>
        (j as { content?: Array<{ type: string; text?: string }> }).content?.find(
          (c) => c.type === 'text',
        )?.text,
      motivo: (j) => (j as { stop_reason?: string }).stop_reason,
    };
  }
  if (o.modelo === undefined || o.modelo === '') {
    throw new ErroTraducao(
      `informe --modelo para o provedor ${provedor} (os nomes dos modelos gratuitos mudam; veja a lista no site do provedor)`,
    );
  }
  if (provedor === 'gemini') {
    const base = o.url ?? 'https://generativelanguage.googleapis.com/v1beta';
    return {
      url: `${base}/models/${encodeURIComponent(o.modelo)}:generateContent`,
      headers: { 'x-goog-api-key': o.chave },
      corpo: {
        systemInstruction: { parts: [{ text: lote.regras }] },
        contents: [{ role: 'user', parts: [{ text: usuario }] }],
        generationConfig: { temperature: 0, responseMimeType: 'application/json' },
      },
      extrair: (j) =>
        (
          j as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> }
        ).candidates?.[0]?.content?.parts
          ?.map((p) => p.text ?? '')
          .join(''),
      motivo: (j) => {
        const r = j as {
          candidates?: Array<{ finishReason?: string }>;
          promptFeedback?: { blockReason?: string };
        };
        const fim = r.candidates?.[0]?.finishReason;
        if (fim !== undefined) return fim;
        const bloqueio = r.promptFeedback?.blockReason;
        return bloqueio === undefined ? undefined : `blockReason: ${bloqueio}`;
      },
    };
  }
  const base = o.url ?? URL_PROVEDOR[provedor];
  if (base === undefined) throw new ErroTraducao(`provedor desconhecido: ${provedor}`);
  return {
    url: `${base.replace(/\/$/, '')}/chat/completions`,
    headers: { authorization: `Bearer ${o.chave}` },
    corpo: {
      model: o.modelo,
      temperature: 0,
      messages: [
        { role: 'system', content: lote.regras },
        { role: 'user', content: usuario },
      ],
    },
    extrair: (j) =>
      (j as { choices?: Array<{ message?: { content?: string | null } }> }).choices?.[0]?.message
        ?.content ?? undefined,
    motivo: (j) =>
      (j as { choices?: Array<{ finish_reason?: string }> }).choices?.[0]?.finish_reason,
  };
}

/**
 * Pede a tradução de um lote a uma API de modelo de linguagem (Anthropic, Gemini ou qualquer
 * provedor compatível com "chat/completions": Groq, Cerebras, OpenRouter, GitHub Models, Mistral,
 * OpenAI). Tenta de novo em 429 e 5xx, com espera crescente, e depois para sem insistir.
 */
export async function traduzirLoteViaApi(lote: Lote, o: OpcoesApi): Promise<string> {
  const f = o.fetch ?? fetch;
  const esperar = o.esperar ?? dormir;
  const pedido = montarPedido(lote, o);
  let espera = 10_000;
  for (let tentativa = 1; tentativa <= 5; tentativa++) {
    let resp: Response;
    try {
      resp = await f(pedido.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...pedido.headers },
        body: JSON.stringify(pedido.corpo),
        signal: AbortSignal.timeout(o.tempoLimiteMs ?? 180_000),
      });
    } catch (e) {
      // rede caiu, tempo esgotado ou servidor sem responder: tenta de novo, depois para
      if (tentativa === 5) {
        throw new ErroTraducao(
          `sem resposta da API após 5 tentativas (${(e as Error).name}: ${(e as Error).message}); tente --lote menor (por exemplo, 5) ou outro modelo`,
        );
      }
      await esperar(espera);
      espera *= 2;
      continue;
    }
    if (resp.ok) {
      const j: unknown = await resp.json();
      const texto = pedido.extrair(j);
      const motivo = pedido.motivo?.(j);
      const cortada = motivo !== undefined && CORTADA_POR_TAMANHO.test(motivo);
      if (texto === undefined || texto.trim() === '' || cortada) {
        throw new ErroRespostaVazia(
          cortada
            ? `resposta cortada pelo limite de tamanho (${motivo})`
            : `a API respondeu sem texto${motivo === undefined ? '' : ` (${motivo})`}`,
          motivo,
        );
      }
      return texto;
    }
    if (resp.status === 429 && o.falharNoLimite === true) {
      const bruto = await resp.text().catch(() => '');
      const { esperaMs, diario } = esperaDoLimite(resp.headers.get('retry-after'), bruto);
      throw new ErroLimite('limite de uso atingido (HTTP 429)', esperaMs, diario);
    }
    const retentavel = resp.status === 429 || resp.status >= 500;
    if (!retentavel || tentativa === 5) {
      const bruto = await resp.text().catch(() => '');
      const corpo = bruto.replace(/\s+/g, ' ').slice(0, 300);
      const chaveRecusada =
        resp.status === 401 ||
        resp.status === 403 ||
        (resp.status === 400 && /API key not valid|API_KEY_INVALID/i.test(bruto));
      // 400 ou 404 que fala do modelo (nome fora do formato, não encontrado, sem suporte)
      const modeloRecusado =
        !chaveRecusada &&
        (resp.status === 400 || resp.status === 404) &&
        /model/i.test(bruto) &&
        /unexpected model name|not found|not supported|invalid model|unknown model|does not exist/i.test(
          bruto,
        );
      throw new (
        chaveRecusada ? ErroChaveInvalida : modeloRecusado ? ErroModeloInvalido : ErroTraducao
      )(
        `API recusou o pedido (HTTP ${resp.status})${resp.status === 429 ? ': limite de uso atingido; o progresso está salvo, rode de novo mais tarde' : ''}${corpo === '' ? '' : `. Resposta: ${corpo}`}`,
      );
    }
    const ra = Number(resp.headers.get('retry-after'));
    await esperar(Number.isFinite(ra) && ra > 0 ? ra * 1000 : espera);
    espera *= 2;
  }
  throw new ErroTraducao('API sem resposta');
}
