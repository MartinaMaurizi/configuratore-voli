/**
 * Solver SAT con l'algoritmo DPLL (Davis–Putnam–Logemann–Loveland).
 *
 * La formula è in forma normale congiuntiva (CNF): un AND di clausole, ogni clausola un OR di letterali.
 * Un letterale è un intero: `+v` = variabile v vera, `-v` = variabile v falsa (v ≥ 1).
 *
 * Passi, ripetuti a ogni livello della ricerca:
 *  1. propagazione unitaria: una clausola non ancora vera con un solo letterale libero obbliga quel letterale;
 *     una clausola con tutti i letterali falsi è un conflitto (si torna indietro);
 *  2. letterali puri: una variabile che nelle clausole aperte compare con un solo segno prende quel valore;
 *  3. scelta: si prova una variabile libera a vero e, se porta a un conflitto, a falso (backtracking).
 *
 * Nessuna dipendenza: è codice puro, provato in test/dpll.test.ts contro la ricerca esaustiva.
 */

export type Literal = number;
export type Clause = readonly Literal[];
export type Assignment = ReadonlyMap<number, boolean>;

export interface SolveStats {
  /** scelte fatte al passo 3 */
  decisions: number;
  /** conflitti trovati (ognuno = un ritorno indietro) */
  conflicts: number;
}

export function solve(clauses: readonly Clause[], assumptions: readonly Literal[] = [], stats?: SolveStats): Assignment | null {
  for (const c of clauses) for (const l of c) if (!Number.isInteger(l) || l === 0) throw new Error(`letterale non valido: ${l}`);
  // le ipotesi (es. le scelte dell'utente) sono clausole di un solo letterale
  return dpll([...clauses, ...assumptions.map((l) => [l])], new Map(), stats ?? { decisions: 0, conflicts: 0 });
}

/** true se la formula, con le ipotesi, ha almeno una soluzione. */
export const satisfiable = (clauses: readonly Clause[], assumptions: readonly Literal[] = []) => solve(clauses, assumptions) !== null;

function dpll(clauses: readonly Clause[], assignment: Map<number, boolean>, stats: SolveStats): Map<number, boolean> | null {
  const a = assignment;
  const isTrue = (l: Literal) => a.get(Math.abs(l)) === l > 0;
  const isFree = (l: Literal) => !a.has(Math.abs(l));

  // 1. propagazione unitaria, finché obbliga qualcosa
  for (let changed = true; changed; ) {
    changed = false;
    for (const c of clauses) {
      if (c.some(isTrue)) continue;
      const free = c.filter(isFree);
      if (free.length === 0) {
        stats.conflicts++;
        return null;
      }
      if (free.length === 1) {
        a.set(Math.abs(free[0]!), free[0]! > 0);
        changed = true;
      }
    }
  }

  // 2. letterali puri (nelle sole clausole non ancora vere)
  const open = clauses.filter((c) => !c.some(isTrue));
  const literals = new Set(open.flat().filter(isFree));
  for (const l of literals) if (!literals.has(-l)) a.set(Math.abs(l), l > 0);

  // 3. scelta: la prima variabile libera di una clausola ancora aperta
  const pending = open.filter((c) => !c.some(isTrue));
  if (pending.length === 0) return a; // ogni clausola è vera: soluzione trovata
  const variable = Math.abs(pending[0]!.find(isFree)!);
  stats.decisions++;
  return dpll(clauses, new Map(a).set(variable, true), stats) ?? dpll(clauses, new Map(a).set(variable, false), stats);
}

/** Aiuto per scrivere formule con nomi leggibili invece dei numeri. */
export class Cnf {
  private readonly ids = new Map<string, number>();
  readonly clauses: Literal[][] = [];

  /** Letterale della variabile `name` (creata alla prima richiesta). */
  v(name: string): Literal {
    let id = this.ids.get(name);
    if (id === undefined) this.ids.set(name, (id = this.ids.size + 1));
    return id;
  }
  has(name: string): boolean {
    return this.ids.has(name);
  }
  add(...literals: Literal[]): this {
    this.clauses.push(literals);
    return this;
  }
  /** a → b, cioè (¬a ∨ b) */
  implies(a: Literal, b: Literal): this {
    return this.add(-a, b);
  }
  /** Valore di una variabile in una soluzione (undefined = indifferente). */
  value(solution: Assignment, name: string): boolean | undefined {
    const id = this.ids.get(name);
    return id === undefined ? undefined : solution.get(id);
  }
}
