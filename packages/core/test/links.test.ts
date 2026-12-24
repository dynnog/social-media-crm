import { describe, expect, it } from 'vitest';
import { findLink, ReplyLinkBlockedError } from '../src/index.js';

describe('findLink', () => {
  it.each([
    ['See https://example.com', 'https://example.com'],
    ['http://t.co/abc', 'http://t.co/abc'],
    ['HTTPS://EXAMPLE.COM/a?b=c#d ok', 'HTTPS://EXAMPLE.COM/a?b=c#d'],
    ['(https://1.2.3.4)', 'https://1.2.3.4)'],
    ['[www.example.com](https://www.example.com)', 'https://www.example.com)'],
    ['www.example.com', 'www.example.com'],
    ['go to example.com.', 'example.com'],
    ['shop.example.co.uk/sale is on', 'shop.example.co.uk'],
    ['"my-site.io"', 'my-site.io'],
    ['a\nexample.app\nb', 'example.app'],
    ['münchen.de', 'münchen.de'],
    ['пример.рф', 'пример.рф'],
    ['see xn--e1afmkfd.xn--p1ai now', 'xn--e1afmkfd.xn--p1ai'],
    ['example.xn--p1ai.', 'example.xn--p1ai'],
    ['EXAMPLE.XN--P1AI/path', 'EXAMPLE.XN--P1AI'],
    ['shop.xn--fiqs8s', 'shop.xn--fiqs8s'],
    ['ftp://example.com', 'example.com'],
    // Not a link to a reader, but one to X.
    ['Read README.md first', 'README.md'],
    ['Thanks.Great work', 'Thanks.Great'],
    ['Node.js runs on example.dev', 'example.dev'],
  ])('finds the link in %j', (text, link) => expect(findLink(text)).toBe(link));

  it.each([
    'Thanks. Great work',
    'Wait...what? Yes..no',
    'e.g. this, i.e. that, at 10.30am or 9.a.m., U.S.A.',
    'Node.js, Next.js and tsconfig.json',
    'It costs $4.50 or 3.5mm, version 1.2.3',
    'Write to jane.doe@example.com',
    'Ask @some.body',
    'Write to jane@example.xn--p1ai',
    'Neither xn--p1ai nor example.xn-- is one',
    'https:// is a scheme and www is not a link',
    '',
  ])('finds none in %j', (text) => expect(findLink(text)).toBeNull());

  it('copes with long texts at once', () => {
    for (const part of ['a.', 'a-', 'a_', '.', 'aa.a1.', 'xn--', 'a.xn--a-']) {
      const start = performance.now();
      findLink(part.repeat(10_000 / part.length));
      expect(performance.now() - start, part).toBeLessThan(500);
    }
  });
});

it('says which link is in the way, but not all of a long one', () => {
  expect(new ReplyLinkBlockedError('example.com').message).toMatch(/\$0\.20.*"example\.com"/);
  const long = new ReplyLinkBlockedError(`https://example.com/${'x'.repeat(500)}`);
  expect(long.message.length).toBeLessThan(300);
});
