import { ErroChaveInvalida, ErroLimite, ErroModeloInvalido, ErroTraducao } from './erro.js';
import { traduzirLoteViaApi, type Lote, type Provedor } from './rascunho.js';
import { Rodizio, type Credencial } from './rodizio.js';

/** Um lote da fila de rascunho, já com a forma de gravar a resposta. */
export interface LoteDaFila {
  lote: Lote;
  /** Valida e grava a resposta da API (texto bruto). Lança `ErroTraducao` se não for JSON. */
  aplicar(resposta: string, modelo: string | undefined): { gravados: number; rejeitados: number };
}

export interface OpcoesFila {
  provedor: Provedor;
  credenciais: readonly Credencial[];
  url?: string | undefined;
  /** Espera entre lotes, em ms. */
  pausaMs: number;
  /**
   * Roda sem parar até acabar a fila: quando todas as credenciais estão no limite, espera a
   * primeira voltar e continua. Sem isto, para (o progresso já está salvo).
   */
  ateAcabar: boolean;
  /** Lotes ainda pendentes. Chamada a cada passada: o que já foi gravado não volta. */
  obterFila(): LoteDaFila[];
  /** Persiste o que foi aplicado (cada lote é gravado ao terminar). */
  gravar(): void;
  log(linha: string): void;
  fetch?: typeof fetch | undefined;
  esperar?: ((ms: number) => Promise<void>) | undefined;
  agora?: (() => number) | undefined;
  tempoLimiteMs?: number | undefined;
}

export interface ResumoFila {
  gravados: number;
  rejeitados: number;
  /** Lotes cuja resposta não era JSON ou que falharam seguidamente: voltam na próxima execução. */
  descartados: number;
  passadas: number;
  /** Por que parou antes de acabar a fila (sem isto, acabou ou não houve progresso). */
  interrompido?: string;
  /** `limite`: o progresso está salvo e basta rodar de novo; `chaves`: nenhuma chave serve. */
  motivo?: 'limite' | 'chaves';
}

const dormir = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** Sem `--ate-acabar`, espera só limites curtos (por minuto); limite do dia para a execução. */
const ESPERA_MAXIMA_SEM_AUTOMATICO_MS = 120_000;
const FALHAS_ATE_BLOQUEAR = 3;
const BLOQUEIO_POR_FALHAS_MS = 10 * 60_000;
const BLOQUEIO_FALHA_CURTA_MS = 30_000;
const TENTATIVAS_POR_LOTE = 6;

const minutos = (ms: number): string =>
  ms >= 90_000 ? `${Math.round(ms / 60_000)} min` : `${Math.ceil(ms / 1000)} s`;

/**
 * Executa a fila de lotes pela API trocando de chave e de modelo sozinha. Em 429 a credencial é
 * bloqueada pelo tempo que a API indicar e a próxima assume o mesmo lote; chave recusada sai do
 * rodízio; falha de rede repetida bloqueia a credencial por alguns minutos. Com `ateAcabar`, repete
 * as passadas enquanto houver progresso (o que foi rejeitado volta uma vez e não insiste).
 */
export async function executarFila(o: OpcoesFila): Promise<ResumoFila> {
  const esperar = o.esperar ?? dormir;
  const rodizio = new Rodizio(o.credenciais, o.agora ?? Date.now);
  const total: ResumoFila = { gravados: 0, rejeitados: 0, descartados: 0, passadas: 0 };

  for (;;) {
    const fila = o.obterFila();
    if (fila.length === 0) break;
    total.passadas++;
    let gravadosNaPassada = 0;

    for (const [k, item] of fila.entries()) {
      if (k > 0 && o.pausaMs > 0) await esperar(o.pausaMs);
      const nome = `lote ${k + 1}/${fila.length}`;
      let resposta: string | undefined;
      let usada: Credencial | undefined;
      let falhasDoLote = 0;

      while (resposta === undefined) {
        const cred = rodizio.proxima();
        if (cred === undefined) {
          const espera = rodizio.esperaAteLiberar();
          if (espera === undefined) {
            return {
              ...total,
              interrompido:
                'a API recusou todas as combinações de chave e modelo (confira os nomes de modelo e as chaves)',
              motivo: 'chaves',
            };
          }
          if (!o.ateAcabar && espera > ESPERA_MAXIMA_SEM_AUTOMATICO_MS) {
            return {
              ...total,
              interrompido: `limite de uso atingido em todas as chaves (volta em ~${minutos(espera)}); o progresso está salvo. Use --ate-acabar para esperar sozinho`,
              motivo: 'limite',
            };
          }
          o.log(`nenhuma chave disponível agora (limite ou falhas); aguardando ${minutos(espera)}`);
          await esperar(espera);
          continue;
        }
        try {
          resposta = await traduzirLoteViaApi(item.lote, {
            chave: cred.chave,
            provedor: o.provedor,
            ...(cred.modelo !== undefined ? { modelo: cred.modelo } : {}),
            ...(o.url !== undefined ? { url: o.url } : {}),
            ...(o.fetch !== undefined ? { fetch: o.fetch } : {}),
            ...(o.tempoLimiteMs !== undefined ? { tempoLimiteMs: o.tempoLimiteMs } : {}),
            esperar,
            falharNoLimite: true,
          });
          usada = cred;
          rodizio.funcionou(cred);
        } catch (e) {
          if (e instanceof ErroLimite) {
            rodizio.bloquear(cred, e.esperaMs);
            o.log(
              `${cred.rotulo}: limite ${e.diario ? 'do dia' : 'por minuto'}; trocando (volta em ~${minutos(e.esperaMs)})`,
            );
            continue;
          }
          if (e instanceof ErroModeloInvalido) {
            const nome = cred.modelo ?? '(padrão)';
            rodizio.matarModelo(cred.modelo);
            o.log(
              `modelo "${nome}" recusado pela API (nome errado ou sem acesso?): ${e.message}; removido do rodízio`,
            );
            continue;
          }
          if (e instanceof ErroChaveInvalida) {
            rodizio.matar(cred);
            o.log(`${cred.rotulo}: chave recusada pela API; removida do rodízio`);
            continue;
          }
          if (!(e instanceof ErroTraducao)) throw e;
          // rede, tempo esgotado ou 5xx depois das tentativas internas
          const seguidas = rodizio.falhou(cred);
          rodizio.bloquear(
            cred,
            seguidas >= FALHAS_ATE_BLOQUEAR ? BLOQUEIO_POR_FALHAS_MS : BLOQUEIO_FALHA_CURTA_MS,
          );
          o.log(`${cred.rotulo}: ${e.message}`);
          if (++falhasDoLote >= TENTATIVAS_POR_LOTE) {
            o.log(`${nome}: ${TENTATIVAS_POR_LOTE} falhas seguidas; lote descartado`);
            total.descartados++;
            break;
          }
        }
      }
      if (resposta === undefined || usada === undefined) continue;

      try {
        const r = item.aplicar(resposta, usada.modelo);
        o.gravar(); // cada lote é gravado ao terminar: pode interromper e retomar
        total.gravados += r.gravados;
        total.rejeitados += r.rejeitados;
        gravadosNaPassada += r.gravados;
        o.log(
          `${nome} [${usada.rotulo}]: gravados ${r.gravados}, rejeitados ${r.rejeitados} (total ${total.gravados})`,
        );
      } catch (e) {
        if (!(e instanceof ErroTraducao)) throw e;
        // resposta que não é JSON: o lote volta a ser pendente e a execução continua
        o.log(`${nome} [${usada.rotulo}]: ${e.message}; lote descartado`);
        total.descartados++;
      }
    }

    // nova passada só se pediram para ir até o fim e a última ainda avançou
    if (!o.ateAcabar || gravadosNaPassada === 0) break;
  }
  return total;
}
