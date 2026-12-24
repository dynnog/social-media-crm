import { useEffect, useId, useState, type FormEvent } from 'react';
import { hasGoogleLogin, signIn, signInWithGoogle, signUp } from '../../lib/auth';
import { Button, FIELD, TEXT_BUTTON } from '../ui';

/** The same as in Supabase, which checks it and can ask for more. */
const MIN_PASSWORD_LENGTH = 8;

/** Where Supabase says that a link in an email no longer works. */
const hasFailedLink = (): boolean =>
  /[#?&]error(?:_code|_description)?=/.test(`${window.location.search}${window.location.hash}`);

export function SignIn() {
  const [isNew, setIsNew] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [isSent, setIsSent] = useState(false);
  const [hasGoogle, setHasGoogle] = useState(false);
  const [error, setError] = useState<string | null>(() =>
    hasFailedLink() ? 'That link has expired or was already used. Sign in, or ask for a new one.' : null,
  );
  const ids = { email: useId(), password: useId(), hint: useId() };

  useEffect(() => {
    const controller = new AbortController();
    void hasGoogleLogin(controller.signal).then((has) => {
      if (!controller.signal.aborted) setHasGoogle(has);
    });
    return () => controller.abort();
  }, []);

  /** When this works, the whole screen goes away. */
  const run = async (attempt: () => Promise<string | null>) => {
    setIsBusy(true);
    setError(null);
    setError(await attempt().catch(() => 'Something went wrong. Try again.'));
    setIsBusy(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      if (!isNew) return signIn(email, password);
      const result = await signUp(email, password);
      if (result.error === null && !result.isConfirmed) setIsSent(true);
      return result.error;
    });
  };

  if (isSent) {
    return (
      <div role="status" className="rounded-xl border border-line bg-surface p-6 text-center">
        <h1 className="text-xl font-bold tracking-tight">Check your email</h1>
        <p className="mt-2 text-sm text-muted">
          Open the link that we sent to <strong className="break-words">{email}</strong>. If you
          already have an Ura account, there is none: sign in with it instead.
        </p>
        <Button
          className="mt-4"
          onClick={() => {
            setIsSent(false);
            setIsNew(false);
          }}
        >
          Back to sign in
        </Button>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-line bg-surface p-6">
      <h1 className="text-xl font-bold tracking-tight">
        {isNew ? 'Create your Ura account' : 'Sign in with your Ura account'}
      </h1>
      <p className="mt-1 text-sm text-muted">
        {isNew
          ? 'It works for this app, UraLens and every other Ura app. You start with 14 days of Creator, without a card.'
          : 'The same account as for UraLens and every other Ura app.'}
      </p>

      <form onSubmit={submit} className="mt-5 space-y-4">
        <div>
          <label htmlFor={ids.email} className="mb-1 block text-sm font-semibold">
            Email
          </label>
          <input
            id={ids.email}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={FIELD}
          />
        </div>
        <div>
          <label htmlFor={ids.password} className="mb-1 block text-sm font-semibold">
            Password
          </label>
          <input
            id={ids.password}
            type="password"
            autoComplete={isNew ? 'new-password' : 'current-password'}
            required
            minLength={isNew ? MIN_PASSWORD_LENGTH : undefined}
            aria-describedby={isNew ? ids.hint : undefined}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={FIELD}
          />
          {isNew && (
            <p id={ids.hint} className="mt-1 text-xs text-muted">
              At least {MIN_PASSWORD_LENGTH} characters
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" className="w-full" disabled={isBusy}>
          {isBusy ? 'One moment…' : isNew ? 'Create account' : 'Sign in'}
        </Button>
      </form>

      {hasGoogle && (
        <Button className="mt-3 w-full" disabled={isBusy} onClick={() => void run(signInWithGoogle)}>
          Continue with Google
        </Button>
      )}

      <p className="mt-5 text-center text-sm text-muted">
        {isNew ? 'Already have one?' : 'New here?'}{' '}
        <button
          type="button"
          className={TEXT_BUTTON}
          onClick={() => {
            setIsNew(!isNew);
            setError(null);
          }}
        >
          {isNew ? 'Sign in' : 'Create an account'}
        </button>
      </p>
    </div>
  );
}
