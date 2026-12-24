import { PIPELINE_STAGE_LABELS, stagesOf, type CrmContact } from '@social-crm/core/client';
import { useUpdateContact } from '../lib/queries';
import { Row, Select, Txt } from './ui';

/** Moves a contact to another stage of their track as soon as one is chosen. */
export function MoveStage({ contact }: { contact: CrmContact }) {
  const update = useUpdateContact(contact.id);
  if (!contact.pipelineTrack || !contact.pipelineStage) return null;
  const chosen = update.isPending ? update.variables.pipelineStage : null;
  return (
    <>
      <Row>
        <Txt size="small" tone="muted">
          Move stage
        </Txt>
        <Select
          label={`Move stage: ${contact.displayName}`}
          value={chosen ?? contact.pipelineStage}
          options={stagesOf(contact.pipelineTrack).map((value) => ({
            value,
            label: PIPELINE_STAGE_LABELS[value],
          }))}
          disabled={update.isPending}
          onChange={(pipelineStage) => update.mutate({ pipelineStage })}
        />
      </Row>
      {update.isError && <Txt tone="danger">Couldn't move them. {update.error.message}</Txt>}
    </>
  );
}
