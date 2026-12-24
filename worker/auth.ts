import { blake2b } from '@noble/hashes/blake2.js';
import { verify } from '@scure/sr25519';

/**
 * Bittensor's btauth/1 request signatures: "sent by this hotkey, to that hotkey, with exactly this body, just now".
 */
const MAX_AGE_MS = 60_000; // long enough for a large upload on a slow line
const MAX_AHEAD_MS = 5_000;
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const text = new TextEncoder();

export class Refused extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** The public key inside a Substrate address. */
export function publicKey(address: string): Uint8Array {
  let n = 0n;
  for (const c of address) {
    const digit = ALPHABET.indexOf(c);
    if (digit < 0) throw new Refused(401, 'not an address');
    n = n * 58n + BigInt(digit);
  }
  const raw = new Uint8Array(35);
  for (let i = 34; i >= 0; i--) {
    raw[i] = Number(n & 255n);
    n >>= 8n;
  }
  const sum = blake2b(new Uint8Array([...text.encode('SS58PRE'), ...raw.subarray(0, 33)]), { dkLen: 64 });
  if (n !== 0n || sum[0] !== raw[33] || sum[1] !== raw[34]) throw new Refused(401, 'not an address');
  return raw.slice(1, 33);
}

export const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function unhex(value: string): Uint8Array {
  const digits = value.replace(/^0x/, '');
  if (!/^([0-9a-f]{2})+$/i.test(digits)) throw new Refused(401, 'not a signature');
  return Uint8Array.from(digits.match(/../g)!, (b) => parseInt(b, 16));
}

// The first check after a start builds the curve's tables, which takes ten times as long as a check. Doing one here, while
// the Worker starts, keeps that out of the first caller's time limit. The key is a public development key.
verify(
  text.encode('warm-up'),
  unhex('e068ca6a6e5b566f6b404f673266120123d615b9b00d591d62316a4a2e5f064d22b2790d4a1ec6b0afff4c136f55c0182fd7510ae5dcbbc570135ade11377b87'),
  publicKey('5FQvufmVyeCiUsgaBgiAPxDmSMAuaTTnks1nq3X3wGvj5Zed'),
);

export interface Caller {
  hotkey: string;
  /** Nanoseconds, always 19 digits, so later requests sort after earlier ones. */
  nonce: string;
  signature: string;
  /** SHA-256 of the body. */
  digest: string;
}

export async function caller(request: Request, body: Uint8Array, receiver: string, now = Date.now()): Promise<Caller> {
  const head = (name: string) => request.headers.get(`X-Bittensor-${name}`) ?? '';
  const [hotkey, nonce, signature] = [head('Hotkey'), head('Nonce'), head('Signature')];
  if (!hotkey || !signature || !/^\d{19}$/.test(nonce)) throw new Refused(401, 'this call has to be signed');
  if (!receiver || head('Receiver') !== receiver) throw new Refused(401, 'signed for another validator');
  const crypto_ = head('Crypto');
  if (crypto_ && crypto_ !== 'sr25519') throw new Refused(401, 'only sr25519 hotkeys are supported');
  const age = now - Number(nonce.slice(0, 13));
  if (age > MAX_AGE_MS || age < -MAX_AHEAD_MS) throw new Refused(401, 'signed too long ago, or in the future');
  const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-256', body as BufferSource)));
  const url = new URL(request.url);
  const signed = ['btauth/1', 'sr25519', request.method, url.pathname + url.search, digest, nonce, hotkey, receiver].join('\n');
  let good = false;
  try {
    good = verify(text.encode(signed), unhex(signature), publicKey(hotkey));
  } catch {
    // a malformed signature or key throws instead of failing
  }
  if (!good) throw new Refused(401, 'the signature is wrong');
  return { hotkey, nonce, signature, digest };
}
