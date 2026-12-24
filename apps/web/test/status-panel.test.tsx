import type { Capabilities } from '@social-crm/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { FeedScreen } from '../src/components/feed-screen';
import { apiError, installFakeApi, makeAccount, makePost, makeReport, makeUsage } from './fake-api';

const instagram = makeAccount('instagram', 'insta', {
  lastSync: { at: '2026-01-15T12:00:00.000Z', status: 'ok' },
});
const expiredX = makeAccount('x', 'xmain', { status: 'expired' });
const accounts = [instagram, expiredX];
const live: Capabilities = {
  adapterMode: 'live',
  aiProvider: 'mock',
  aiConfigured: false,
  briefingScheduleEnabled: false,
  oauthEnabled: { meta: true, threads: false, x: true },
};

function renderScreen() {
  render(
    <Providers>
      <FeedScreen />
    </Providers>,
  );
  return userEvent.setup();
}

afterEach(() => window.history.replaceState(null, '', '/'));

describe('mode and accounts', () => {
  it('shows mock mode without any way to connect', async () => {
    installFakeApi({ accounts: [instagram], posts: [] });
    renderScreen();
    expect(await screen.findByText('Mock mode')).toBeInTheDocument();
    expect(await screen.findByText(/Nothing you send is published/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^Connect/ })).not.toBeInTheDocument();
  });

  it('shows live mode with a link for each configured login', async () => {
    installFakeApi({ accounts: [instagram], posts: [], capabilities: live });
    renderScreen();
    expect(await screen.findByText('Live mode')).toBeInTheDocument();
    expect(await screen.findByRole('link', { name: /^Connect Meta/ })).toHaveAttribute(
      'href',
      'http://localhost:4000/api/oauth/meta/start',
    );
    expect(screen.getByRole('link', { name: 'Connect X' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Connect Threads' })).not.toBeInTheDocument();
  });

  it('lists accounts with their status and prompts to reconnect expired ones', async () => {
    installFakeApi({ accounts, posts: [], capabilities: live });
    renderScreen();
    const list = within(await screen.findByRole('list', { name: 'Connected accounts' }));
    const [first, second] = list.getAllByRole('listitem');
    expect(first).toHaveTextContent(/@insta on Instagram.*Synced, Jan 15/);
    expect(second).toHaveTextContent(/@xmain on X.*Needs reconnecting/);
    expect(screen.getByText(/needs to be reconnected before/)).toHaveTextContent('@xmain on X');
    expect(await screen.findByRole('link', { name: 'Reconnect' })).toHaveAttribute(
      'href',
      'http://localhost:4000/api/oauth/x/start',
    );
  });

  it('shows what X has cost this month, for each X account', async () => {
    const x = makeAccount('x', 'paid');
    const usage = makeUsage();
    usage.x.accounts = [{ connectedAccountId: x.id, spentCents: 205, followingImported: false }];
    installFakeApi({ accounts: [instagram, x], posts: [], usage });
    renderScreen();
    expect(await screen.findByText('$2.05 of $5.00 spent this month')).toBeInTheDocument();
    const list = within(screen.getByRole('list', { name: 'Connected accounts' }));
    const [first, second] = list.getAllByRole('listitem');
    expect(first).not.toHaveTextContent('$');
    expect(second).toHaveTextContent('$2.05');
  });

  it('prompts to reconnect when a reply finds the account expired', async () => {
    const shown = [makeAccount('x', 'later')];
    const post = makePost(shown[0] ?? expiredX, 'p1', 'owned');
    const api = installFakeApi({ accounts: shown, posts: [post], capabilities: live });
    const user = renderScreen();
    await user.click(await screen.findByRole('button', { name: /^Open comments/ }));
    api.intercept(/replies/, () => {
      shown[0] = { ...makeAccount('x', 'later'), status: 'expired' };
      return apiError(409, 'AUTH_EXPIRED', 'The X account needs to be reconnected.');
    });
    await user.type(screen.getByLabelText(/^Replying as/), 'Hi');
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText(/needs to be reconnected before/)).toBeInTheDocument();
  });

  it('explains an empty feed instead of blaming filters', async () => {
    installFakeApi({ accounts: [], posts: [], capabilities: live });
    renderScreen();
    expect(await screen.findByText('No posts yet')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument();
  });

  it.each([
    ['connected', 'Account connected. Sync to load its posts.'],
    ['declined', /access was declined/],
  ])('reports a login that was %s, once', async (outcome, message) => {
    window.history.replaceState(null, '', `/?login=${outcome}`);
    installFakeApi({ accounts, posts: [] });
    renderScreen();
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });
});

describe('Sync now', () => {
  it('syncs, reports what is new and refreshes the feed and accounts', async () => {
    const posts = [makePost(instagram, 'old', 'owned')];
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await screen.findByText('Body of old');
    api.intercept(/sync/, () => {
      posts.unshift(makePost(instagram, 'fresh', 'owned'));
      return Response.json(
        makeReport([{ connectedAccountId: instagram.id, newPosts: 1, newComments: 2 }]),
      );
    });
    const before = api.to(/accounts/).length;
    await user.click(screen.getByRole('button', { name: 'Sync now' }));

    expect(await screen.findByText('1 new post, 2 new comments.')).toBeInTheDocument();
    expect(await screen.findByText('Body of fresh')).toBeInTheDocument();
    expect(api.to(/sync/)).toHaveLength(1);
    expect(api.to(/sync/)[0]?.method).toBe('POST');
    await waitFor(() => expect(api.to(/accounts/).length).toBeGreaterThan(before));
  });

  it('says when there is nothing new, and cannot be started twice', async () => {
    const api = installFakeApi({ accounts: [instagram], posts: [] });
    const user = renderScreen();
    let finish: (response: Response) => void = () => {};
    api.intercept(/sync/, () => new Promise<Response>((resolve) => (finish = resolve)));
    await user.click(await screen.findByRole('button', { name: 'Sync now' }));
    expect(screen.getByRole('button', { name: 'Syncing…' })).toBeDisabled();
    finish(Response.json(makeReport([{}])));
    expect(await screen.findByText('Everything is up to date.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sync now' })).toBeEnabled();
  });

  it('names the accounts that had problems', async () => {
    const api = installFakeApi({ accounts, posts: [] });
    const user = renderScreen();
    await screen.findByRole('list', { name: 'Connected accounts' });
    api.intercept(/sync/, () =>
      Response.json(
        makeReport([
          { connectedAccountId: instagram.id },
          {
            connectedAccountId: expiredX.id,
            status: 'budget_limited',
            message: 'The read limit you set for X was reached.',
          },
        ]),
      ),
    );
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '@xmain on X: The read limit you set for X was reached.',
    );
    expect(screen.getByText('Nothing new was loaded.')).toBeInTheDocument();
  });

  it('shows why a sync failed and allows another try', async () => {
    const api = installFakeApi({ accounts, posts: [] });
    const user = renderScreen();
    await screen.findByText('Mock mode');
    const restore = api.intercept(/sync/, () => apiError(409, 'CONFLICT', 'A sync is already running'));
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("Couldn't sync. A sync is already running");
    restore();
    await user.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
