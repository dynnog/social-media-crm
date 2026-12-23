import { describe, expect, it } from 'vitest';
import {
  assertStageOfTrack,
  firstStageOf,
  movePipeline,
  NOT_IN_PIPELINE,
  PIPELINE_STAGE_LABELS,
  PIPELINE_STAGES,
  PIPELINE_TRACK_LABELS,
  PIPELINE_TRACKS,
  stagesOf,
  ValidationError,
  type PipelinePosition,
} from '../src/index.js';

const pitchedBrand: PipelinePosition = { pipelineTrack: 'brand', pipelineStage: 'pitched' };

it('has the four tracks with their stages in order', () => {
  expect(PIPELINE_TRACKS).toEqual(['lead', 'brand', 'collab', 'community']);
  expect(stagesOf('lead')).toEqual(['asked', 'info_sent', 'warm_lead', 'customer', 'advocate']);
  expect(stagesOf('brand')).toEqual([
    'target',
    'warming_up',
    'pitched',
    'negotiating',
    'active_campaign',
    'past_partner',
  ]);
  expect(stagesOf('collab')).toEqual([
    'peer',
    'building_rapport',
    'pitched',
    'scheduled',
    'collaborated',
  ]);
  expect(stagesOf('community')).toEqual(['active_member', 'superfan', 'ambassador']);
});

it('labels every track and stage, and lists each stage once', () => {
  expect(Object.keys(PIPELINE_TRACK_LABELS)).toEqual([...PIPELINE_TRACKS]);
  expect(Object.keys(PIPELINE_STAGE_LABELS).sort()).toEqual([...PIPELINE_STAGES].sort());
  expect(new Set(PIPELINE_STAGES).size).toBe(PIPELINE_STAGES.length);
});

describe.each(PIPELINE_TRACKS)('the %s track', (track) => {
  it.each(PIPELINE_STAGES)('accepts %s only if it is one of its stages', (stage) => {
    if (stagesOf(track).includes(stage)) {
      expect(() => assertStageOfTrack(track, stage)).not.toThrow();
    } else {
      expect(() => assertStageOfTrack(track, stage)).toThrow(ValidationError);
    }
  });

  it('starts at its first stage', () => {
    expect(movePipeline(NOT_IN_PIPELINE, { pipelineTrack: track })).toEqual({
      pipelineTrack: track,
      pipelineStage: firstStageOf(track),
    });
  });
});

describe('moving a contact', () => {
  it.each<[string, PipelinePosition, Partial<PipelinePosition>, PipelinePosition]>([
    ['changes nothing when nothing is given', pitchedBrand, {}, pitchedBrand],
    ['stays out of pipelines', NOT_IN_PIPELINE, {}, NOT_IN_PIPELINE],
    [
      'moves to another stage of the same track',
      pitchedBrand,
      { pipelineStage: 'negotiating' },
      { pipelineTrack: 'brand', pipelineStage: 'negotiating' },
    ],
    ['keeps the stage if the track stays the same', pitchedBrand, { pipelineTrack: 'brand' }, pitchedBrand],
    [
      // Even though the other track has a stage of that name.
      'starts over in another track',
      pitchedBrand,
      { pipelineTrack: 'collab' },
      { pipelineTrack: 'collab', pipelineStage: 'peer' },
    ],
    [
      'takes a track and stage together',
      pitchedBrand,
      { pipelineTrack: 'lead', pipelineStage: 'customer' },
      { pipelineTrack: 'lead', pipelineStage: 'customer' },
    ],
    ['clears the stage with the track', pitchedBrand, { pipelineTrack: null }, NOT_IN_PIPELINE],
    [
      'clears both together',
      pitchedBrand,
      { pipelineTrack: null, pipelineStage: null },
      NOT_IN_PIPELINE,
    ],
  ])('%s', (_name, current, change, expected) => {
    expect(movePipeline(current, change)).toEqual(expected);
  });

  it.each<[string, PipelinePosition, Partial<PipelinePosition>, RegExp]>([
    [
      'a stage of another track',
      NOT_IN_PIPELINE,
      { pipelineTrack: 'brand', pipelineStage: 'warm_lead' },
      /"warm_lead" is not a stage of the brand track\. Use one of: target, /,
    ],
    ['a stage outside the current track', pitchedBrand, { pipelineStage: 'asked' }, /not a stage of/],
    ['a stage without a track', NOT_IN_PIPELINE, { pipelineStage: 'asked' }, /needs a pipelineTrack/],
    [
      'a stage while clearing the track',
      pitchedBrand,
      { pipelineTrack: null, pipelineStage: 'pitched' },
      /needs a pipelineTrack/,
    ],
    ['a track without a stage', pitchedBrand, { pipelineStage: null }, /needs a stage/],
  ])('rejects %s', (_name, current, change, message) => {
    expect(() => movePipeline(current, change)).toThrow(ValidationError);
    expect(() => movePipeline(current, change)).toThrow(message);
  });
});
