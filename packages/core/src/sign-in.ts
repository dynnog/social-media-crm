/** What Supabase says about a login that failed. */
export interface SignInFailure {
  message: string;
  code?: string | undefined;
  /** Left out or 0 if there was no answer. */
  status?: number | undefined;
}

/** In words for the user. An unknown address and a wrong password sound the same, on purpose. */
export function explainSignInFailure({ message, code, status }: SignInFailure): string {
  if (code === 'invalid_credentials') return 'The email address or the password is wrong.';
  if (code === 'email_not_confirmed') {
    return 'Confirm your email address first, with the link that we sent you.';
  }
  if (code === 'weak_password') return `Choose a stronger password. ${message}`;
  if (status === 429) return 'Too many tries. Wait a minute, and try again.';
  if (!status || status >= 500) return "Can't reach the Ura login. Try again in a moment.";
  return message;
}
