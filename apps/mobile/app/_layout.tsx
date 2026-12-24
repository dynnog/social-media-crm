import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { Slot } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState, type ReactNode } from 'react';
import { AppState, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { AuthGate } from '../src/components/auth-gate';
import { MobileNotifier } from '../src/components/mobile-notifier';
import { BannerSlot } from '../src/components/sheet';
import { Loading } from '../src/components/ui';
import { setAppActive } from '../src/lib/auth';
import { returnTracker } from '../src/lib/interaction-return';
import { createQueryClient } from '../src/lib/queries';
import { loadSettings } from '../src/lib/settings';
import { useColors } from '../src/lib/theme';

/** Made anew for each user, so that nobody sees what was loaded for somebody else. */
function UserData({ children }: { children: ReactNode }) {
  const [queryClient] = useState(createQueryClient);
  return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
}

function Shell() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.canvas }}>
      <StatusBar style="auto" />
      <AuthGate>
        {(userId) => (
          <UserData key={userId}>
            <BannerSlot />
            <Slot />
            <MobileNotifier />
          </UserData>
        )}
      </AuthGate>
    </View>
  );
}

export default function RootLayout() {
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    // Nothing may be asked before it is known where the API is.
    void loadSettings().then(() => setIsReady(true));
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      returnTracker.changeAppState(state);
      focusManager.setFocused(state === 'active');
      setAppActive(state === 'active');
    });
    return () => subscription.remove();
  }, []);

  return (
    <SafeAreaProvider>{isReady ? <Shell /> : <Loading label="Starting" />}</SafeAreaProvider>
  );
}
