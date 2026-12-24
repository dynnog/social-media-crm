import {
  describeEntitlements,
  describePlan,
  MCP_META_DISCLOSURE,
} from '@social-crm/core/client';
import { View } from 'react-native';
import { signOut, useSession } from '../lib/auth';
import { returnTracker } from '../lib/interaction-return';
import { formatDate } from '../lib/labels';
import { useBilling, useMcpConsent, useSetMcpConsent } from '../lib/queries';
import { Badge, Button, Card, Row, Txt } from './ui';

export function AccountSettings() {
  const session = useSession();
  if (session.status !== 'signedIn') return null;
  return (
    <Card>
      <Txt size="title" bold accessibilityRole="header">
        Ura account
      </Txt>
      <Txt>{session.email ? `Signed in as ${session.email}` : 'Signed in'}</Txt>
      <Row>
        <Button
          label="Sign out"
          onPress={() => {
            returnTracker.clear();
            void signOut();
          }}
        />
      </Row>
    </Card>
  );
}

/**
 * Only shows the plan. The stores do not allow another way to pay in an app, nor a link to one,
 * so nothing here leads there.
 */
export function PlanSettings() {
  const billing = useBilling();
  if (billing.isError && !billing.data) {
    return (
      <Card>
        <Txt tone="danger">Couldn't load your plan. {billing.error.message}</Txt>
      </Card>
    );
  }
  const { plan, trialEndsAt } = billing.data ?? {};
  if (!billing.data || !plan) return null;
  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <Txt size="title" bold accessibilityRole="header">
          Your plan
        </Txt>
        <Badge label={describePlan(billing.data)} tone="accent" />
      </Row>
      {plan.source === 'trial' && trialEndsAt && (
        <Txt tone="muted">
          Your trial ends on {formatDate(trialEndsAt)}. You then go on with Free, and everything you
          have stays.
        </Txt>
      )}
      {describeEntitlements(plan.entitlements).map((line) => (
        <Txt key={line}>• {line}</Txt>
      ))}
      <Txt size="small" tone="muted">
        Manage billing on the web.
      </Txt>
    </Card>
  );
}

/** Always shows what the user agrees to, also once they have. */
export function McpConsentSettings() {
  const consent = useMcpConsent();
  const change = useSetMcpConsent();
  return (
    <Card>
      <Txt size="title" bold accessibilityRole="header">
        {MCP_META_DISCLOSURE.title}
      </Txt>
      <Txt>{MCP_META_DISCLOSURE.summary}</Txt>
      {MCP_META_DISCLOSURE.details.map((line) => (
        <Txt key={line} tone="muted">
          • {line}
        </Txt>
      ))}
      {consent.data ? (
        <View style={{ gap: 8 }}>
          <Txt bold accessibilityLiveRegion="polite">
            {consent.data.isGranted && consent.data.grantedAt
              ? `Shared since ${formatDate(consent.data.grantedAt)}`
              : consent.data.version
                ? 'Not shared. This text has changed since you agreed to it.'
                : 'Not shared'}
          </Txt>
          <Row>
            {consent.data.isGranted ? (
              <Button
                label="Stop sharing"
                disabled={change.isPending}
                onPress={() => change.mutate(null)}
              />
            ) : (
              <Button
                label="I agree, share it with my agents"
                variant="primary"
                disabled={change.isPending}
                onPress={() => change.mutate(consent.data.currentVersion)}
              />
            )}
          </Row>
        </View>
      ) : (
        <Txt tone={consent.isError ? 'danger' : 'muted'}>
          {consent.isError ? `Couldn't load this. ${consent.error.message}` : 'Loading…'}
        </Txt>
      )}
      {change.isError && <Txt tone="danger">Couldn't change it. {change.error.message}</Txt>}
    </Card>
  );
}
