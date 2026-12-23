import { crmContactHandleSchema } from './schemas.js';

const LINKEDIN_HOSTS = new Set(['linkedin.com', 'www.linkedin.com']);

/** The profile that a LinkedIn handle belongs to. */
export const linkedInProfileUrl = (handle: string): string =>
  `https://www.linkedin.com/in/${encodeURIComponent(handle)}/`;

/** The handle in the address of a LinkedIn profile, or `null` if it is anything else. */
export function linkedInHandleOf(address: string): string | null {
  if (!URL.canParse(address.trim())) return null;
  const url = new URL(address.trim());
  if (
    url.protocol !== 'https:' ||
    !LINKEDIN_HOSTS.has(url.hostname) ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== ''
  ) {
    return null;
  }
  const slug = /^\/in\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if (!slug) return null;
  let handle: string;
  try {
    handle = decodeURIComponent(slug).normalize('NFC');
  } catch {
    return null;
  }
  return crmContactHandleSchema.safeParse({ platform: 'linkedin', handle }).data?.handle ?? null;
}
