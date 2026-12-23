import { useState } from 'react';
import {
  openExternalOrSocialWebview,
  sendDesktopNotification,
  setNotificationsEnabled,
  useIsDesktop,
  useNotificationsEnabled,
} from '../lib/desktop-bridge';
import { TEXT_BUTTON } from './ui';

const SITES = [
  { name: 'Instagram', url: 'https://www.instagram.com/' },
  { name: 'X', url: 'https://x.com/' },
  { name: 'Threads', url: 'https://www.threads.com/' },
  { name: 'LinkedIn', url: 'https://www.linkedin.com/' },
] as const;

/** What only the desktop app can do. Shows nothing in a browser. */
export function DesktopBar() {
  const isDesktop = useIsDesktop();
  const isEnabled = useNotificationsEnabled();
  const [testResult, setTestResult] = useState('');
  if (!isDesktop) return null;

  const sendTest = async () => {
    const wasSent = await sendDesktopNotification({
      title: 'Test notification',
      body: 'Notifications from Social Media CRM look like this.',
    });
    setTestResult(wasSent ? 'Sent' : "Couldn't send it");
  };

  return (
    <div
      role="group"
      aria-label="Desktop companion"
      className="mx-auto flex max-w-2xl flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 text-sm"
    >
      <span className="text-muted">Open beside:</span>
      {SITES.map(({ name, url }) => (
        <button
          key={name}
          type="button"
          onClick={() => void openExternalOrSocialWebview(url, name)}
          className={TEXT_BUTTON}
        >
          {name}
        </button>
      ))}
      <span className="ml-auto flex items-center gap-4">
        <span role="status" className="text-muted">
          {testResult}
        </span>
        {isEnabled && (
          <button type="button" onClick={() => void sendTest()} className={TEXT_BUTTON}>
            Test notification
          </button>
        )}
        <button
          type="button"
          role="switch"
          aria-checked={isEnabled}
          aria-label="Desktop notifications"
          onClick={() => {
            setTestResult('');
            setNotificationsEnabled(!isEnabled);
          }}
          className={TEXT_BUTTON}
        >
          Notifications {isEnabled ? 'on' : 'off'}
        </button>
      </span>
    </div>
  );
}
