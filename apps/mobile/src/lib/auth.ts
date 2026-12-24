/** Signing in with an Ura account. Off for a personal installation, which has `MOBILE_API_TOKEN`. */
import { explainSignInFailure } from '@social-crm/core/client';
import { GoTrueClient, type SupportedStorage } from '@supabase/auth-js';
import { useSyncExternalStore } from 'react';
import { readSecureJson, writeSecureJson } from './storage';

interface AuthConfig {
  url: string;
  publishableKey: string;
}

/** `null` without logins. Expo puts the values in when it bundles, so they are written out. */
function readConfig(): AuthConfig | null {
  if (process.env.EXPO_PUBLIC_AUTH_MODE !== 'supabase') return null;
  return {
    url: (process.env.EXPO_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, ''),
    publishableKey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '',
  };
}
export const needsLogin = (): boolean => readConfig() !== null;

export type Session =
  | { status: 'loading' }
  | { status: 'signedOut' }
  /** The app was built without what it needs, so nobody can sign in. */
  | { status: 'misconfigured' }
  | { status: 'signedIn'; userId: string; email: string | null };

/** What could not be stored securely stays here, until the app is closed. Never anywhere else. */
const unsaved = new Map<string, string>();
const storage: SupportedStorage = {
  getItem: async (key) => unsaved.get(key) ?? (await readSecureJson(key)),
  async setItem(key, value) {
    if (await writeSecureJson(key, value)) unsaved.delete(key);
    else unsaved.set(key, value);
  },
  async removeItem(key) {
    unsaved.delete(key);
    await writeSecureJson(key, null);
  },
};

let session: Session = { status: 'loading' };
let client: GoTrueClient | null = null;
const listeners = new Set<() => void>();

function update(next: Session): void {
  const isSame =
    session.status === next.status &&
    (session.status !== 'signedIn' || next.status !== 'signedIn' || session.userId === next.userId);
  if (isSame) return;
  session = next;
  for (const listener of listeners) listener();
}

function getClient(): GoTrueClient | null {
  const config = readConfig();
  if (client || !config) return client;
  if (!URL.canParse(config.url) || !config.publishableKey) {
    session = { status: 'misconfigured' };
    return null;
  }
  client = new GoTrueClient({
    url: `${config.url}/auth/v1`,
    headers: { apikey: config.publishableKey },
    storageKey: 'ura-session',
    storage,
    persistSession: true,
    autoRefreshToken: true,
    // There is no address bar that a login could return to.
    detectSessionInUrl: false,
  });
  client.onAuthStateChange((_event, current) => {
    update(
      current
        ? { status: 'signedIn', userId: current.user.id, email: current.user.email ?? null }
        : { status: 'signedOut' },
    );
  });
  return client;
}

const getSession = () => session;
export const useSession = (): Session =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      getClient();
      return () => listeners.delete(listener);
    },
    getSession,
    getSession,
  );

/** For a request to the API. `null` without logins, or if nobody is signed in. */
export async function getAccessToken(): Promise<string | null> {
  const auth = getClient();
  if (!auth) return null;
  // Renews it first if it is about to run out.
  const { data } = await auth.getSession();
  return data.session?.access_token ?? null;
}

/** After the API has refused a token. Returns a new one, or signs out and returns `null`. */
export async function renewAccessToken(): Promise<string | null> {
  const auth = getClient();
  if (!auth) return null;
  const { data } = await auth.refreshSession();
  if (data.session) return data.session.access_token;
  await signOut();
  return null;
}

/** Only on this phone. The user stays signed in to other Ura apps, and on other devices. */
export async function signOut(): Promise<void> {
  await getClient()?.signOut({ scope: 'local' });
  update({ status: 'signedOut' });
}

/** Returns what went wrong, or `null`. */
export async function signIn(email: string, password: string): Promise<string | null> {
  const auth = getClient();
  if (!auth) return 'Nobody can sign in here.';
  const { error } = await auth.signInWithPassword({ email, password });
  return error && explainSignInFailure(error);
}

/** Phones stop timers while an app is in the background, so the session is not renewed there. */
export function setAppActive(isActive: boolean): void {
  if (!client) return;
  void (isActive ? client.startAutoRefresh() : client.stopAutoRefresh());
}
