/** Signing in with an Ura account. Off on a personal installation, which needs no login. */
import { explainSignInFailure } from '@social-crm/core';
import { GoTrueClient } from '@supabase/auth-js';
import { useSyncExternalStore } from 'react';

interface AuthConfig {
  url: string;
  publishableKey: string;
}

/** `null` without logins. Next.js puts the values in when it builds, so they are written out. */
function readConfig(): AuthConfig | null {
  if (process.env.NEXT_PUBLIC_AUTH_MODE !== 'supabase') return null;
  return {
    url: (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').replace(/\/+$/, ''),
    publishableKey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? '',
  };
}
export const needsLogin = (): boolean => readConfig() !== null;

export type Session =
  | { status: 'loading' }
  | { status: 'signedOut' }
  /** The settings of this app are incomplete, so nobody can sign in. */
  | { status: 'misconfigured' }
  | { status: 'signedIn'; userId: string; email: string | null };

const LOADING: Session = { status: 'loading' };
let session: Session = LOADING;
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

/** Only in a browser: the session is kept there, and nobody is signed in on the server. */
function getClient(): GoTrueClient | null {
  const config = readConfig();
  if (client || !config || typeof window === 'undefined') return client;
  if (!URL.canParse(config.url) || !config.publishableKey) {
    session = { status: 'misconfigured' };
    return null;
  }
  client = new GoTrueClient({
    url: `${config.url}/auth/v1`,
    headers: { apikey: config.publishableKey },
    storageKey: 'social-crm-session',
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'pkce',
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

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  getClient();
  return () => listeners.delete(listener);
}
export const useSession = (): Session =>
  useSyncExternalStore(
    subscribe,
    () => session,
    () => LOADING,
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

/** Only here. The user stays signed in to other Ura apps, and on other devices. */
export async function signOut(): Promise<void> {
  await getClient()?.signOut({ scope: 'local' });
  update({ status: 'signedOut' });
}

const requireClient = (): GoTrueClient => {
  const auth = getClient();
  if (!auth) throw new Error('There is no login here');
  return auth;
};

/** Returns what went wrong, or `null`. */
export async function signIn(email: string, password: string): Promise<string | null> {
  const { error } = await requireClient().signInWithPassword({ email, password });
  return error && explainSignInFailure(error);
}

/** Creates an Ura account. `isConfirmed` is false if the user first has to open a link in an email. */
export async function signUp(
  email: string,
  password: string,
): Promise<{ error: string | null; isConfirmed: boolean }> {
  const { data, error } = await requireClient().signUp({
    email,
    password,
    options: { emailRedirectTo: window.location.origin },
  });
  return { error: error && explainSignInFailure(error), isConfirmed: data.session !== null };
}

/** Leaves this page, and returns to it signed in. */
export async function signInWithGoogle(): Promise<string | null> {
  const { error } = await requireClient().signInWithOAuth({
    provider: 'google',
    options: { redirectTo: window.location.origin },
  });
  return error && explainSignInFailure(error);
}

/** Whether Google is turned on in Supabase, which nobody has to repeat in the settings here. */
export async function hasGoogleLogin(signal: AbortSignal): Promise<boolean> {
  const config = readConfig();
  if (!config) return false;
  try {
    const response = await fetch(`${config.url}/auth/v1/settings`, {
      headers: { apikey: config.publishableKey },
      signal,
    });
    const settings = (await response.json()) as { external?: { google?: unknown } } | null;
    return settings?.external?.google === true;
  } catch {
    return false;
  }
}
