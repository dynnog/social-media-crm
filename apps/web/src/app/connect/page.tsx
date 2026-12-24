import type { Metadata } from 'next';
import { ConnectScreen } from '../../components/connect-screen';

export const metadata: Metadata = {
  title: 'Connect an account | Social CRM',
  referrer: 'no-referrer',
};

export default function ConnectPage() {
  return <ConnectScreen />;
}
