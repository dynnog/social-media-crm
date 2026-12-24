import {
  isSocialUrl,
  linkedInProfileUrl,
  type CrmContactHandle,
  type Platform,
} from '@social-crm/core/client';
import { Linking } from 'react-native';

export {
  buildXReplyIntentUrl,
  isSocialUrl,
  manualReplyUrl,
  SOCIAL_HOSTS,
} from '@social-crm/core/client';

const PROFILE_URLS: Partial<Record<Platform, (handle: string) => string>> = {
  instagram: (handle) => `https://www.instagram.com/${encodeURIComponent(handle)}/`,
  facebook: (handle) => `https://www.facebook.com/${encodeURIComponent(handle)}`,
  threads: (handle) => `https://www.threads.com/@${encodeURIComponent(handle)}`,
  x: (handle) => `https://x.com/${encodeURIComponent(handle)}`,
  linkedin: linkedInProfileUrl,
};

/** `null` where profiles have no page that this app may open. */
export const profileUrl = ({ platform, handle }: CrmContactHandle): string | null =>
  PROFILE_URLS[platform]?.(handle) ?? null;

/**
 * Opens a page of a social network, in its app if the phone has it. Refuses every other
 * address. Returns whether something was opened.
 */
export async function openSocialDeepLink(url: string): Promise<boolean> {
  if (!isSocialUrl(url)) return false;
  try {
    // As it was understood when it was checked. The phone might read the original differently.
    await Linking.openURL(new URL(url).href);
    return true;
  } catch {
    return false;
  }
}
