import { MCP_META_DISCLOSURE } from '@social-crm/core';
import { formatDate } from '../../lib/labels';
import { useMcpConsent, useSetMcpConsent } from '../../lib/queries';
import { Button, ErrorState, Skeleton } from '../ui';

/** Always shows what the user agrees to, also once they have. */
export function McpConsentPanel() {
  const consent = useMcpConsent();
  const change = useSetMcpConsent();
  if (consent.isError && !consent.data) {
    return (
      <ErrorState
        title="Couldn't load what you share with AI agents"
        error={consent.error}
        onRetry={() => void consent.refetch()}
      />
    );
  }
  if (!consent.data) return <Skeleton label="Loading what you share" rows={1} rowClass="h-32" />;
  const { isGranted, grantedAt, version, currentVersion } = consent.data;
  return (
    <section aria-labelledby="consent-title" className="rounded-xl border border-line bg-surface p-4">
      <h2 id="consent-title" className="font-bold">
        {MCP_META_DISCLOSURE.title}
      </h2>
      <p className="mt-1 text-sm">{MCP_META_DISCLOSURE.summary}</p>
      <ul className="mt-2 list-disc space-y-1 pl-4 text-sm text-muted">
        {MCP_META_DISCLOSURE.details.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {isGranted ? (
          <Button disabled={change.isPending} onClick={() => change.mutate(null)}>
            Stop sharing
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={change.isPending}
            onClick={() => change.mutate(currentVersion)}
          >
            I agree, share it with my agents
          </Button>
        )}
        <span role="status" className="text-sm font-semibold">
          {isGranted && grantedAt
            ? `Shared since ${formatDate(grantedAt)}`
            : version
              ? 'Not shared. This text has changed since you agreed to it.'
              : 'Not shared'}
        </span>
      </div>
      {change.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't change it. {change.error.message}
        </p>
      )}
    </section>
  );
}
