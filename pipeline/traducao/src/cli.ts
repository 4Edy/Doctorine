import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { executarFila, type LoteDaFila } from './automatico.js';
import { ErroTraducao } from './erro.js';
import { lerEntradaCompleta } from './entrada.js';
import { lerGlossario } from './glossario.js';
import { Memoria } from './memoria.js';
import {
  agruparPorPadrao,
  aplicarPorPadrao,
  type GrupoPadrao,
  montarLoteDePadroes,
  padroesPendentes,
  relatorioDePadroes,
  relatorioEmMarkdown,
  traducoesPorId,
  type ResultadoPadroes,
} from './padroes.js';
import { criarProtetor } from './protecao.js';
import {
  aplicarTraducoes,
  lerRespostaJson,
  MODELO_PADRAO,
  montarLote,
  PROVEDORES,
  type Provedor,
  pendentes,
  promptDoLote,
  TAMANHO_LOTE_PADRAO,
  type Lote,
  type ResultadoAplicacao,
} from './rascunho.js';
import type { Credencial } from './rodizio.js';
import { resumir, resumoEmMarkdown } from './resumo.js';
import {
  extrairUnidades,
  NOMES_PRIORIDADE,
  versaoDasUnidades,
  type UnidadeTexto,
} from './textos.js';
import { esquemaRevisoes } from '@doctorine/revisao';
import { avisosEmMarkdown } from './avisos.js';
import { aplicarRevisoes, montarPacote } from './revisao.js';
import { temErro, validarTraducao, type Problema } from './validar.js';

const AJUDA = `Uso: pnpm pipeline:traducao <comando> [opções]

Comandos:
  glossario               confere data/traducao/glossario.json (não precisa dos dados; roda na CI)
  extrair                 lista os textos distintos em data/processed/traducao/<versão>/unidades.jsonl
  status                  situação por gravidade: sem tradução, não revisado, revisado, corrigido
  padroes                 mede quantos textos são o mesmo padrão com nomes diferentes; grava data/traducao/padroes.md
  exportar                grava lotes em data/traducao/lotes/ (.json e .txt para colar no chat); com --padroes, um item por padrão
  importar <arquivo>      valida e grava traduções de um lote traduzido ([{id, pt}] ou {itens: [...]}); id de padrão vale para todos os textos dele
  rascunhar               traduz por uma API de modelo (Anthropic, Gemini, Groq...); retomável, mais grave primeiro; troca de chave e de modelo sozinho
  exportar-revisao        grava data/traducao/revisao/pacote-NNNN.json com os textos a revisar (--limite n, padrão 200; --ate-nivel)
  importar-revisao <arq>  aplica o arquivo de revisões que o app devolveu (aprovar, corrigir, pular) à memória
  validar                 confere toda a memória contra o glossário e os marcadores (sai com 1 se houver erro)
  comparar                grava data/traducao/comparacao.md com inglês e português lado a lado (--limite n, padrão 20)
  mostrar <id>            mostra um texto com nomes restaurados e o histórico

Opções:
  --raiz <pasta>          raiz do repositório (padrão: pasta atual)
  --lote <n>              textos por lote (padrão ${TAMANHO_LOTE_PADRAO})
  --limite <n>            máximo de textos (ou de padrões, com --padroes) nesta execução (exportar: padrão 1 lote; rascunhar: padrão todos)
  --padroes               exportar/rascunhar: um item por padrão de frase, mais grave e mais repetido primeiro
  --chaves <arquivo>      rascunhar: arquivo com uma chave por linha (padrão: data/traducao/chaves.txt, mais a variável de ambiente)
  --ate-acabar            rascunhar: não para no limite; espera a cota voltar, troca de chave e continua até o fim da fila
  --ate-nivel <nome>      rascunhar: só até esta gravidade (Major, Moderate ou Minor)
  --avisos                validar: grava data/traducao/avisos.md com cada texto com aviso (original, tradução e motivo), agrupado por tipo
  --provedor <nome>       rascunhar: anthropic (padrão), gemini, groq, cerebras, openrouter, github, mistral, openai
  --chave-env <NOME>      rascunhar: variável de ambiente com a chave (padrão por provedor)
  --pausa <ms>            rascunhar: espera entre lotes (planos gratuitos limitam pedidos por minuto)
  --url <endereço>        rascunhar: endereço base de outra API compatível com chat/completions
  --modelo <nome>         rascunhar: modelo da API (padrão ${MODELO_PADRAO}); vários separados por vírgula (sem espaço, ou entre aspas), cada par chave×modelo tem cota própria; importar: rótulo gravado (padrão "manual")
  --site/--manejo/--pares/--ddinter <versão>   versões das saídas processadas
`;

const hoje = (): string => new Date().toISOString().slice(0, 10);

interface Contexto {
  raiz: string;
  glossarioPath: string;
  memoria: Memoria;
}

function carregarUnidades(
  raiz: string,
  v: {
    site?: string | undefined;
    manejo?: string | undefined;
    pares?: string | undefined;
    ddinter?: string | undefined;
  },
) {
  const e = lerEntradaCompleta(raiz, {
    ...(v.site ? { site: v.site } : {}),
    ...(v.manejo ? { manejo: v.manejo } : {}),
    ...(v.pares ? { pares: v.pares } : {}),
    ...(v.ddinter ? { ddinter: v.ddinter } : {}),
  });
  return { unidades: extrairUnidades(e.textos), protetor: criarProtetor(e.nomes), entrada: e };
}

/** Chaves de API: de um arquivo (uma por linha, `#` comenta) ou da variável de ambiente (separadas por vírgula) mais `data/traducao/chaves.txt`. */
function lerChaves(raiz: string, nomeChave: string, arquivo: string | undefined): string[] {
  const dasLinhas = (txt: string): string[] =>
    txt
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/^["']|["']$/g, ''))
      .filter((l) => l !== '' && !l.startsWith('#'));
  const lista: string[] = [];
  if (arquivo !== undefined) {
    const caminho = resolve(raiz, arquivo);
    if (!existsSync(caminho))
      throw new ErroTraducao(`arquivo de chaves não encontrado: ${caminho}`);
    lista.push(...dasLinhas(readFileSync(caminho, 'utf8')));
  } else {
    const env = process.env[nomeChave];
    if (env !== undefined) lista.push(...dasLinhas(env.split(',').join('\n')));
    const padrao = join(raiz, 'data', 'traducao', 'chaves.txt');
    if (existsSync(padrao)) lista.push(...dasLinhas(readFileSync(padrao, 'utf8')));
  }
  return [...new Set(lista)];
}

/** Nomes em português do P7 (`data/traducao/nomes-pt.json`), se já existirem. */
function lerNomesPt(raiz: string): Map<string, string> | undefined {
  const caminho = join(raiz, 'data', 'traducao', 'nomes-pt.json');
  if (!existsSync(caminho)) return undefined;
  return new Map(
    Object.entries(JSON.parse(readFileSync(caminho, 'utf8')) as Record<string, string>),
  );
}

function gravarLote(pasta: string, lote: Lote): string {
  const n = readdirSync(pasta).filter((f) => /^lote-\d+\.json$/.test(f)).length + 1;
  const base = `lote-${String(n).padStart(4, '0')}`;
  writeFileSync(join(pasta, `${base}.json`), JSON.stringify(lote, null, 2) + '\n');
  writeFileSync(join(pasta, `${base}.txt`), promptDoLote(lote));
  return base;
}

function mostrarResultado(r: ResultadoAplicacao | ResultadoPadroes): void {
  console.log(
    `gravados: ${r.gravados}; rejeitados: ${r.rejeitados.length}; sem tradução na resposta: ${r.faltando.length}; ids desconhecidos: ${r.desconhecidos.length}; com aviso: ${r.avisos.length}`,
  );
  if ('padroes' in r && r.padroes > 0) {
    console.log(
      `padrões aceitos: ${r.padroes} (textos já revisados ou corrigidos, preservados: ${r.protegidos}; já com esta tradução: ${r.iguais})`,
    );
  }
  for (const x of r.rejeitados.slice(0, 10)) {
    console.log(`  rejeitado ${x.id}: ${x.problemas.map((p) => p.detalhe).join('; ')}`);
  }
}

export async function executar(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      raiz: { type: 'string' },
      lote: { type: 'string' },
      limite: { type: 'string' },
      modelo: { type: 'string' },
      provedor: { type: 'string' },
      url: { type: 'string' },
      'chave-env': { type: 'string' },
      pausa: { type: 'string' },
      site: { type: 'string' },
      manejo: { type: 'string' },
      pares: { type: 'string' },
      ddinter: { type: 'string' },
      padroes: { type: 'boolean' },
      chaves: { type: 'string' },
      'ate-acabar': { type: 'boolean' },
      'ate-nivel': { type: 'string' },
      avisos: { type: 'boolean' },
      ajuda: { type: 'boolean', short: 'h' },
    },
  });
  const [comando, arg] = positionals;
  if (values.ajuda || comando === undefined) {
    console.log(AJUDA);
    return comando === undefined && !values.ajuda ? 2 : 0;
  }
  const raiz = resolve(values.raiz ?? process.env['INIT_CWD'] ?? process.cwd());
  const ctx: Contexto = {
    raiz,
    glossarioPath: join(raiz, 'data', 'traducao', 'glossario.json'),
    memoria: new Memoria(join(raiz, 'data', 'traducao', 'memoria.jsonl')),
  };
  const tamanhoLote = values.lote === undefined ? TAMANHO_LOTE_PADRAO : Number(values.lote);
  if (!Number.isInteger(tamanhoLote) || tamanhoLote < 1) {
    throw new ErroTraducao('--lote precisa ser um inteiro positivo');
  }
  const limite = values.limite === undefined ? undefined : Number(values.limite);
  if (limite !== undefined && (!Number.isInteger(limite) || limite < 1)) {
    throw new ErroTraducao('--limite precisa ser um inteiro positivo');
  }

  const g = lerGlossario(ctx.glossarioPath);
  if (comando === 'glossario') {
    const aprovados = g.termos.filter((t) => t.status === 'aprovado').length;
    console.log(
      `glossário v${g.versao} (${g.id}): ${g.termos.length} termos, ${aprovados} aprovados, ${g.termos.length - aprovados} propostos`,
    );
    return 0;
  }

  const { unidades, protetor, entrada } = carregarUnidades(raiz, values);
  const ctxRevisao = () => ({
    memoria: ctx.memoria,
    unidades,
    protetor,
    glossario: g,
    nomesPt: lerNomesPt(raiz),
    data: hoje(),
  });

  switch (comando) {
    case 'extrair': {
      const v = versaoDasUnidades(unidades);
      const pasta = join(raiz, 'data', 'processed', 'traducao', v);
      mkdirSync(pasta, { recursive: true });
      writeFileSync(
        join(pasta, 'unidades.jsonl'),
        unidades.map((u) => JSON.stringify(u)).join('\n') + '\n',
      );
      console.log(`${unidades.length} textos distintos → ${pasta}/unidades.jsonl`);
      console.log(`fontes: ${JSON.stringify(entrada.versoes)}`);
      return 0;
    }
    case 'status': {
      console.log(resumoEmMarkdown(resumir(unidades, ctx.memoria)));
      return 0;
    }
    case 'padroes': {
      const rel = relatorioDePadroes(agruparPorPadrao(unidades, protetor), ctx.memoria);
      const md = relatorioEmMarkdown(rel);
      mkdirSync(join(raiz, 'data', 'traducao'), { recursive: true });
      const saidaMd = join(raiz, 'data', 'traducao', 'padroes.md');
      writeFileSync(saidaMd, md + '\n');
      console.log(md);
      console.log(`\nrelatório gravado em ${saidaMd}`);
      return 0;
    }
    case 'exportar': {
      const pasta = join(raiz, 'data', 'traducao', 'lotes');
      mkdirSync(pasta, { recursive: true });
      const maximo = limite ?? tamanhoLote;
      if (values.padroes === true) {
        const fila = padroesPendentes(agruparPorPadrao(unidades, protetor), ctx.memoria);
        const escolhidos = fila.slice(0, maximo);
        for (let k = 0; k < escolhidos.length; k += tamanhoLote) {
          const parte = escolhidos.slice(k, k + tamanhoLote);
          const base = gravarLote(pasta, montarLoteDePadroes(parte, g));
          const cobre = parte.reduce((s, p) => s + p.unidades.length, 0);
          console.log(`${base}: ${parte.length} padrões (cobrem ${cobre} textos)`);
        }
        console.log(
          `padrões pendentes: ${fila.length}; exportados: ${escolhidos.length}. Cole o .txt do lote no chat e importe a resposta`,
        );
        return 0;
      }
      const fila = pendentes(unidades, ctx.memoria);
      const escolhidos = fila.slice(0, maximo);
      for (let k = 0; k < escolhidos.length; k += tamanhoLote) {
        const lote = montarLote(escolhidos.slice(k, k + tamanhoLote), protetor, g, 'arquivo');
        const base = gravarLote(pasta, lote);
        console.log(`${base}: ${lote.itens.length} textos`);
      }
      console.log(`pendentes: ${fila.length}; exportados: ${escolhidos.length}`);
      return 0;
    }
    case 'importar': {
      if (arg === undefined) throw new ErroTraducao('importar precisa do caminho do arquivo');
      // caminho relativo vale a partir de onde o comando foi digitado (a raiz), não da pasta do pacote
      const arquivo = resolve(raiz, arg);
      if (!existsSync(arquivo)) throw new ErroTraducao(`arquivo não encontrado: ${arquivo}`);
      const traducoes = lerRespostaJson(readFileSync(arquivo, 'utf8'));
      const porId = new Map(unidades.map((u) => [u.id, u]));
      const grupoPorId = new Map(agruparPorPadrao(unidades, protetor).map((p) => [p.id, p]));
      const comId = traducoes.flatMap((t) => (t.id !== undefined ? [{ id: t.id, pt: t.pt }] : []));
      // id de texto (lote comum, ou padrão de um membro só) segue o caminho de sempre; id de padrão
      // com vários textos vale para todos eles. Id que não é de nenhum dos dois volta como desconhecido.
      const dePadrao = comId.filter((t) => !porId.has(t.id) && grupoPorId.has(t.id));
      const deTexto = comId.filter((t) => porId.has(t.id) || !grupoPorId.has(t.id));
      const usadas = deTexto.flatMap((t) =>
        porId.has(t.id) ? [porId.get(t.id) as UnidadeTexto] : [],
      );
      // a posição `i` do arquivo não vale aqui: o vínculo é sempre pelo id
      const meta = { modelo: values.modelo ?? 'manual', data: hoje() };
      const rTexto = aplicarTraducoes(
        montarLote(usadas, protetor, g),
        deTexto,
        ctx.memoria,
        g,
        meta,
      );
      const rPadrao = aplicarPorPadrao([...grupoPorId.values()], dePadrao, ctx.memoria, g, meta);
      const semId = traducoes.length - comId.length;
      if (semId > 0) console.log(`ignorados ${semId} item(ns) sem "id" (importar liga só por id)`);
      ctx.memoria.gravar();
      const r: ResultadoPadroes = {
        gravados: rTexto.gravados + rPadrao.gravados,
        rejeitados: [...rTexto.rejeitados, ...rPadrao.rejeitados],
        avisos: [...rTexto.avisos, ...rPadrao.avisos],
        faltando: rTexto.faltando,
        desconhecidos: [...rTexto.desconhecidos, ...rPadrao.desconhecidos],
        padroes: rPadrao.padroes,
        protegidos: rPadrao.protegidos,
        iguais: rPadrao.iguais,
      };
      mostrarResultado(r);
      return r.rejeitados.length > 0 || r.desconhecidos.length > 0 ? 1 : 0;
    }
    case 'rascunhar': {
      const provedor = (values.provedor ?? 'anthropic') as Provedor;
      if (!PROVEDORES.includes(provedor)) {
        throw new ErroTraducao(`--provedor deve ser um de: ${PROVEDORES.join(', ')}`);
      }
      const nomeChave =
        values['chave-env'] ??
        (provedor === 'anthropic'
          ? 'ANTHROPIC_API_KEY'
          : provedor === 'gemini'
            ? 'GEMINI_API_KEY'
            : 'LLM_API_KEY');
      const chaves = lerChaves(raiz, nomeChave, values.chaves);
      if (chaves.length === 0) {
        throw new ErroTraducao(
          `defina ${nomeChave} ou coloque as chaves, uma por linha, em data/traducao/chaves.txt (ou use exportar/importar)`,
        );
      }
      const pausa = values.pausa === undefined ? 0 : Number(values.pausa);
      if (!Number.isFinite(pausa) || pausa < 0)
        throw new ErroTraducao('--pausa precisa ser um número de ms');
      const modelos = (values.modelo ?? (provedor === 'anthropic' ? MODELO_PADRAO : ''))
        .split(/[\s,]+/) // o PowerShell junta "a, b" em "a b": aceita vírgula, espaço ou os dois
        .filter((m) => m !== '');
      if (modelos.length === 0) {
        throw new ErroTraducao(
          `informe --modelo para o provedor ${provedor} (vários, separados por vírgula, dão mais cota)`,
        );
      }
      const ateAcabar = values['ate-acabar'] === true;
      if (ateAcabar && limite !== undefined) {
        throw new ErroTraducao('--ate-acabar não combina com --limite: ele vai até o fim da fila');
      }
      const nivelMax =
        values['ate-nivel'] === undefined
          ? NOMES_PRIORIDADE.length - 1
          : NOMES_PRIORIDADE.findIndex(
              (n) => n.toLowerCase() === values['ate-nivel']?.toLowerCase(),
            );
      if (nivelMax < 0) {
        throw new ErroTraducao(`--ate-nivel deve ser um de: ${NOMES_PRIORIDADE.join(', ')}`);
      }
      const credenciais: Credencial[] = modelos.flatMap((modelo) =>
        chaves.map((chave, n) => ({ chave, modelo, rotulo: `chave ${n + 1} · ${modelo}` })),
      );
      const meta = (modelo: string | undefined) => ({
        modelo: `${provedor}:${modelo ?? ''}`,
        data: hoje(),
      });
      const partes = <T>(xs: readonly T[]): T[][] => {
        const r: T[][] = [];
        for (let k = 0; k < xs.length; k += tamanhoLote) r.push(xs.slice(k, k + tamanhoLote));
        return r;
      };
      const porPadrao = values.padroes === true;
      const dividirAoMeio = <T>(
        parte: readonly T[],
        criar: (p: T[]) => LoteDaFila,
      ): Pick<LoteDaFila, 'dividir'> =>
        parte.length <= 1
          ? {}
          : {
              dividir: () => {
                const meio = Math.ceil(parte.length / 2);
                return [criar(parte.slice(0, meio)), criar(parte.slice(meio))];
              },
            };
      const loteDePadroes = (parte: GrupoPadrao[]): LoteDaFila => {
        const lote = montarLoteDePadroes(parte, g, 'api');
        return {
          lote,
          aplicar: (resposta, modelo) => {
            const r = aplicarPorPadrao(
              parte,
              traducoesPorId(lote, lerRespostaJson(resposta)),
              ctx.memoria,
              g,
              meta(modelo),
            );
            return { gravados: r.gravados, rejeitados: r.rejeitados.length };
          },
          ...dividirAoMeio(parte, loteDePadroes),
        };
      };
      const loteDeTextos = (parte: UnidadeTexto[]): LoteDaFila => {
        const lote = montarLote(parte, protetor, g);
        return {
          lote,
          aplicar: (resposta, modelo) => {
            const r = aplicarTraducoes(
              lote,
              lerRespostaJson(resposta),
              ctx.memoria,
              g,
              meta(modelo),
            );
            return { gravados: r.gravados, rejeitados: r.rejeitados.length };
          },
          ...dividirAoMeio(parte, loteDeTextos),
        };
      };
      const obterFila = (ignorar: ReadonlySet<string>): LoteDaFila[] =>
        porPadrao
          ? partes(
              padroesPendentes(agruparPorPadrao(unidades, protetor), ctx.memoria)
                .filter((p) => p.prioridade <= nivelMax && !ignorar.has(p.id))
                .slice(0, limite ?? Infinity),
            ).map(loteDePadroes)
          : partes(
              pendentes(unidades, ctx.memoria)
                .filter((u) => u.prioridade <= nivelMax && !ignorar.has(u.id))
                .slice(0, limite ?? Infinity),
            ).map(loteDeTextos);
      console.log(
        `${chaves.length} chave(s) × ${modelos.length} modelo(s) = ${credenciais.length} credencial(is); ${porPadrao ? 'por padrão' : 'por texto'}; ${ateAcabar ? 'até acabar' : 'uma passada'}`,
      );
      const resumo = await executarFila({
        provedor,
        credenciais,
        url: values.url,
        pausaMs: pausa,
        ateAcabar,
        obterFila,
        gravar: () => void ctx.memoria.gravar(),
        log: (linha) => console.log(linha),
      });
      console.log(
        `total: gravados ${resumo.gravados}, rejeitados ${resumo.rejeitados}, divisões de lote ${resumo.divisoes}, não traduzidos ${resumo.descartados} (rejeitados e não traduzidos continuam pendentes e voltam na próxima execução)`,
      );
      if (resumo.interrompido !== undefined) console.log(`parou: ${resumo.interrompido}`);
      return resumo.motivo === 'chaves' ? 1 : 0;
    }
    case 'exportar-revisao': {
      const ate =
        values['ate-nivel'] === undefined
          ? undefined
          : NOMES_PRIORIDADE.findIndex(
              (n) => n.toLowerCase() === values['ate-nivel']?.toLowerCase(),
            );
      if (ate === -1) {
        throw new ErroTraducao(`--ate-nivel deve ser um de: ${NOMES_PRIORIDADE.join(', ')}`);
      }
      const pacote = montarPacote(ctxRevisao(), { ateNivel: ate, limite: limite ?? 200 });
      if (pacote === null) {
        console.log('nada a revisar: não há texto traduzido e ainda não revisado neste nível');
        return 0;
      }
      const pasta = join(raiz, 'data', 'traducao', 'revisao');
      mkdirSync(pasta, { recursive: true });
      const n = readdirSync(pasta).filter((f) => /^pacote-\d+\.json$/.test(f)).length + 1;
      const arquivo = join(pasta, `pacote-${String(n).padStart(4, '0')}.json`);
      writeFileSync(arquivo, JSON.stringify(pacote, null, 2) + '\n');
      console.log(`${pacote.itens.length} textos para revisar → ${arquivo}`);
      return 0;
    }
    case 'importar-revisao': {
      if (arg === undefined) throw new ErroTraducao('importar-revisao precisa do arquivo');
      const caminho = resolve(raiz, arg);
      if (!existsSync(caminho)) throw new ErroTraducao(`arquivo não encontrado: ${caminho}`);
      let bruto: unknown;
      try {
        bruto = JSON.parse(readFileSync(caminho, 'utf8'));
      } catch {
        throw new ErroTraducao(`${caminho}: JSON inválido`);
      }
      const lido = esquemaRevisoes.safeParse(bruto);
      if (!lido.success) {
        const i = lido.error.issues[0];
        throw new ErroTraducao(`${caminho}: ${i?.path.join('.')} ${i?.message}`);
      }
      const r = aplicarRevisoes(ctxRevisao(), lido.data);
      ctx.memoria.gravar();
      console.log(
        `revisor: ${lido.data.revisor}; aprovados: ${r.aprovados}; corrigidos: ${r.corrigidos}; pulados: ${r.pulados}; conflitos: ${r.conflitos.length}; rejeitados: ${r.rejeitados.length}; desconhecidos: ${r.desconhecidos.length}`,
      );
      for (const x of r.rejeitados.slice(0, 10)) {
        console.log(`  rejeitado ${x.id}: ${x.problemas.join('; ')}`);
      }
      if (r.conflitos.length > 0) {
        console.log(
          `  conflito (a tradução mudou desde a exportação; volta no próximo pacote): ${r.conflitos.slice(0, 5).join(', ')}`,
        );
      }
      return r.rejeitados.length + r.conflitos.length + r.desconhecidos.length > 0 ? 1 : 0;
    }
    case 'validar': {
      const porId = new Map(unidades.map((u) => [u.id, u]));
      let erros = 0;
      let avisos = 0;
      const porTipo = new Map<string, number>();
      const itensComAviso: Array<{ id: string; en: string; pt: string; p: Problema[] }> = [];
      for (const e of ctx.memoria.todos()) {
        const u = porId.get(e.id);
        if (u === undefined) continue; // órfão: aparece no status
        const en = protetor.proteger(u.en).texto;
        const p = validarTraducao(en, e.pt, g);
        if (temErro(p)) {
          erros++;
          console.log(`erro ${e.id}: ${p.map((x) => x.detalhe).join('; ')}`);
        } else if (p.length > 0) {
          avisos++;
          itensComAviso.push({ id: e.id, en, pt: e.pt, p });
          for (const t of new Set(p.map((x) => x.tipo))) porTipo.set(t, (porTipo.get(t) ?? 0) + 1);
        }
      }
      const sem = unidades.filter((u) => ctx.memoria.estado(u.id) === undefined).length;
      console.log(
        `textos: ${unidades.length}; sem tradução: ${sem}; com erro: ${erros}; com aviso: ${avisos}`,
      );
      if (porTipo.size > 0) {
        console.log(
          `avisos por tipo: ${[...porTipo].map(([t, n]) => `${t} ${n}`).join('; ')}` +
            (values.avisos ? '' : ' (use --avisos para listar em data/traducao/avisos.md)'),
        );
      }
      if (values.avisos) {
        const caminho = join(raiz, 'data', 'traducao', 'avisos.md');
        mkdirSync(join(raiz, 'data', 'traducao'), { recursive: true });
        writeFileSync(caminho, avisosEmMarkdown(itensComAviso));
        console.log(`avisos gravados em ${caminho}`);
      }
      return erros > 0 ? 1 : 0;
    }
    case 'comparar': {
      const caminhoNomes = join(raiz, 'data', 'traducao', 'nomes-pt.json');
      const nomesPt = existsSync(caminhoNomes)
        ? new Map(
            Object.entries(
              JSON.parse(readFileSync(caminhoNomes, 'utf8')) as Record<string, string>,
            ),
          )
        : undefined;
      const porId = new Map(unidades.map((u) => [u.id, u]));
      const eventos = [...ctx.memoria.todos()]
        .filter((e) => porId.has(e.id))
        .slice(-(limite ?? 20));
      const partes = ['# Comparação inglês × português', ''];
      for (const e of eventos) {
        const u = porId.get(e.id) as UnidadeTexto;
        const prot = protetor.proteger(u.en);
        partes.push(
          `## ${e.id} (${NOMES_PRIORIDADE[u.prioridade]}, ${e.status}, ${e.modelo ?? 'revisão'})`,
          '',
          `**EN:** ${u.en}`,
          '',
          `**PT:** ${protetor.restaurar(e.pt, prot.marcas, nomesPt)}`,
          '',
        );
      }
      const saidaMd = join(raiz, 'data', 'traducao', 'comparacao.md');
      writeFileSync(saidaMd, partes.join('\n'));
      console.log(`${eventos.length} textos → ${saidaMd}`);
      return 0;
    }
    case 'mostrar': {
      if (arg === undefined) throw new ErroTraducao('mostrar precisa do id do texto');
      const u = unidades.find((x) => x.id === arg);
      if (u === undefined) throw new ErroTraducao(`texto ${arg} não encontrado`);
      const caminhoNomes = join(raiz, 'data', 'traducao', 'nomes-pt.json');
      const nomesPt = existsSync(caminhoNomes)
        ? new Map(
            Object.entries(
              JSON.parse(readFileSync(caminhoNomes, 'utf8')) as Record<string, string>,
            ),
          )
        : undefined;
      const prot = protetor.proteger(u.en);
      console.log(`EN: ${u.en}`);
      for (const e of ctx.memoria.historico(u.id)) {
        console.log(
          `v${e.seq} [${e.status}, ${e.origem}, ${e.data}]: ${protetor.restaurar(e.pt, prot.marcas, nomesPt)}`,
        );
      }
      console.log(
        `usos: ${u.usos
          .map((x) => `${x.tipo}/${x.chave}/${x.nivel}`)
          .slice(0, 8)
          .join(', ')}`,
      );
      return 0;
    }
    default:
      console.error(`comando desconhecido: ${comando}\n`);
      console.log(AJUDA);
      return 2;
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  executar(process.argv.slice(2)).then(
    (c) => process.exit(c),
    (e: unknown) => {
      console.error(e instanceof ErroTraducao ? `erro: ${e.message}` : e);
      process.exit(1);
    },
  );
}
