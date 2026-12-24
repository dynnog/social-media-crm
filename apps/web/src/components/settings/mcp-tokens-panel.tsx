import { useId, useState, type FormEvent } from 'react';
import { formatDate } from '../../lib/labels';
import { useCreateMcpToken, useMcpTokens, useRevokeMcpToken } from '../../lib/queries';
import { Button, ErrorText, FIELD } from '../ui';

/** Shown once: neither this page nor the API can tell it again. */
function NewToken({ token, onDone }: { token: string; onDone: () => void }) {
  const [isCopied, setIsCopied] = useState<boolean | null>(null);
  const copy = () =>
    navigator.clipboard.writeText(token).then(
      () => setIsCopied(true),
      () => setIsCopied(false),
    );
  return (
    <div className="mt-3 rounded-lg border border-accent p-3 text-sm">
      <p className="font-semibold">Copy this token now. You will not see it again.</p>
      <code className="mt-2 block rounded bg-canvas p-2 break-all">{token}</code>
      <p className="mt-2 text-muted">
        Give it to your agent as <code>Authorization: Bearer …</code>. Whoever has it can read what
        your agents can.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button variant="primary" onClick={() => void copy()}>
          Copy
        </Button>
        <Button onClick={onDone}>Done</Button>
        <span role="status">
          {isCopied === true && 'Copied'}
          {isCopied === false && "Couldn't copy it. Select the text instead."}
        </span>
      </div>
    </div>
  );
}

export function McpTokensPanel() {
  const tokens = useMcpTokens();
  const create = useCreateMcpToken();
  const revoke = useRevokeMcpToken();
  const [label, setLabel] = useState('');
  const [revoking, setRevoking] = useState<string | null>(null);
  const labelId = useId();
  const working = (tokens.data ?? []).filter(({ revokedAt }) => revokedAt === null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    create.mutate(label.trim(), { onSuccess: () => setLabel('') });
  };

  return (
    <section aria-labelledby="tokens-title" className="rounded-xl border border-line bg-surface p-4">
      <h2 id="tokens-title" className="font-bold">
        Access for AI agents
      </h2>
      <p className="mt-1 text-sm text-muted">
        With a token, an agent such as Claude or ChatGPT can read your CRM through MCP. It can never
        change anything or post. Make one for each agent, so that you can revoke them one by one.
      </p>

      {tokens.isError && (
        <p role="alert" className="mt-3 text-sm text-danger">
          Couldn't load your tokens. {tokens.error.message}
        </p>
      )}
      {working.length > 0 && (
        <ul aria-label="Tokens" className="mt-3 divide-y divide-line border-y border-line text-sm">
          {working.map((token) => (
            <li key={token.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2">
              <span className="min-w-0 font-medium break-words">{token.label}</span>
              <span className="text-muted">
                <code>{token.prefix}…</code>, made {formatDate(token.createdAt)}
              </span>
              <span className="ml-auto flex gap-2">
                {revoking === token.id ? (
                  <>
                    <Button
                      variant="danger"
                      disabled={revoke.isPending}
                      onClick={() => revoke.mutate(token.id, { onSuccess: () => setRevoking(null) })}
                    >
                      Revoke {token.label}
                    </Button>
                    <Button onClick={() => setRevoking(null)}>Keep it</Button>
                  </>
                ) : (
                  <Button aria-label={`Revoke ${token.label}`} onClick={() => setRevoking(token.id)}>
                    Revoke…
                  </Button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
      {revoke.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't revoke it, so it still works. {revoke.error.message}
        </p>
      )}

      {create.data ? (
        <NewToken token={create.data.token} onDone={create.reset} />
      ) : (
        <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
          <div className="min-w-48 flex-1">
            <label htmlFor={labelId} className="mb-1 block text-sm font-semibold">
              What is it for?
            </label>
            <input
              id={labelId}
              value={label}
              maxLength={60}
              placeholder="Claude on my laptop"
              onChange={(event) => setLabel(event.target.value)}
              className={FIELD}
            />
          </div>
          <Button type="submit" disabled={create.isPending || label.trim() === ''}>
            Create token
          </Button>
        </form>
      )}
      {create.isError && (
        <p role="alert" className="mt-2 text-sm text-danger">
          Couldn't create it. <ErrorText error={create.error} />
        </p>
      )}
    </section>
  );
}
