import type { ComponentProps } from 'react';

type ButtonProps = ComponentProps<'button'> & { variant?: 'primary' | 'secondary' };

const BUTTON =
  'inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50';

export const PRIMARY_BUTTON = `${BUTTON} bg-accent text-on-accent`;
const SECONDARY_BUTTON = `${BUTTON} border border-line bg-surface text-ink`;

export function Button({ variant = 'secondary', className = '', ...props }: ButtonProps) {
  const style = variant === 'primary' ? PRIMARY_BUTTON : SECONDARY_BUTTON;
  return <button type="button" className={`${style} ${className}`} {...props} />;
}

export function ErrorState({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: Error | null;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="rounded-xl border border-line bg-surface p-6 text-center">
      <p className="font-semibold">{title}</p>
      {error && <p className="mt-1 text-sm text-muted">{error.message}</p>}
      <Button className="mt-4" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

export function Skeleton({ label, rows, rowClass }: { label: string; rows: number; rowClass: string }) {
  return (
    <div role="status" aria-label={label} className="space-y-3">
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className={`rounded-xl border border-line bg-surface motion-safe:animate-pulse ${rowClass}`}
        />
      ))}
    </div>
  );
}
