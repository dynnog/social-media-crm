import { ValidationError } from './errors.js';

/**
 * The single source of truth for pipelines. A contact is in at most one track, and
 * always at one of that track's stages. Most contacts are in none.
 */
export const PIPELINE_TRACKS = ['lead', 'brand', 'collab', 'community'] as const;
export type PipelineTrack = (typeof PIPELINE_TRACKS)[number];

/** In order. A contact added to a track starts at its first stage. */
export const PIPELINE_STAGES_BY_TRACK = {
  lead: ['asked', 'info_sent', 'warm_lead', 'customer', 'advocate'],
  brand: ['target', 'warming_up', 'pitched', 'negotiating', 'active_campaign', 'past_partner'],
  collab: ['peer', 'building_rapport', 'pitched', 'scheduled', 'collaborated'],
  community: ['active_member', 'superfan', 'ambassador'],
} as const satisfies Record<PipelineTrack, readonly [string, ...string[]]>;
export type PipelineStage = (typeof PIPELINE_STAGES_BY_TRACK)[PipelineTrack][number];

/** Without repeats: `pitched` is in two tracks. */
export const PIPELINE_STAGES: readonly PipelineStage[] = [
  ...new Set(PIPELINE_TRACKS.flatMap((track) => stagesOf(track))),
];

export const PIPELINE_TRACK_LABELS: Record<PipelineTrack, string> = {
  lead: 'Customer / Lead',
  brand: 'Brand Deal',
  collab: 'Collab / Peer',
  community: 'Community / VIP',
};

export const PIPELINE_STAGE_LABELS: Record<PipelineStage, string> = {
  asked: 'Asked',
  info_sent: 'Info sent',
  warm_lead: 'Warm lead',
  customer: 'Customer',
  advocate: 'Advocate',
  target: 'Target',
  warming_up: 'Warming up',
  pitched: 'Pitched',
  negotiating: 'Negotiating',
  active_campaign: 'Active campaign',
  past_partner: 'Past partner',
  peer: 'Peer',
  building_rapport: 'Building rapport',
  scheduled: 'Scheduled',
  collaborated: 'Collaborated',
  active_member: 'Active member',
  superfan: 'Superfan',
  ambassador: 'Ambassador',
};

export function stagesOf(track: PipelineTrack): readonly PipelineStage[] {
  return PIPELINE_STAGES_BY_TRACK[track];
}

export const firstStageOf = (track: PipelineTrack): PipelineStage =>
  PIPELINE_STAGES_BY_TRACK[track][0];

export function assertStageOfTrack(track: PipelineTrack, stage: PipelineStage): void {
  if (stagesOf(track).includes(stage)) return;
  throw new ValidationError(
    `"${stage}" is not a stage of the ${track} track. Use one of: ${stagesOf(track).join(', ')}`,
  );
}

/** Where a contact is. Both are `null`, or neither. */
export interface PipelinePosition {
  pipelineTrack: PipelineTrack | null;
  pipelineStage: PipelineStage | null;
}

export const NOT_IN_PIPELINE: PipelinePosition = { pipelineTrack: null, pipelineStage: null };

/**
 * Applies a change, in which a field left out stays as it is:
 * - Clearing the track clears the stage.
 * - A new track without a stage starts at its first stage. The same track keeps its stage.
 * - Anything that would leave a stage without its track, or a track without a stage, is
 *   rejected with `ValidationError`.
 */
export function movePipeline(
  current: PipelinePosition,
  change: { [Field in keyof PipelinePosition]?: PipelinePosition[Field] | undefined },
): PipelinePosition {
  const { pipelineTrack: track = current.pipelineTrack, pipelineStage: stage } = change;
  if (track === null) {
    if (stage) throw new ValidationError('A pipelineStage needs a pipelineTrack');
    return NOT_IN_PIPELINE;
  }
  if (stage === null) {
    throw new ValidationError(
      'A contact in a pipeline needs a stage. Set pipelineTrack to null to take them out',
    );
  }
  if (stage) {
    assertStageOfTrack(track, stage);
    return { pipelineTrack: track, pipelineStage: stage };
  }
  const kept = track === current.pipelineTrack ? current.pipelineStage : null;
  return { pipelineTrack: track, pipelineStage: kept ?? firstStageOf(track) };
}
