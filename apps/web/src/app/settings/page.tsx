import type { Metadata } from 'next';
import { SettingsScreen } from '../../components/settings/settings-screen';

export const metadata: Metadata = { title: 'Settings | Social CRM' };

/** `/settings?billing=done` is where a payment returns to. */
export default async function SettingsPage({ searchParams }: PageProps<'/settings'>) {
  const { billing } = await searchParams;
  return <SettingsScreen returnedFrom={billing === 'done' || billing === 'mock' ? billing : null} />;
}
