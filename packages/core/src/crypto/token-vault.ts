import { DomainError } from '../errors.js';
import { fromBase64, randomBytes, toBase64Url, utf8 } from './encoding.js';

/** Never carries the key, the plaintext or the ciphertext. */
export class VaultError extends DomainError {
  readonly code = 'VAULT_FAILED';
}

export interface TokenVault {
  /**
   * `context` says what the value is for, such as one account's access token. It is
   * authenticated, so ciphertext copied to another row or column does not decrypt.
   */
  encrypt(plaintext: string, context: string): Promise<string>;
  /** Rejects with `VaultError` if the key, the context or any byte is wrong. */
  decrypt(ciphertext: string, context: string): Promise<string>;
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
/** Written in front of every ciphertext. A rotated key gets the next version. */
const KEY_VERSION = 'v1';

function parseKey(encoded: string): Uint8Array<ArrayBuffer> {
  const text = encoded.trim();
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  if (/^[0-9a-f]{64}$/i.test(text)) {
    bytes = Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
  } else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
    try {
      bytes = fromBase64(text);
    } catch {
      bytes = null;
    }
  }
  if (bytes?.length !== KEY_BYTES) {
    throw new VaultError('TOKEN_ENCRYPTION_KEY must be 32 bytes, written as 64 hex digits or base64');
  }
  return bytes;
}

/** AES-256-GCM with a fresh random IV per value. The key format is checked immediately. */
export function createTokenVault(encodedKey: string): TokenVault {
  const raw = parseKey(encodedKey);
  const key = crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const parameters = (iv: Uint8Array<ArrayBuffer>, context: string) => ({
    name: 'AES-GCM',
    iv,
    additionalData: utf8(`${KEY_VERSION}:${context}`),
    tagLength: 128,
  });

  return {
    async encrypt(plaintext, context) {
      const iv = randomBytes(IV_BYTES);
      // Web Crypto appends the 16-byte authentication tag to the ciphertext.
      const sealed = await crypto.subtle.encrypt(
        parameters(iv, context),
        await key,
        utf8(plaintext),
      );
      return [KEY_VERSION, toBase64Url(iv), toBase64Url(new Uint8Array(sealed))].join('.');
    },

    async decrypt(ciphertext, context) {
      const [version, iv, sealed, ...rest] = ciphertext.split('.');
      try {
        if (version !== KEY_VERSION || !iv || !sealed || rest.length > 0) throw new Error('format');
        const opened = await crypto.subtle.decrypt(
          parameters(fromBase64(iv), context),
          await key,
          fromBase64(sealed),
        );
        return new TextDecoder().decode(opened);
      } catch {
        // One message for every cause, and no `cause`, so nothing about the value leaks.
        throw new VaultError(
          'A stored credential could not be decrypted. Check TOKEN_ENCRYPTION_KEY, or reconnect the account.',
        );
      }
    },
  };
}
