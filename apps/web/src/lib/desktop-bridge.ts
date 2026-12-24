import { isSocialUrl } from '@social-crm/core';
import { useSyncExternalStore } from 'react';

/** What the companion window may show. The desktop app decides, with the same list. */
export { isSocialUrl, SOCIAL_HOSTS } from '@social-crm/core';

/** Whether this page runs in the desktop app (`apps/desktop`) and not in a browser. */
export const isTauriDesktop = (): boolean =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/**
 * Opens a social network in the desktop app's companion window. Everything else, and
 * everything in a browser, opens in a new tab. The desktop app sends those to the browser.
 * Opens nothing but web pages: a `javascript:` link would run as part of this one.
 */
export async function openExternalOrSocialWebview(url: string, title?: string): Promise<void> {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) return;
  if (isTauriDesktop() && isSocialUrl(url)) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_social_webview', { url, title });
      return;
    } catch (error) {
      console.error('The companion window did not open.', error);
    }
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

/** Shows a notification of the operating system. Returns whether that was possible. */
export async function sendDesktopNotification(options: {
  title: string;
  body: string;
}): Promise<boolean> {
  if (!isTauriDesktop()) return false;
  try {
    const { isPermissionGranted, requestPermission, sendNotification } = await import(
      '@tauri-apps/plugin-notification'
    );
    if (!(await isPermissionGranted()) && (await requestPermission()) !== 'granted') return false;
    sendNotification(options);
    return true;
  } catch (error) {
    console.error('The notification was not shown.', error);
    return false;
  }
}

/** Storage can be full or turned off. `storage` is a function, because naming it can fail. */
export function readStored(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

/** `null` removes it. Returns whether that worked. */
export function store(storage: () => Storage, key: string, value: string | null): boolean {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

const MUTED_KEY = 'desktop-notifications-muted';
/** What the notifier has already seen. Kept for as long as the window is open. */
export const SEEN_KEY = 'desktop-notifications-seen';

/** What the user chose, if it could not be stored. It then lasts until the page is closed. */
let unsavedMute: boolean | null = null;
const isMuted = (): boolean =>
  unsavedMute ?? readStored(() => localStorage, MUTED_KEY) !== null;

const listeners = new Set<() => void>();
function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setNotificationsEnabled(isEnabled: boolean): void {
  const isStored = store(() => localStorage, MUTED_KEY, isEnabled ? null : 'true');
  unsavedMute = isStored ? null : !isEnabled;
  // What happens while they are off is no news when they are turned on again.
  if (!isEnabled) store(() => sessionStorage, SEEN_KEY, null);
  for (const listener of listeners) listener();
}

/** `false` while rendering on the server, so that both render the same at first. */
export const useIsDesktop = (): boolean =>
  useSyncExternalStore(subscribe, isTauriDesktop, () => false);

/** On unless the user turned them off. Always off in a browser. */
export const useNotificationsEnabled = (): boolean =>
  useSyncExternalStore(
    subscribe,
    () => isTauriDesktop() && !isMuted(),
    () => false,
  );
