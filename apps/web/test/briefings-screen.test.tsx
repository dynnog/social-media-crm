import type { AiBriefing } from '@social-crm/core';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { BriefingsScreen } from '../src/components/briefings/briefings-screen';
import {
  apiError,
  installFakeApi,
  makeAccount,
  makeBriefing,
  makeContact,
  makePost,
  makeUsage,
} from './fake-api';

const instagram = makeAccount('instagram', 'insta.main');
const accounts = [instagram];
const ownPost = makePost(instagram, 'ig_owned', 'owned');
const posts = [ownPost, makePost(instagram, 'ig_mention', 'mention')];
const maya = makeContact('Maya Okafor', { pipelineTrack: 'brand', pipelineStage: 'pitched' });
const summaryOf = ({ id, displayName, tags, pipelineTrack, pipelineStage }: typeof maya) => ({
  id,
  displayName,
  tags,
  pipelineTrack,
  pipelineStage,
});

const empty = makeBriefing('empty').context;
const latest: AiBriefing = makeBriefing('latest', {
  summary: 'Two comments and one follow-up are waiting.',
  provider: 'anthropic',
  kind: 'scheduled_morning',
  createdAt: '2026-01-15T08:00:00.000Z',
});
latest.context = {
  ...empty,
  accountCount: 1,
  lastSyncedAt: '2026-01-15T07:00:00.000Z',
  unanswered: {
    commentCount: 2,
    postCount: 1,
    comments: [
      {
        ref: 'comment-1',
        postId: ownPost.id,
        platform: 'instagram',
        postExcerpt: 'Body',
        excerpt: 'What are your rates? <b>Reply</b>',
        authorHandle: 'maya.makes',
        authorDisplayName: 'Maya',
        contact: summaryOf(maya),
        publishedAt: '2026-01-15T06:00:00.000Z',
      },
    ],
  },
  followUps: {
    dueCount: 1,
    due: [
      {
        ref: 'contact-1',
        contact: summaryOf(maya),
        nextFollowUpAt: '2026-01-14T09:00:00.000Z',
        nextFollowUpNote: 'Send the rates',
      },
    ],
  },
  pipeline: [{ track: 'brand', stage: 'pitched', count: 3 }],
  performance: [
    {
      ref: 'instagram',
      platform: 'instagram',
      recent: { posts: 2, average: 420.5 },
      baseline: { posts: 4, average: 300 },
      changePercent: 40,
      topPost: {
        postId: ownPost.id,
        excerpt: 'Behind the scenes',
        engagement: 900,
        views: 12_000,
        publishedAt: '2026-01-10T06:00:00.000Z',
        externalUrl: 'https://example.com/top',
      },
    },
  ],
};
latest.content = {
  ...latest.content,
  priorityActions: [{ ref: 'comment-1', title: 'Answer Maya', detail: 'They ask about rates.' }],
  relationshipNudges: [{ ref: 'contact-1', title: 'Follow up with Maya', detail: 'It is due.' }],
  performanceHighlights: [{ ref: 'instagram', title: 'Up', detail: 'Reels carry the growth.' }],
};
const older = makeBriefing('older', { createdAt: '2026-01-14T08:00:00.000Z' });

function renderScreen(postId: string | null = null) {
  render(
    <Providers>
      <BriefingsScreen postId={postId} />
    </Providers>,
  );
  return userEvent.setup();
}
const briefing = async () => within(await screen.findByRole('article', { name: 'Briefing' }));

describe('briefing', () => {
  it('shows every section with links to act on it', async () => {
    installFakeApi({ accounts, posts, briefings: [latest, older] });
    renderScreen();
    const view = await briefing();
    expect(view.getByText('Two comments and one follow-up are waiting.')).toBeInTheDocument();
    expect(view.getByText('Anthropic')).toBeInTheDocument();
    expect(view.getByText('Morning briefing')).toBeInTheDocument();

    const actions = within(view.getByRole('region', { name: 'Priority actions' }));
    expect(actions.getByText('Unanswered comments: 2, on 1 post.')).toBeInTheDocument();
    expect(actions.getByRole('link', { name: 'Open Needs reply' })).toHaveAttribute(
      'href',
      '/?needsReply=true',
    );
    expect(actions.getByText('Answer Maya')).toBeInTheDocument();
    // Text by strangers is shown as text.
    expect(actions.getByText('What are your rates? <b>Reply</b>')).toBeInTheDocument();

    const people = within(view.getByRole('region', { name: 'Follow-ups and pipeline' }));
    expect(people.getByRole('link', { name: 'Open Maya Okafor' })).toHaveAttribute(
      'href',
      `/contacts?contact=${maya.id}`,
    );
    expect(people.getByText(/Brand Deal: Pitched/)).toHaveTextContent('Brand Deal: Pitched 3');

    const performance = within(view.getByRole('region', { name: 'Performance' }));
    expect(performance.getByText('+40%')).toBeInTheDocument();
    expect(performance.getByText('Reels carry the growth.')).toBeInTheDocument();
    expect(performance.getByRole('link', { name: 'Behind the scenes' })).toHaveAttribute(
      'href',
      'https://example.com/top',
    );
  });

  it('says so when there is nothing to report', async () => {
    installFakeApi({ accounts, posts, briefings: [older] });
    renderScreen();
    const view = await briefing();
    expect(view.getByText('Mock AI')).toBeInTheDocument();
    expect(view.getByText('No comments were waiting for a reply.')).toBeInTheDocument();
    expect(view.getByText('Nobody needed a nudge.')).toBeInTheDocument();
    expect(view.queryByRole('link', { name: 'Open Needs reply' })).not.toBeInTheDocument();
  });

  it('switches between briefings in the history', async () => {
    installFakeApi({ accounts, posts, briefings: [latest, older] });
    const user = renderScreen();
    await briefing();
    const history = within(screen.getByRole('region', { name: 'History' }));
    const [first, second] = history.getAllByRole('button');
    expect(first).toHaveAttribute('aria-pressed', 'true');
    await user.click(second as HTMLElement);
    expect((await briefing()).getByText('Summary of older')).toBeInTheDocument();
    expect(second).toHaveAttribute('aria-pressed', 'true');
    await user.click(first as HTMLElement);
    expect((await briefing()).getByText(/^Two comments/)).toBeInTheDocument();
  });

  it('generates a new one and shows it, also while an old one is open', async () => {
    const api = installFakeApi({ accounts, posts, briefings: [latest, older] });
    const user = renderScreen();
    await briefing();
    const history = within(screen.getByRole('region', { name: 'History' }));
    await user.click(history.getAllByRole('button')[1] as HTMLElement);
    await user.click(screen.getByRole('button', { name: 'Generate new briefing' }));
    await waitFor(async () =>
      expect((await briefing()).getByText('Summary of generated 2')).toBeInTheDocument(),
    );
    await waitFor(() => expect(history.getAllByRole('button')).toHaveLength(3));
    expect(api.to(/generate$/)).toHaveLength(1);
  });

  it('explains a failure, keeps the last briefing and can try again', async () => {
    const api = installFakeApi({ accounts, posts, briefings: [older] });
    const restore = api.intercept(/generate$/, () =>
      apiError(429, 'AI_RATE_LIMITED', 'Anthropic is limiting requests.'),
    );
    const user = renderScreen();
    await briefing();
    await user.click(screen.getByRole('button', { name: 'Generate new briefing' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Anthropic is limiting requests.');
    expect((await briefing()).getByText('Summary of older')).toBeInTheDocument();
    restore();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await screen.findAllByText('Summary of generated 1')).not.toHaveLength(0);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when today is used up, and does not offer to try again', async () => {
    const usage = makeUsage();
    const api = installFakeApi({ accounts, posts, briefings: [older], usage });
    const user = renderScreen();
    await briefing();
    const button = screen.getByRole('button', { name: 'Generate new briefing' });
    expect(button).toBeEnabled();
    // It was used up on another device in the meantime.
    api.intercept(/generate$/, () => {
      usage.manualBriefings.left = 0;
      return apiError(429, 'QUOTA_EXCEEDED', 'You can write one new briefing a day.');
    });
    await user.click(button);
    expect(await screen.findByText(/You can write another one tomorrow/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('You can write one new briefing a day.');
    expect(button).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect((await briefing()).getByText('Summary of older')).toBeInTheDocument();
  });

  it('invites to generate the first one', async () => {
    installFakeApi({ accounts, posts });
    renderScreen();
    expect(await screen.findByText('No briefings yet')).toBeInTheDocument();
  });
});

describe('repurposing', () => {
  const generate = () => screen.getByRole('button', { name: 'Generate drafts' });
  const draftOf = (platform: string) => screen.findByLabelText(`${platform} draft`);

  it('shows how many drafts are left, and does not ask for more', async () => {
    const usage = makeUsage({ aiDrafts: { limit: 100, left: 1 } });
    installFakeApi({ accounts, posts, usage });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Repurpose' }));
    expect(await screen.findByText('1 of 100 AI drafts left this month.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Title'), 'A');
    await user.type(screen.getByLabelText('Transcript, summary or text'), 'B');
    await user.click(screen.getByRole('button', { name: 'X' }));
    expect(generate()).toBeEnabled();
    await user.click(screen.getByRole('button', { name: 'Threads' }));
    expect(generate()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Threads' }));
    usage.aiDrafts.left = 0;
    await user.click(generate());
    expect(await screen.findByText('0 of 100 AI drafts left this month.')).toBeInTheDocument();
    expect(generate()).toBeDisabled();
  });

  it('turns a pasted video transcript into drafts to edit and copy', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Repurpose' }));
    expect(generate()).toBeDisabled();
    // Letter by letter, this took so long that it failed on a busy computer.
    const paste = async (field: HTMLElement, text: string) => {
      await user.click(field);
      await user.paste(text);
    };
    await paste(screen.getByLabelText('Title'), 'Editing in half the time');
    await paste(screen.getByLabelText('Transcript, summary or text'), 'Three shortcuts. They help.');
    await paste(screen.getByLabelText('Link (optional)'), 'https://youtu.be/abc');
    expect(screen.getByLabelText('From')).toHaveDisplayValue('YouTube');
    expect(generate()).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'X' }));
    await user.click(screen.getByRole('button', { name: 'Instagram' }));
    await user.click(generate());

    const x = await draftOf('X');
    expect(await draftOf('Instagram')).toHaveValue(
      (screen.getByLabelText('Instagram draft') as HTMLTextAreaElement).value,
    );
    expect(screen.queryByLabelText('Threads draft')).not.toBeInTheDocument();
    expect((x as HTMLTextAreaElement).value).toContain('https://youtu.be/abc');
    expect(api.to(/repurpose$/)[0]?.body).toEqual({
      title: 'Editing in half the time',
      contentOrTranscript: 'Three shortcuts. They help.',
      sourcePlatform: 'youtube',
      sourceUrl: 'https://youtu.be/abc',
      targetPlatforms: ['x', 'instagram'],
    });

    await user.clear(x);
    await paste(x, 'Short and mine');
    expect(x).toHaveAccessibleDescription('14 / 280');
    await user.click(screen.getByRole('button', { name: 'Copy X draft' }));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('Short and mine');
    fireEvent.change(x, { target: { value: 'a'.repeat(281) } });
    expect(x).toBeInvalid();
    expect(x).toHaveAccessibleDescription('281 / 280, too long to post');
    // Nothing but the drafts was requested.
    expect(api.requests.filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('starts from the post it was opened with, or another own post', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen(ownPost.id);
    const select = screen.getByLabelText('Post');
    await waitFor(() => expect(select).toHaveDisplayValue('Instagram: Body of ig_owned'));
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Threads' }));
    await user.click(generate());
    expect(await draftOf('Threads')).toBeInTheDocument();
    expect(api.to(/repurpose$/)[0]?.body).toEqual({
      sourcePostId: ownPost.id,
      targetPlatforms: ['threads'],
    });
  });

  it('refuses a paste that is too long before sending it', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Repurpose' }));
    await user.type(screen.getByLabelText('Title'), 'Long');
    await user.click(screen.getByRole('button', { name: 'X' }));
    const box = screen.getByLabelText('Transcript, summary or text');
    fireEvent.change(box, { target: { value: 'a'.repeat(40_001) } });
    expect(box).toHaveAccessibleDescription(/^40,001 of 40,000 characters\. Shorten it/);
    expect(generate()).toBeDisabled();
    fireEvent.change(box, { target: { value: 'a'.repeat(40_000) } });
    expect(generate()).toBeEnabled();
    expect(api.to(/repurpose$/)).toHaveLength(0);
  });

  it('shows a failure and keeps what was typed, also when looking at the briefing', async () => {
    const api = installFakeApi({ accounts, posts, briefings: [older] });
    api.intercept(/repurpose$/, () => apiError(502, 'AI_BAD_RESPONSE', 'The answer was cut off.'));
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Repurpose' }));
    await user.type(screen.getByLabelText('Title'), 'Kept');
    await user.type(screen.getByLabelText('Transcript, summary or text'), 'Text');
    await user.click(screen.getByRole('button', { name: 'Facebook' }));
    await user.click(generate());
    expect(await screen.findByRole('alert')).toHaveTextContent('The answer was cut off.');
    await user.click(screen.getByRole('button', { name: 'Briefing' }));
    await briefing();
    await user.click(screen.getByRole('button', { name: 'Repurpose' }));
    expect(screen.getByLabelText('Title')).toHaveValue('Kept');
  });
});
