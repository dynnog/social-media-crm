import {
  describeSpending,
  describeWatchlistLimit,
  PLATFORM_LABELS,
  type AccountOverview,
  type SyncReport,
} from '@social-crm/core/client';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ScrollView, Switch, View } from 'react-native';
import { AccountSettings, McpConsentSettings, PlanSettings } from '../../src/components/plan-settings';
import { Badge, Button, Card, Field, Notice, Row, styles, Txt } from '../../src/components/ui';
import { needsLogin } from '../../src/lib/auth';
import { returnTracker } from '../../src/lib/interaction-return';
import { requestNotificationPermission } from '../../src/lib/notifications';
import { useAccounts, useConnection, useSync, useUsage } from '../../src/lib/queries';
import {
  DEFAULT_BASE_URL,
  normalizeBaseUrl,
  saveConnection,
  saveNotificationsEnabled,
  useSettings,
} from '../../src/lib/settings';
import { useColors } from '../../src/lib/theme';

function ConnectionSettings() {
  const settings = useSettings();
  const queryClient = useQueryClient();
  const connection = useConnection();
  const [address, setAddress] = useState(settings.baseUrl);
  const [token, setToken] = useState(settings.token ?? '');
  const [message, setMessage] = useState('');

  const save = async () => {
    const baseUrl = normalizeBaseUrl(address);
    if (!baseUrl) {
      setMessage('Enter only the address, such as http://192.168.1.20:4000.');
      return;
    }
    setAddress(baseUrl);
    setMessage('');
    returnTracker.clear();
    const isStored = await saveConnection({ baseUrl, token: token.trim() || null });
    if (!isStored) {
      setMessage(
        "This device can't store settings securely, so they are kept only until you close the app.",
      );
    }
    // What is loaded may come from another API, so all of it goes.
    await queryClient.resetQueries();
  };

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Txt size="title" bold accessibilityRole="header">
          Connection
        </Txt>
        {connection.data && !connection.isError && (
          <Badge
            label={connection.data.adapterMode === 'live' ? 'Live mode' : 'Mock mode'}
            tone={connection.data.adapterMode === 'live' ? 'accent' : 'muted'}
          />
        )}
      </Row>
      <Txt
        tone={connection.isError ? 'danger' : connection.data ? 'accent' : 'muted'}
        accessibilityLiveRegion="polite"
      >
        {connection.isFetching
          ? 'Checking…'
          : connection.isError
            ? connection.error.message
            : 'Connected'}
      </Txt>
      <Txt bold>API address</Txt>
      <Field
        label="API address"
        placeholder={DEFAULT_BASE_URL}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        value={address}
        onChangeText={setAddress}
      />
      {needsLogin() ? (
        <Txt size="small" tone="muted">
          Requests to this address carry your session, so only enter one that you trust. Over http,
          others on the same network could read it.
        </Txt>
      ) : (
        <>
          <Txt bold>Mobile API token (optional)</Txt>
          <Field
            label="Mobile API token"
            placeholder="MOBILE_API_TOKEN of the API"
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            secureTextEntry
            value={token}
            onChangeText={setToken}
          />
          <Txt size="small" tone="muted">
            A phone needs the token, and so does the Android emulator unless the API makes an
            exception for it. It is kept in this device's secure storage. Over http, others on the
            same network could read it, so only use networks you trust.
          </Txt>
        </>
      )}
      {message !== '' && <Txt tone="danger">{message}</Txt>}
      <Row>
        <Button label="Save and connect" variant="primary" onPress={() => void save()} />
        <Button
          label="Check again"
          disabled={connection.isFetching}
          onPress={() => void connection.refetch()}
        />
      </Row>
    </Card>
  );
}

const countOf = (count: number, noun: string): string =>
  `${count} new ${noun}${count === 1 ? '' : 's'}`;

function describeSync(report: SyncReport): string {
  if (report.newPosts + report.newComments > 0) {
    return `${countOf(report.newPosts, 'post')}, ${countOf(report.newComments, 'comment')}.`;
  }
  return report.accounts.every((account) => account.status === 'ok')
    ? 'Everything is up to date.'
    : 'Nothing new was loaded.';
}

function SyncSettings() {
  const accounts = useAccounts();
  const usage = useUsage().data;
  const sync = useSync();
  const nameOf = (id: string) => {
    const account = accounts.data?.find((other: AccountOverview) => other.id === id);
    return account && `@${account.handle} on ${PLATFORM_LABELS[account.platform]}`;
  };
  const problems = (sync.data?.accounts ?? []).filter((result) => result.message !== null);
  const watchlistNotice = usage ? describeWatchlistLimit(usage) : null;
  const expired = (accounts.data ?? []).filter((account) => account.status !== 'active');
  return (
    <Card>
      <Txt size="title" bold accessibilityRole="header">
        Sync
      </Txt>
      <Txt tone="muted">
        Reads new posts and comments from your accounts. In live mode, X charges for what it reads.
      </Txt>
      {usage?.x.accounts.map(({ connectedAccountId: id }) => (
        <Txt key={id} size="small" tone="muted">
          {[nameOf(id), describeSpending(usage, id)].filter(Boolean).join(': ')}
        </Txt>
      ))}
      {watchlistNotice && <Txt tone="danger">{watchlistNotice}</Txt>}
      {sync.data && <Txt accessibilityLiveRegion="polite">{describeSync(sync.data)}</Txt>}
      {(sync.isError || problems.length > 0) && (
        <Notice>
          {sync.isError && <Txt tone="danger">Couldn't sync. {sync.error.message}</Txt>}
          {problems.map((result) => (
            <Txt key={result.connectedAccountId}>
              {[nameOf(result.connectedAccountId), result.message].filter(Boolean).join(': ')}
            </Txt>
          ))}
        </Notice>
      )}
      {expired.map((account) => (
        <Txt key={account.id} tone="danger">
          {nameOf(account.id)} needs to be reconnected. Do that in the web app on your computer.
        </Txt>
      ))}
      <Row>
        <Button
          label={sync.isPending ? 'Syncing…' : 'Sync now'}
          variant="primary"
          disabled={sync.isPending}
          onPress={() => sync.mutate()}
        />
      </Row>
    </Card>
  );
}

function NotificationSettings() {
  const colors = useColors();
  const { notificationsEnabled } = useSettings();
  const [isRefused, setIsRefused] = useState(false);
  const change = async (isWanted: boolean) => {
    const isAllowed = !isWanted || (await requestNotificationPermission());
    setIsRefused(!isAllowed);
    await saveNotificationsEnabled(isWanted && isAllowed);
  };
  return (
    <Card>
      <View style={styles.between}>
        <Txt size="title" bold accessibilityRole="header">
          Notifications
        </Txt>
        <Switch
          accessibilityLabel="Notifications"
          value={notificationsEnabled}
          trackColor={{ true: colors.accent, false: colors.line }}
          onValueChange={(isWanted) => void change(isWanted)}
        />
      </View>
      <Txt tone="muted">
        For new comments, due follow-ups and new briefings, while the app is open.
      </Txt>
      {isRefused && (
        <Txt tone="danger">
          Notifications aren't allowed for this app. Allow them in the settings of your phone.
        </Txt>
      )}
    </Card>
  );
}

export default function SettingsScreen() {
  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Txt size="heading" bold accessibilityRole="header">
        Settings
      </Txt>
      <AccountSettings />
      <PlanSettings />
      <ConnectionSettings />
      <SyncSettings />
      <NotificationSettings />
      <McpConsentSettings />
    </ScrollView>
  );
}
