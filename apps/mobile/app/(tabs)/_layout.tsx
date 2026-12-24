import Ionicons from '@expo/vector-icons/Ionicons';
import { Tabs } from 'expo-router/js-tabs';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useColors } from '../../src/lib/theme';

/** Leaves room for the labels, which are cut off at the usual height with some fonts. */
const TAB_BAR_HEIGHT = 56;

const TABS = [
  { name: 'index', title: 'Feed', icon: 'newspaper-outline' },
  { name: 'contacts', title: 'Contacts', icon: 'people-outline' },
  { name: 'briefings', title: 'Briefings', icon: 'sparkles-outline' },
  { name: 'settings', title: 'Settings', icon: 'settings-outline' },
] as const;

export default function TabLayout() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor: colors.canvas },
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.muted,
        tabBarStyle: {
          height: TAB_BAR_HEIGHT + insets.bottom,
          backgroundColor: colors.surface,
          borderTopColor: colors.line,
        },
      }}
    >
      {TABS.map(({ name, title, icon }) => (
        <Tabs.Screen
          key={name}
          name={name}
          options={{
            title,
            tabBarIcon: ({ focused, size }) => (
              <Ionicons name={icon} color={focused ? colors.accent : colors.muted} size={size} />
            ),
          }}
        />
      ))}
    </Tabs>
  );
}
