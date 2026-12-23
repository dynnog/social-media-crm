import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { FeedScreen } from '../src/components/feed-screen';
import { apiError, installFakeApi, makeAccount, makeComment, makePost } from './fake-api';

const instagram = makeAccount('instagram', 'insta.main');
const studio = makeAccount('instagram', 'insta.studio');
const xAccount = makeAccount('x', 'xmain');
const accounts = [instagram, studio, xAccount];

const instagramOwned = makePost(instagram, 'ig_owned', 'owned');
const studioMention = makePost(studio, 'st_mention', 'mention');
const instagramWatch = makePost(instagram, 'ig_watch', 'watchlist');
const xWatch = makePost(xAccount, 'x_watch', 'watchlist');
const posts = [instagramOwned, studioMention, instagramWatch, xWatch];

/** Simulates the end of the list scrolling into view. */
let scrollToEnd: () => void;

beforeEach(() => {
  const active = new Set<() => void>();
  scrollToEnd = () => act(() => active.forEach((notify) => notify()));
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly #notify: () => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.#notify = () => callback([{ isIntersecting: true }]);
      }
      observe() {
        active.add(this.#notify);
      }
      disconnect() {
        active.delete(this.#notify);
      }
    },
  );
});

function renderScreen() {
  render(
    <Providers>
      <FeedScreen />
    </Providers>,
  );
  return userEvent.setup();
}

const bodies = () => screen.queryAllByText(/^Body of/).map((element) => element.textContent);
const waitForFeed = () => screen.findAllByRole('article');

async function openDrawer(user: ReturnType<typeof userEvent.setup>, body: string) {
  const card = (await waitForFeed()).find((article) => within(article).queryByText(body));
  if (!card) throw new Error(`No card with "${body}"`);
  await user.click(within(card).getByRole('button', { name: /^Open comments/ }));
  return { card, drawer: within(await screen.findByRole('dialog')) };
}

describe('feed', () => {
  it('shows each post with its account, source, type and counts', async () => {
    installFakeApi({ accounts, posts, comments: [makeComment(instagramOwned, 'c1')] });
    renderScreen();
    const [card] = await waitForFeed();
    if (!card) throw new Error('No card');
    for (const text of ['Instagram', '@insta.main', 'My post', 'The Author', 'Text', '1.2K likes']) {
      expect(within(card).getByText(text)).toBeInTheDocument();
    }
    expect(within(card).getByRole('button', { name: 'Open comments, 1' })).toBeInTheDocument();
    expect(within(card).queryByText(/views|shares/)).not.toBeInTheDocument();
  });

  it('sends every filter to the API and shows only what comes back', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await waitForFeed();

    await user.click(screen.getByRole('button', { name: 'Instagram' }));
    await waitFor(() => expect(bodies()).toHaveLength(3));
    await user.selectOptions(screen.getByLabelText('Connected account'), studio.id);
    await waitFor(() => expect(bodies()).toEqual(['Body of st_mention']));
    await user.click(screen.getByRole('button', { name: 'Mentions' }));

    await waitFor(() =>
      expect(Object.fromEntries(api.to(/feed/).at(-1)?.url.searchParams ?? [])).toEqual({
        platform: 'instagram',
        connectedAccountId: studio.id,
        feedSourceType: 'mention',
        limit: '10',
      }),
    );
    expect(screen.getByRole('button', { name: 'Mentions' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('drops the account filter when switching to a platform it is not on', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await waitForFeed();
    await user.selectOptions(screen.getByLabelText('Connected account'), studio.id);
    await user.click(screen.getByRole('button', { name: 'X' }));

    await waitFor(() => expect(bodies()).toEqual(['Body of x_watch']));
    expect(screen.getByLabelText('Connected account')).toHaveValue('');
    expect(api.to(/feed/).at(-1)?.url.searchParams.has('connectedAccountId')).toBe(false);
  });

  it('offers to reset filters when nothing matches', async () => {
    installFakeApi({ accounts, posts });
    const user = renderScreen();
    await waitForFeed();
    await user.click(screen.getByRole('button', { name: 'Threads' }));
    expect(await screen.findByText('No posts match these filters')).toBeInTheDocument();
    scrollToEnd();
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(bodies()).toHaveLength(posts.length));
  });
});

describe('endless scroll', () => {
  const many = Array.from({ length: 25 }, (_, index) => makePost(xAccount, `p${index}`, 'owned'));
  const expected = many.map((post) => post.body);

  it('appends pages from the button and from scrolling, without duplicates', async () => {
    const api = installFakeApi({ accounts, posts: many });
    const user = renderScreen();
    await waitForFeed();
    expect(bodies()).toEqual(expected.slice(0, 10));

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(bodies()).toEqual(expected.slice(0, 20)));
    scrollToEnd();
    await waitFor(() => expect(bodies()).toEqual(expected));

    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    scrollToEnd();
    expect(api.to(/feed/)).toHaveLength(3);
  });

  it('keeps loaded posts when a page fails, and does not retry until asked', async () => {
    const api = installFakeApi({ accounts, posts: many });
    const user = renderScreen();
    await waitForFeed();
    const restore = api.intercept(/feed/, () => apiError(400, 'INVALID_CURSOR', 'Bad cursor'));
    scrollToEnd();
    expect(await screen.findByText("Couldn't load more posts")).toBeInTheDocument();
    expect(bodies()).toHaveLength(10);
    const attempts = api.to(/feed/).length;
    scrollToEnd();
    expect(api.to(/feed/)).toHaveLength(attempts);

    restore();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(bodies()).toHaveLength(20));
  });
});

describe('API failures', () => {
  it.each([
    ['is unreachable', () => Promise.reject(new TypeError('Failed to fetch')), /Can't reach the API/],
    ['fails without JSON', () => new Response('<h1>Bad gateway</h1>', { status: 502 }), /\(502\)/],
    ['sends an unexpected shape', () => Response.json({ items: 'nope' }), /does not understand/],
  ])('recovers when the API %s', async (_name, handler, message) => {
    const api = installFakeApi({ accounts, posts });
    const restore = api.intercept(/./, handler);
    const user = renderScreen();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent("Couldn't load your feed");
    expect(alert).toHaveTextContent(message);

    restore();
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(await waitForFeed()).toHaveLength(posts.length);
  });
});

describe('comment drawer on a post that allows inline replies', () => {
  const question = makeComment(instagramOwned, 'c1');
  const answer = makeComment(instagramOwned, 'c2', { isOwn: true, parentCommentId: question.id });
  const setUp = () => installFakeApi({ accounts, posts, comments: [question, answer] });

  it('shows the thread, marks own replies and names the replying account', async () => {
    setUp();
    const { drawer } = await openDrawer(renderScreen(), 'Body of ig_owned');
    const items = await drawer.findAllByRole('listitem');
    expect(items).toHaveLength(2);
    expect(within(items[0] as HTMLElement).queryByText('You')).not.toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('You')).toBeInTheDocument();
    expect(within(items[1] as HTMLElement).getByText('Replying to @fan')).toBeInTheDocument();
    expect(drawer.getByLabelText('Replying as @insta.main on Instagram')).toBeInTheDocument();
    expect(drawer.queryByRole('link', { name: /^Open in/ })).not.toBeInTheDocument();
  });

  it("sends from the post's own account and updates the thread and count", async () => {
    const api = setUp();
    const user = renderScreen();
    const { card, drawer } = await openDrawer(user, 'Body of ig_owned');
    await drawer.findAllByRole('listitem');
    const box = drawer.getByRole('textbox');
    await user.type(box, '  Thanks!  ');
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));

    expect(await drawer.findByText('Thanks!')).toBeInTheDocument();
    expect(await drawer.findByText('Reply sent')).toBeInTheDocument();
    expect(box).toHaveValue('');
    expect(api.to(/replies/).map(({ url, body }) => [url.pathname, body])).toEqual([
      [
        `/api/posts/${instagramOwned.id}/replies`,
        { connectedAccountId: instagram.id, body: 'Thanks!' },
      ],
    ]);
    expect(within(card).getByLabelText('Open comments, 3')).toBeInTheDocument();
    await waitFor(() => expect(drawer.getAllByText('Thanks!')).toHaveLength(1));
  });

  it('does not send blank replies', async () => {
    const api = setUp();
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of ig_owned');
    const send = drawer.getByRole('button', { name: 'Send reply' });
    expect(send).toBeDisabled();
    await user.type(drawer.getByRole('textbox'), '   \n');
    expect(send).toBeDisabled();
    expect(api.to(/replies/)).toHaveLength(0);
  });

  it('keeps the draft and explains a failure', async () => {
    const api = setUp();
    const user = renderScreen();
    const { card, drawer } = await openDrawer(user, 'Body of ig_owned');
    const restore = api.intercept(/replies/, () => apiError(429, 'RATE_LIMITED', 'Slow down.'));
    await user.type(drawer.getByRole('textbox'), 'Hello');
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    expect(await drawer.findByRole('alert')).toHaveTextContent("wasn't sent. Slow down.");
    expect(drawer.getByRole('textbox')).toHaveValue('Hello');
    expect(within(card).getByLabelText('Open comments, 2')).toBeInTheDocument();
    restore();

    api.intercept(/replies/, () => Promise.reject(new TypeError('Failed to fetch')));
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    expect(await drawer.findByText(/won't be posted twice/)).toBeInTheDocument();
  });

  it('reuses the idempotency key to retry, and changes it for a new reply', async () => {
    const api = setUp();
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of ig_owned');
    const send = () => user.click(drawer.getByRole('button', { name: 'Send reply' }));
    const keys = () => api.to(/replies/).map(({ headers }) => headers.get('idempotency-key'));
    const restore = api.intercept(/replies/, () => apiError(500, 'INTERNAL', 'Down'));

    await user.type(drawer.getByRole('textbox'), 'Hello');
    await send();
    await drawer.findByRole('alert');
    // Closing the drawer must not turn the retry into a second reply.
    await user.click(drawer.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const reopened = (await openDrawer(user, 'Body of ig_owned')).drawer;
    restore();
    await user.click(reopened.getByRole('button', { name: 'Send reply' }));
    await reopened.findByText('Reply sent');
    expect(keys()).toHaveLength(2);
    expect(keys()[0]).toMatch(/^[\w-]{36}$/);
    expect(keys()[1]).toBe(keys()[0]);

    await user.type(reopened.getByRole('textbox'), 'Hello');
    await user.click(reopened.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(keys()).toHaveLength(3));
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('asks the user to check before repeating a reply with an unknown outcome', async () => {
    const api = setUp();
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of ig_owned');
    const restore = api.intercept(/replies/, () => apiError(409, 'REPLY_OUTCOME_UNKNOWN', 'Unclear'));
    await user.type(drawer.getByRole('textbox'), 'Hello');
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));

    expect(await drawer.findByText(/isn't clear whether Instagram posted/)).toBeInTheDocument();
    expect(drawer.getByRole('link', { name: 'Check on Instagram' })).toHaveAttribute(
      'href',
      instagramOwned.externalUrl,
    );
    restore();
    await user.click(drawer.getByRole('button', { name: "It isn't there, send again" }));
    expect(await drawer.findByText('Reply sent')).toBeInTheDocument();
    const [first, second] = api.to(/replies/).map(({ headers }) => headers.get('idempotency-key'));
    expect(second).not.toBe(first);
  });

  it('keeps the draft when the drawer is closed and reopened', async () => {
    setUp();
    const user = renderScreen();
    const first = await openDrawer(user, 'Body of ig_owned');
    await user.type(first.drawer.getByRole('textbox'), 'Half a thought');
    await user.click(first.drawer.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const second = await openDrawer(user, 'Body of ig_owned');
    expect(second.drawer.getByRole('textbox')).toHaveValue('Half a thought');
  });

  it('recovers when comments fail to load', async () => {
    const api = setUp();
    const restore = api.intercept(/comments/, () => apiError(404, 'NOT_FOUND', 'No post found'));
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of ig_owned');
    expect(await drawer.findByText("Couldn't load comments")).toBeInTheDocument();
    restore();
    await user.click(drawer.getByRole('button', { name: 'Try again' }));
    expect(await drawer.findAllByRole('listitem')).toHaveLength(2);
  });
});

describe('comment drawer on a link-only post', () => {
  it('puts the typed draft in the X reply link', async () => {
    const api = installFakeApi({ accounts, posts, comments: [makeComment(xWatch, 'c1')] });
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of x_watch');
    const link = drawer.getByRole('link', { name: 'Open in X' });
    const base = 'https://x.com/intent/tweet?in_reply_to=x_watch';

    expect(link).toHaveAttribute('href', base);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(drawer.getByText(/X only accepts replies from apps when/)).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: 'Send reply' })).not.toBeInTheDocument();
    expect(await drawer.findByText('Comment c1')).toBeInTheDocument();

    const box = drawer.getByRole('textbox');
    await user.type(box, 'Yes & more? #1');
    expect(link).toHaveAttribute('href', `${base}&text=Yes%20%26%20more%3F%20%231`);
    await user.clear(box);
    expect(link).toHaveAttribute('href', base);
    expect(api.to(/replies/)).toHaveLength(0);
  });

  it('links to the post on Instagram and copies the draft instead', async () => {
    installFakeApi({ accounts, posts });
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of ig_watch');
    await user.type(drawer.getByRole('textbox'), 'Lovely set');
    expect(drawer.getByRole('link', { name: 'Open in Instagram' })).toHaveAttribute(
      'href',
      instagramWatch.externalUrl,
    );
    await user.click(drawer.getByRole('button', { name: 'Copy draft' }));
    expect(await drawer.findByText('Draft copied')).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe('Lovely set');
  });
});
