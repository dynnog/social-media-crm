import { describe, expect, it } from 'vitest';
import * as client from '../src/client.js';
import * as core from '../src/index.js';

declare global {
  interface ImportMeta {
    /** From Vite, which runs the tests. This package has no types for files. */
    glob(pattern: string, options: object): Record<string, string>;
  }
}
/** The code of every module, by its path. */
const SOURCES = import.meta.glob('../src/**/*.ts', { query: '?raw', import: 'default', eager: true });

/** Every module that is loaded along with this one, with its code but not its comments. */
function reachableFrom(entry: string): Map<string, string> {
  const found = new Map<string, string>();
  const visit = (name: string) => {
    if (found.has(name)) return;
    const source = SOURCES[`../src/${name}`];
    if (source === undefined) throw new Error(`There is no ${name}`);
    const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    found.set(name, code);
    for (const [, target = ''] of code.matchAll(/from '(\.[^']+)\.js'/g)) {
      visit(new URL(`${target}.ts`, `https://src/${name}`).pathname.slice(1));
    }
  };
  visit(entry);
  return found;
}

describe('@social-crm/core/client', () => {
  it('is part of the main entry point, so both mean the same', () => {
    expect(core).toMatchObject(client);
  });

  it('needs nothing that React Native lacks', () => {
    const modules = reachableFrom('client.ts');
    expect(modules.size).toBeGreaterThan(8);
    for (const [name, code] of modules) {
      expect(name).not.toMatch(/^(adapters|crypto)\/|provider\.ts$|^ids\.ts$/);
      const packages = [...code.matchAll(/from '([^.'][^']*)'/g)].map((match) => match[1]);
      expect(packages.filter((other) => other !== 'zod'), name).toEqual([]);
      expect(code, name).not.toMatch(/\bcrypto\b|\bBuffer\b|\bprocess\b|\bAbortSignal\b/);
      expect(code, name).not.toMatch(/\bIntl\.(?!DateTimeFormat)/);
    }
  });
});

describe('isSocialUrl', () => {
  it('accepts exactly the known hosts over https', () => {
    expect(client.SOCIAL_HOSTS.size).toBe(18);
    for (const host of client.SOCIAL_HOSTS) {
      expect(client.isSocialUrl(`https://${host}/someone?a=b#c`)).toBe(true);
      expect(client.isSocialUrl(`http://${host}/`)).toBe(false);
      expect(client.isSocialUrl(`https://${host}.evil.example/`)).toBe(false);
      expect(client.isSocialUrl(`https://evil-${host}/`)).toBe(false);
      expect(client.isSocialUrl(`https://${host}:8443/`)).toBe(false);
      expect(client.isSocialUrl(`https://me@${host}/`)).toBe(false);
    }
  });

  it.each(['', 'x.com', 'javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', '//x.com'])(
    'refuses %j',
    (url) => expect(client.isSocialUrl(url)).toBe(false),
  );
});

it('counts emoji as Intl.Segmenter would split them', () => {
  const pieces = [
    ...['👍', '👍🏽', '👩‍👩‍👧', '🏳️‍🌈', '❤️', '🇩🇪', '🇫', '🏴󠁧󠁢󠁥󠁮󠁧󠁿', '✨', '©', '1️⃣'],
    ...['a', 'é', 'e\u0301', '日', ' ', '\n', '.', 'क्षि'],
  ];
  const segmenter = new Intl.Segmenter();
  const isEmoji = /\p{Extended_Pictographic}|\p{Regional_Indicator}/u;
  const expected = (text: string) =>
    [...segmenter.segment(text.normalize('NFC'))].reduce(
      (sum, { segment }) =>
        sum +
        (isEmoji.test(segment) ? new TextEncoder().encode(segment).length : [...segment].length),
      0,
    );
  // Always the same sequence, so that a failure can be repeated.
  let seed = 7;
  const next = (max: number) => (seed = (seed * 48_271) % 2_147_483_647) % max;
  for (let round = 0; round < 2_000; round += 1) {
    const text = Array.from({ length: 1 + next(8) }, () => pieces[next(pieces.length)]).join('');
    expect(client.countCharacters('threads', text), JSON.stringify(text)).toBe(expected(text));
  }
});
