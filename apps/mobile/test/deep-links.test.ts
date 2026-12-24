import { Linking } from 'react-native';
import {
  buildXReplyIntentUrl,
  isSocialUrl,
  openSocialDeepLink,
  profileUrl,
  SOCIAL_HOSTS,
} from '../src/lib/deep-links';

const HOSTS = [
  ...['instagram.com', 'www.instagram.com', 'm.instagram.com'],
  ...['x.com', 'www.x.com', 'mobile.x.com', 'twitter.com', 'www.twitter.com'],
  ...['threads.net', 'www.threads.net', 'threads.com', 'www.threads.com'],
  ...['facebook.com', 'www.facebook.com', 'm.facebook.com'],
  ...['linkedin.com', 'www.linkedin.com', 'm.linkedin.com'],
];
const UNSAFE = [
  'http://instagram.com/p/1',
  'javascript:alert(1)',
  'JavaScript://x.com/%0aalert(1)',
  'file:///etc/passwd',
  'data:text/html,<script>alert(1)</script>',
  'intent://x.com/#Intent;scheme=https;end',
  'instagram://user?username=a',
  'https://evil-instagram.com/p/1',
  'https://instagram.com.evil.example/p/1',
  'https://evil.example/instagram.com',
  'https://login.instagram.com/',
  'https://instagram.com@evil.example/',
  'https://me@instagram.com/',
  'https://me:secret@instagram.com/',
  'https://instagram.com:8443/',
  'https://evil.example\\@instagram.com/',
  'https://evil.example#@instagram.com/',
  'https://instаgram.com/',
  '//instagram.com/p/1',
  'instagram.com/p/1',
  '',
];

/** What phones use: Expo replaces the `URL` of React Native, which cannot do this, with it. */
const { URL: PhoneURL } = jest.requireActual<{ URL: typeof URL }>(
  require.resolve('whatwg-url-minimum', { paths: [require.resolve('expo/package.json')] }),
);

describe.each([
  ['Node', URL],
  ['a phone', PhoneURL],
])('with the URL class of %s', (_name, Implementation) => {
  const original = globalThis.URL;
  let openURL: jest.SpyInstance;
  beforeEach(() => {
    globalThis.URL = Implementation;
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  });
  afterEach(() => {
    globalThis.URL = original;
  });

  it('opens pages on exactly the 18 known hosts', async () => {
    expect([...SOCIAL_HOSTS].sort()).toEqual([...HOSTS].sort());
    expect(HOSTS).toHaveLength(18);
    for (const host of HOSTS) {
      const url = `https://${host}/p/1?a=b`;
      expect(isSocialUrl(url)).toBe(true);
      expect(await openSocialDeepLink(url)).toBe(true);
      expect(openURL).toHaveBeenLastCalledWith(url);
    }
  });

  it.each(UNSAFE)('never opens %s', async (url) => {
    expect(await openSocialDeepLink(url)).toBe(false);
    expect(openURL).not.toHaveBeenCalled();
  });

  it('opens an address as it was understood when it was checked', async () => {
    expect(await openSocialDeepLink('HTTPS://X.com\\@evil.example/a')).toBe(true);
    expect(openURL).toHaveBeenCalledWith('https://x.com/@evil.example/a');
  });

  it('puts a draft for X into the link, whatever is in it', async () => {
    const draft = 'Nice & "true"? 100% #yes\n+1 👍 https://a.example/?b=c&in_reply_to=9';
    const url = buildXReplyIntentUrl('123', draft);
    const { origin, pathname, searchParams } = new Implementation(url);
    expect(origin + pathname).toBe('https://x.com/intent/tweet');
    expect([...searchParams]).toEqual([['in_reply_to', '123'], ['text', draft]]);
    await openSocialDeepLink(url);
    expect(openURL).toHaveBeenCalledWith(url);
    expect(buildXReplyIntentUrl('123', '  ')).toBe('https://x.com/intent/tweet?in_reply_to=123');
  });

  it('knows where profiles are', () => {
    const urls = (['instagram', 'facebook', 'threads', 'x', 'linkedin'] as const).map((platform) =>
      profileUrl({ platform, handle: 'josé.b' }),
    );
    expect(urls).toEqual([
      'https://www.instagram.com/jos%C3%A9.b/',
      'https://www.facebook.com/jos%C3%A9.b',
      'https://www.threads.com/@jos%C3%A9.b',
      'https://x.com/jos%C3%A9.b',
      'https://www.linkedin.com/in/jos%C3%A9.b/',
    ]);
    for (const url of urls) expect(url && isSocialUrl(url)).toBe(true);
    expect(profileUrl({ platform: 'youtube', handle: 'a' })).toBeNull();
  });
});

it('says so if the phone cannot open it', async () => {
  jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('No app'));
  expect(await openSocialDeepLink('https://x.com/a')).toBe(false);
});
