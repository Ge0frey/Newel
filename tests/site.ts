import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { blake2b } from '@noble/hashes/blake2.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { getPublicKey, secretFromSeed, sign } from '@scure/sr25519';
import { vi } from 'vitest';
import type { Env, Statement } from '../worker/env';
import worker from '../worker/index';

/** The website's API in memory: its own code and its own SQL, on Node's SQLite, with a clock that the tests set. */

// Cloudflare's runtime has these two, Node 24 doesn't yet
Object.assign(Uint8Array.prototype, {
  toBase64(this: Uint8Array) {
    return Buffer.from(this).toString('base64');
  },
});
Object.assign(Uint8Array, { fromBase64: (s: string) => new Uint8Array(Buffer.from(s, 'base64')) });

type Value = string | number | null;

function database(): Env['DB'] & { sql: DatabaseSync } {
  const sql = new DatabaseSync(':memory:');
  sql.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'));
  const prepare = (text: string, values: Value[] = []): Statement => ({
    bind: (...given) => prepare(text, given as Value[]),
    first: async <T>() => (sql.prepare(text).get(...values) as T) ?? null,
    all: async <T>() => ({ results: sql.prepare(text).all(...values) as T[] }),
    run: async () => ({ meta: { changes: Number(sql.prepare(text).run(...values).changes) } }),
  });
  return {
    sql,
    prepare,
    batch: async (list) => {
      sql.exec('BEGIN');
      try {
        const done = [];
        for (const one of list) done.push(await one.run());
        sql.exec('COMMIT');
        return done;
      } catch (e) {
        sql.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const text = new TextEncoder();
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');

export interface Key {
  secret: Uint8Array;
  address: string;
}

/** A hotkey made from one number. */
export function key(n: number): Key {
  const secret = secretFromSeed(new Uint8Array(32).fill(n));
  const body = [42, ...getPublicKey(secret)];
  const sum = blake2b(new Uint8Array([...text.encode('SS58PRE'), ...body]), { dkLen: 64 });
  let value = BigInt(`0x${hex(new Uint8Array([...body, sum[0]!, sum[1]!]))}`);
  let address = '';
  for (; value > 0n; value /= 58n) address = ALPHABET[Number(value % 58n)] + address;
  return { secret, address };
}

export const VALIDATOR = key(1);
export const MINER = key(2);
export const OTHER = key(3);
export const STRANGER = key(4);

interface Signed {
  /** Changes one thing after signing, or signs something else. */
  receiver?: string;
  nonce?: string;
  body?: string | Uint8Array;
  path?: string;
}

export class Site {
  readonly db = database();
  env: Env = { DB: this.db, NEWEL_VALIDATOR_HOTKEY: VALIDATOR.address };
  private count = 0;

  /** Sets the clock. */
  at(time: string | number) {
    vi.setSystemTime(typeof time === 'string' ? Date.parse(time) : time);
  }

  async call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    const sent = body === undefined || typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
    const answer = await worker.fetch(new Request(`https://newel.test${path}`, { method, body: sent as BodyInit, headers }), this.env);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    const type = answer.headers.get('content-type') ?? '';
    const value: any = type.startsWith('application/json') ? JSON.parse(new TextDecoder().decode(bytes)) : bytes;
    return { status: answer.status, value, headers: answer.headers };
  }

  /** The same, signed the way Bittensor's SDK signs. */
  signed(who: Key, method: string, path: string, body: unknown = '', wrong: Signed = {}) {
    const sent = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
    const bytes = typeof sent === 'string' ? text.encode(sent) : sent;
    const nonce = wrong.nonce ?? `${Date.now()}${String(++this.count).padStart(6, '0')}`;
    const receiver = wrong.receiver ?? VALIDATOR.address;
    const lines = ['btauth/1', 'sr25519', method, path, hex(sha256(bytes)), nonce, who.address, receiver];
    const signature = hex(sign(who.secret, text.encode(lines.join('\n'))));
    const out = wrong.body ?? sent;
    return this.call(method, wrong.path ?? path, method === 'GET' ? undefined : out, {
      'X-Bittensor-Hotkey': who.address,
      'X-Bittensor-Nonce': nonce,
      'X-Bittensor-Signature': `0x${signature}`,
      'X-Bittensor-Receiver': receiver,
      'X-Bittensor-Crypto': 'sr25519',
    });
  }

  /** Two registered miners, as the validator reports them. */
  async register() {
    const hotkeys = { [VALIDATOR.address]: 0, [MINER.address]: 1, [OTHER.address]: 2 };
    return this.signed(VALIDATOR, 'PUT', '/api/miners', { hotkeys });
  }

  /** What the validator sends for a round: a line with the summary, then the whole round. */
  round(id: string, summary: Record<string, unknown>, doc: unknown = { id }) {
    return this.signed(VALIDATOR, 'PUT', `/api/rounds/${id}`, `${JSON.stringify({ id, ...summary })}\n${JSON.stringify(doc)}`);
  }
}
