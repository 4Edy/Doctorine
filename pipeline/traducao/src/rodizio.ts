/**
 * Rodízio de credenciais (chave × modelo). Cada par tem cota própria nos planos gratuitos: quando um
 * bate o limite, o próximo assume e o primeiro só volta quando o bloqueio vence. Chave que a API
 * recusa sai do rodízio de vez. O rótulo nunca contém a chave (é o que vai para a tela).
 */
export interface Credencial {
  chave: string;
  modelo: string | undefined;
  /** Texto seguro para mostrar: "chave 2 · gemini-3.5-flash". */
  rotulo: string;
}

export class Rodizio {
  private readonly bloqueadaAte = new Map<Credencial, number>();
  private readonly mortas = new Set<Credencial>();
  private readonly falhas = new Map<Credencial, number>();
  private ultimo = -1;

  constructor(
    readonly credenciais: readonly Credencial[],
    private readonly agora: () => number = Date.now,
  ) {}

  /** Próxima credencial livre, em roda a partir da última usada; `undefined` se todas estão bloqueadas ou recusadas. */
  proxima(): Credencial | undefined {
    const n = this.credenciais.length;
    for (let passo = 1; passo <= n; passo++) {
      const k = (this.ultimo + passo) % n;
      const c = this.credenciais[k] as Credencial;
      if (this.mortas.has(c) || (this.bloqueadaAte.get(c) ?? 0) > this.agora()) continue;
      this.ultimo = k;
      return c;
    }
    return undefined;
  }

  bloquear(c: Credencial, ms: number): void {
    const ate = this.agora() + ms;
    this.bloqueadaAte.set(c, Math.max(this.bloqueadaAte.get(c) ?? 0, ate));
  }

  /** Tira do rodízio (chave recusada pela API). */
  matar(c: Credencial): void {
    this.mortas.add(c);
  }

  /** Tira do rodízio todas as credenciais deste modelo (a API não o aceita, com qualquer chave). */
  matarModelo(modelo: string | undefined): number {
    let n = 0;
    for (const c of this.credenciais) {
      if (c.modelo === modelo && !this.mortas.has(c)) {
        this.mortas.add(c);
        n++;
      }
    }
    return n;
  }

  /** Conta uma falha sem ser de limite (rede, tempo esgotado, 5xx) e devolve quantas seguidas. */
  falhou(c: Credencial): number {
    const n = (this.falhas.get(c) ?? 0) + 1;
    this.falhas.set(c, n);
    return n;
  }
  funcionou(c: Credencial): void {
    this.falhas.delete(c);
  }

  get vivas(): number {
    return this.credenciais.filter((c) => !this.mortas.has(c)).length;
  }

  /** Quanto falta (ms) até a primeira credencial viva voltar; `undefined` se nenhuma está viva. */
  esperaAteLiberar(): number | undefined {
    const ate = this.credenciais
      .filter((c) => !this.mortas.has(c))
      .map((c) => this.bloqueadaAte.get(c) ?? 0);
    if (ate.length === 0) return undefined;
    return Math.max(1000, Math.min(...ate) - this.agora());
  }
}
