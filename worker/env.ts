/** The few parts of Cloudflare's runtime that the Worker uses. */
export interface Statement {
  bind(...values: unknown[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface Env {
  DB: { prepare(sql: string): Statement; batch(list: Statement[]): Promise<{ meta: { changes: number } }[]> };
  NEWEL_VALIDATOR_HOTKEY: string;
}
