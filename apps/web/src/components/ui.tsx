import Link from 'next/link';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { ApiError } from '../lib/api-client';

type ButtonProps = ComponentProps<'button'> & { variant?: keyof typeof VARIANTS };

const BUTTON =
  'inline-flex min-h-10 items-center justify-center rounded-lg px-4 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50';

export const PRIMARY_BUTTON = `${BUTTON} bg-accent text-on-accent`;
const VARIANTS = {
  primary: PRIMARY_BUTTON,
  secondary: `${BUTTON} border border-line bg-surface text-ink`,
  danger: `${BUTTON} border border-danger bg-surface text-danger`,
};

export function Button({ variant = 'secondary', className = '', ...props }: ButtonProps) {
  return <button type="button" className={`${VARIANTS[variant]} ${className}`} {...props} />;
}

/** What went wrong, and where to get a larger plan if that is the reason. */
export function ErrorText({ error }: { error: Error }) {
  return (
    <>
      {error.message}
      {error instanceof ApiError && error.code === 'PLAN_LIMIT_REACHED' && (
        <>
          {' '}
          <Link href="/settings" className="font-semibold underline underline-offset-4">
            See plans
          </Link>
        </>
      )}
    </>
  );
}

export function ErrorState({
  title,
  error,
  onRetry,
}: {
  title: string;
  error: Error | null;
  /** Left out if trying again cannot help. */
  onRetry?: (() => void) | undefined;
}) {
  return (
    <div role="alert" className="rounded-xl border border-line bg-surface p-6 text-center">
      <p className="font-semibold">{title}</p>
      {error && <p className="mt-1 text-sm text-muted"><ErrorText error={error} /></p>}
      {onRetry && (
        <Button className="mt-4" onClick={onRetry}>
          Try again
        </Button>
      )}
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

export const TEXT_BUTTON =
  'min-h-6 text-sm font-semibold text-accent underline-offset-4 hover:underline disabled:opacity-50';

export const FIELD =
  'block w-full rounded-lg border border-line bg-canvas p-3 text-base sm:text-sm aria-invalid:border-danger';

/** One choice in a row of filters or tags. */
export function Pill(props: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`inline-flex min-h-9 max-w-full shrink-0 items-center gap-1.5 rounded-full border px-3 text-sm font-medium ${
        props.active ? 'border-ink bg-surface text-ink' : 'border-line text-muted hover:text-ink'
      }`}
    >
      {props.children}
    </button>
  );
}

/**
 * A panel that slides in from the side. `children` gets a function that closes it, and
 * fills a column in which one part should scroll.
 */
export function Drawer({
  title,
  icon,
  subtitle,
  closeOnBackdrop = true,
  onClose,
  children,
}: {
  title: string;
  icon?: ReactNode;
  subtitle?: ReactNode;
  /** Turn off where a stray click would lose what the user typed. */
  closeOnBackdrop?: boolean;
  onClose: () => void;
  children: (close: () => void) => ReactNode;
}) {
  // A modal <dialog> provides the focus trap, Escape to close and focus return.
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  const close = () => dialog.current?.close();

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // The content fills the dialog, so a click on the element itself is on the backdrop.
        if (closeOnBackdrop && event.target === event.currentTarget) close();
      }}
      className="drawer m-0 ml-auto h-dvh max-h-none w-full max-w-md bg-surface text-ink"
    >
      <div className="flex h-full flex-col">
        <header className="border-b border-line p-4">
          <div className="flex items-center gap-2">
            {icon}
            <h2 id={titleId} className="min-w-0 font-bold break-words">
              {title}
            </h2>
            <Button className="ml-auto shrink-0" onClick={close}>
              Close
            </Button>
          </div>
          {subtitle}
        </header>
        {children(close)}
      </div>
    </dialog>
  );
}
