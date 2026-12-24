/** Endings of file names and libraries that are no top-level domains, as in "Node.js". */
const NOT_DOMAINS = new Set(
  'js jsx mjs cjs ts tsx css scss html htm json xml yaml yml toml txt csv pdf png jpg jpeg gif svg webp mp3 mp4 exe dll dmg ini lock'.split(' '),
);

const WITH_SCHEME = /https?:\/\/\S+/iu;
/**
 * What comes before keeps out e-mail addresses and handles, what comes after the rest of a word.
 * An ending such as `.рф` can also be written as `.xn--p1ai`, the only kind with digits.
 */
const BARE_DOMAIN =
  /(?:^|[^\p{L}\p{N}@._-])((?:[\p{L}\p{N}](?:[\p{L}\p{N}_-]*[\p{L}\p{N}])?\.)+(\p{L}{2,63}|xn--[a-z\d-]{0,58}[a-z\d]))(?![\p{L}\p{N}@_-])/giu;

/**
 * The first thing in a text that X might turn into a link, or `null`. X also links names
 * such as "example.com". There are too many top-level domains to list, so anything of that
 * form counts, even "end.Next" without a space: a link that is missed costs money.
 */
export function findLink(text: string): string | null {
  const [url] = WITH_SCHEME.exec(text) ?? [];
  if (url) return url;
  for (const [, domain = null, ending = ''] of text.matchAll(BARE_DOMAIN)) {
    if (!NOT_DOMAINS.has(ending.toLowerCase())) return domain;
  }
  return null;
}
