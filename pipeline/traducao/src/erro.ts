/** Falha esperada do P8 (entrada fora do formato, regra de status violada, API recusou). */
export class ErroTraducao extends Error {
  override name = 'ErroTraducao';
}

/** A API recusou por limite de uso (HTTP 429). Quem chama decide se espera ou troca de chave. */
export class ErroLimite extends ErroTraducao {
  override name = 'ErroLimite';
  constructor(
    mensagem: string,
    /** Quanto esperar até a chave voltar a valer, em ms. */
    readonly esperaMs: number,
    /** Limite do dia (e não do minuto): a chave só volta bem mais tarde. */
    readonly diario: boolean,
  ) {
    super(mensagem);
  }
}

/** A API não aceita esta chave (401, 403 ou "API key not valid"): não adianta tentar de novo. */
export class ErroChaveInvalida extends ErroTraducao {
  override name = 'ErroChaveInvalida';
}

/** A API não aceita este modelo (nome errado, que não existe ou sem acesso): vale para todas as chaves. */
export class ErroModeloInvalido extends ErroTraducao {
  override name = 'ErroModeloInvalido';
}

/**
 * A API respondeu 200, mas sem texto aproveitável (resposta cortada por tamanho, filtro de
 * segurança...). É problema do lote, não da chave: quem chama divide o lote e tenta de novo.
 */
export class ErroRespostaVazia extends ErroTraducao {
  override name = 'ErroRespostaVazia';
  constructor(
    mensagem: string,
    /** `finishReason` / `blockReason` / `stop_reason` da API, quando veio. */
    readonly motivo: string | undefined,
  ) {
    super(mensagem);
  }
}
