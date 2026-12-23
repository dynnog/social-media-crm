import { PIPELINE_STAGE_LABELS, stagesOf, type CrmContact } from '@social-crm/core';
import { useUpdateContact } from '../../lib/queries';

/** Moves a contact to another stage of its track as soon as one is chosen. */
export function StageSelect({
  contact,
  autoFocus = false,
  onMoved,
}: {
  contact: CrmContact;
  autoFocus?: boolean;
  onMoved?: () => void;
}) {
  const update = useUpdateContact(contact.id, onMoved);
  if (!contact.pipelineTrack || !contact.pipelineStage) return null;
  const stages = stagesOf(contact.pipelineTrack);
  const chosen = update.isPending ? update.variables.pipelineStage : null;
  return (
    <>
      <label className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="shrink-0">Move stage</span>
        <select
          autoFocus={autoFocus}
          aria-label={`Move stage: ${contact.displayName}`}
          value={chosen ?? contact.pipelineStage}
          onChange={(event) => {
            const pipelineStage = stages.find((stage) => stage === event.target.value);
            if (pipelineStage) update.mutate({ pipelineStage });
          }}
          className="min-h-9 min-w-32 flex-1 rounded-lg border border-line bg-canvas px-2 text-base text-ink sm:text-sm"
        >
          {stages.map((stage) => (
            <option key={stage} value={stage}>
              {PIPELINE_STAGE_LABELS[stage]}
            </option>
          ))}
        </select>
      </label>
      {update.isError && (
        <p role="alert" className="mt-1 text-sm text-danger">
          Couldn't move them. {update.error.message}
        </p>
      )}
    </>
  );
}
