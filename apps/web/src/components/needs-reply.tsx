import { useTriage } from '../lib/queries';
import { TEXT_BUTTON } from './ui';

/** Says how many comments wait for an answer, and lets the user clear them without one. */
export function NeedsReply({ postId, count }: { postId: string; count: number }) {
  const triage = useTriage(postId);
  return (
    <div className="mt-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg bg-own px-3 py-1.5 text-sm">
      <p className="font-semibold">
        {count === 1 ? '1 comment needs a reply' : `${count} comments need a reply`}
      </p>
      <button
        type="button"
        disabled={triage.isPending}
        onClick={() => triage.mutate()}
        className={TEXT_BUTTON}
      >
        Mark handled
      </button>
      {triage.isError && (
        <p role="alert" className="w-full text-danger">
          Couldn't mark it as handled. {triage.error.message}
        </p>
      )}
    </div>
  );
}
