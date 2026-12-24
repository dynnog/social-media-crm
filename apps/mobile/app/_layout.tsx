import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { Slot } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MobileNotifier } from '../src/components/mobile-notifier';
import { BannerSlot } from '../src/components/sheet';
import { Loading } from '../src/components/ui';
import { returnTracker } from '../src/lib/interaction-return';
import { createQueryClient } from '../src/lib/queries';
import { loadSettings } from '../src/lib/settings';
import { useColors } from '../src/lib/theme';

function Shell() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flex: 1, paddingTop: insets.top, backgroundColor: colors.canvas }}>
      <StatusBar style="auto" />
      <BannerSlot />
      <Slot />
      <MobileNotifier />
    </View>
  );
}

export default function RootLayout() {
  const [queryClient] = useState(createQueryClient);
  const [isReady, setIsReady] = useState(false);

  useEffect(() => {
    // Nothing may be asked before it is known where the API is.
    void loadSettings().then(() => setIsReady(true));
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      returnTracker.changeAppState(state);
      focusManager.setFocused(state === 'active');
    });
    return () => subscription.remove();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <SafeAreaProvider>{isReady ? <Shell /> : <Loading label="Starting" />}</SafeAreaProvider>
    </QueryClientProvider>
  );
}
