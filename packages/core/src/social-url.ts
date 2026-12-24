/** The same list as in `apps/desktop/src-tauri/src/social_webview.rs`. */
export const SOCIAL_HOSTS: ReadonlySet<string> = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
  'x.com',
  'www.x.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'threads.net',
  'www.threads.net',
  'threads.com',
  'www.threads.com',
  'facebook.com',
  'www.facebook.com',
  'm.facebook.com',
  'linkedin.com',
  'www.linkedin.com',
  'm.linkedin.com',
]);

/** Whether it is an https page of one of the social networks, and nothing that looks like one. */
export function isSocialUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, username, password, port, hostname } = new URL(url);
  return protocol === 'https:' && !username && !password && !port && SOCIAL_HOSTS.has(hostname);
}
