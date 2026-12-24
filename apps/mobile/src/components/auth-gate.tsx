import { useState, type ReactNode } from 'react';
import { ScrollView } from 'react-native';
import { needsLogin, signIn, useSession } from '../lib/auth';
import { Button, Card, ErrorState, Field, Loading, styles, Txt } from './ui';

function SignIn() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  /** When this works, the whole screen goes away. */
  const submit = async () => {
    setIsBusy(true);
    setError(null);
    setError(
      await signIn(email.trim(), password).catch(() => 'Something went wrong. Try again.'),
    );
    setIsBusy(false);
  };

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Txt size="heading" bold accessibilityRole="header">
        Sign in with your Ura account
      </Txt>
      <Card>
        <Txt tone="muted">
          The same account as for UraLens and every other Ura app. If you have none yet, create one
          on the web.
        </Txt>
        <Txt bold>Email</Txt>
        <Field
          label="Email"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="email"
          keyboardType="email-address"
          textContentType="username"
          value={email}
          onChangeText={setEmail}
        />
        <Txt bold>Password</Txt>
        <Field
          label="Password"
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="current-password"
          textContentType="password"
          secureTextEntry
          value={password}
          onChangeText={setPassword}
        />
        {error && (
          <Txt tone="danger" accessibilityLiveRegion="polite">
            {error}
          </Txt>
        )}
        <Button
          label={isBusy ? 'One moment…' : 'Sign in'}
          variant="primary"
          disabled={isBusy || email.trim() === '' || password === ''}
          onPress={() => void submit()}
        />
      </Card>
    </ScrollView>
  );
}

/** Shows the app to whoever is signed in, and to everyone where there are no logins. */
export function AuthGate({ children }: { children: (userId: string | null) => ReactNode }) {
  const session = useSession();
  if (!needsLogin()) return children(null);
  if (session.status === 'signedIn') return children(session.userId);
  if (session.status === 'signedOut') return <SignIn />;
  if (session.status === 'loading') return <Loading label="Starting" />;
  return (
    <ErrorState
      title="Nobody can sign in here yet"
      error={
        new Error(
          'This app was built without EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY.',
        )
      }
    />
  );
}
