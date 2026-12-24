import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { FeedScreen } from '../src/components/feed-screen';
import { apiError, installFakeApi, makeAccount, makeComment, makeContact, makePost } from './fake-api';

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
      // Called by next/link.
      unobserve() {}
    },
  );
});

function renderScreen(contactId: string | null = null, needsReply: true | null = null) {
  render(
    <Providers>
      <FeedScreen contactId={contactId} needsReply={needsReply} />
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

it('offers to repurpose own posts only', async () => {
  installFakeApi({ accounts, posts });
  renderScreen();
  await waitForFeed();
  expect(
    screen.getAllByRole('link', { name: 'Repurpose' }).map((link) => link.getAttribute('href')),
  ).toEqual([`/briefings?repurpose=${instagramOwned.id}`]);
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
        { connectedAccountId: instagram.id, parentCommentId: null, body: 'Thanks!' },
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

    const blocked = api.intercept(/replies/, () =>
      apiError(422, 'REPLY_LINK_BLOCKED', 'Links in X replies are turned off. Remove "example.com".'),
    );
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    expect(await drawer.findByText(/turned off\. Remove "example\.com"/)).toBeInTheDocument();
    expect(drawer.getByRole('textbox')).toHaveValue('Hello');
    blocked();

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

describe('contacts in the feed', () => {
  const author = makeContact('Known Author', {
    tags: ['vip', 'watchlist'],
    handles: [{ platform: 'x', handle: 'author' }],
  });
  const cardOf = async (body: string) => {
    const card = (await waitForFeed()).find((article) => within(article).queryByText(body));
    if (!card) throw new Error(`No card with "${body}"`);
    return within(card);
  };

  it('links authors who are contacts, and offers to save those who are not', async () => {
    installFakeApi({ accounts, posts, contacts: [author] });
    renderScreen();
    const known = await cardOf('Body of x_watch');
    expect(
      known.getByRole('link', { name: 'Contact: Known Author, VIP, Watchlist' }),
    ).toHaveAttribute('href', `/contacts?contact=${author.id}`);
    expect(known.queryByRole('button', { name: /^Save to CRM/ })).not.toBeInTheDocument();

    for (const body of ['Body of st_mention', 'Body of ig_watch']) {
      expect((await cardOf(body)).getByRole('button', { name: /^Save to CRM/ })).toBeInTheDocument();
    }
    const own = await cardOf('Body of ig_owned');
    expect(own.queryByRole('button', { name: /^Save to CRM/ })).not.toBeInTheDocument();
  });

  it('does not offer to save an author whose handle the platform withheld', async () => {
    installFakeApi({ accounts, posts: [{ ...studioMention, authorHandle: 'unknown' }] });
    renderScreen();
    const card = await cardOf('Body of st_mention');
    expect(card.queryByRole('button', { name: /^Save to CRM/ })).not.toBeInTheDocument();
  });

  it('saves an author from a form that is already filled in', async () => {
    const api = installFakeApi({ accounts, posts });
    const user = renderScreen();
    await user.click(
      (await cardOf('Body of st_mention')).getByRole('button', { name: 'Save to CRM: The Author' }),
    );
    const form = within(await screen.findByRole('dialog', { name: 'New contact' }));
    expect(form.getByLabelText('Display name')).toHaveValue('The Author');
    expect(form.getByLabelText('Platform 1')).toHaveValue('instagram');
    expect(form.getByLabelText('Handle 1')).toHaveValue('author');
    await user.click(form.getByRole('button', { name: 'VIP' }));
    await user.click(form.getByRole('button', { name: 'Save contact' }));

    // The feed reloads, so every post by the same author now shows the contact.
    expect(await screen.findAllByRole('link', { name: 'Contact: The Author, VIP' })).toHaveLength(3);
    expect(api.requests.find(({ method }) => method === 'POST')?.body).toEqual({
      displayName: 'The Author',
      notes: '',
      tags: ['vip'],
      handles: [{ platform: 'instagram', handle: 'author' }],
      pipelineTrack: null,
      pipelineStage: null,
      nextFollowUpAt: null,
      nextFollowUpNote: null,
    });
  });

  it('offers to mark an interaction after opening the platform to reply', async () => {
    const api = installFakeApi({ accounts, posts, contacts: [author] });
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of x_watch');
    const link = await drawer.findByRole('link', { name: 'Open in X' });
    link.addEventListener('click', (event) => event.preventDefault());
    expect(drawer.queryByRole('button', { name: 'Mark interacted' })).not.toBeInTheDocument();
    await user.click(link);
    await user.click(drawer.getByRole('button', { name: 'Mark interacted' }));
    expect(await drawer.findByText('Interaction with Known Author logged.')).toBeInTheDocument();
    expect(api.to(/interactions$/)).toHaveLength(1);
  });

  it('does not ask about interactions with someone who is not a contact', async () => {
    installFakeApi({ accounts, posts });
    const user = renderScreen();
    const { drawer } = await openDrawer(user, 'Body of x_watch');
    const link = await drawer.findByRole('link', { name: 'Open in X' });
    link.addEventListener('click', (event) => event.preventDefault());
    await user.click(link);
    expect(drawer.queryByRole('button', { name: 'Mark interacted' })).not.toBeInTheDocument();
  });

  it("shows one contact's posts until the filter is cleared", async () => {
    window.history.replaceState(null, '', `/?contact=${author.id}`);
    installFakeApi({ accounts, posts, contacts: [author] });
    const user = renderScreen(author.id);
    await waitForFeed();
    expect(bodies()).toEqual(['Body of x_watch']);
    expect(await screen.findByText('Known Author')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show everyone' }));
    await waitFor(() => expect(bodies()).toHaveLength(posts.length));
    expect(window.location.search).toBe('');
  });
});

describe('people in the comments', () => {
  const maya = makeContact('Maya Okafor', {
    tags: ['vip'],
    handles: [{ platform: 'instagram', handle: 'maya.makes' }],
    pipelineTrack: 'lead',
    pipelineStage: 'asked',
  });
  const byMaya = makeComment(instagramOwned, 'c1', {
    authorHandle: 'maya.makes',
    authorDisplayName: 'Maya',
  });
  const byFan = makeComment(instagramOwned, 'c2');
  const mine = makeComment(instagramOwned, 'c3', {
    isOwn: true,
    parentCommentId: byMaya.id,
    authorHandle: instagram.handle,
    authorDisplayName: 'Me',
  });
  const withheld = makeComment(instagramOwned, 'c4', {
    authorHandle: 'unknown',
    authorDisplayName: 'Hidden',
  });
  async function open(body = 'Body of ig_owned') {
    const comments = [byMaya, byFan, mine, withheld, makeComment(xWatch, 'w1')];
    const api = installFakeApi({ accounts, posts, comments, contacts: [maya] });
    const user = renderScreen();
    const { drawer } = await openDrawer(user, body);
    await drawer.findAllByRole('listitem');
    return { api, user, drawer };
  }

  it('marks those who are contacts, and opens their details on top', async () => {
    const { user, drawer } = await open();
    const [first] = drawer.getAllByRole('listitem');
    const badge = { name: 'Contact: Maya Okafor, Customer / Lead: Asked, VIP' };
    expect(within(first as HTMLElement).getByRole('button', badge)).toBeInTheDocument();
    expect(drawer.getAllByRole('button', { name: /^Contact:/ })).toHaveLength(1);
    await user.click(drawer.getByRole('button', badge));
    const details = within(await screen.findByRole('dialog', { name: 'Maya Okafor' }));
    await user.click(details.getByRole('button', { name: 'Close' }));
    // Back to the comments.
    expect(await screen.findByRole('dialog', { name: 'Comments' })).toBeInTheDocument();
  });

  it('saves someone new from a form that is already filled in', async () => {
    const { api, user, drawer } = await open();
    const save = drawer.getAllByRole('button', { name: /^Save to CRM/ });
    expect(save.map((button) => button.getAttribute('aria-label'))).toEqual(['Save to CRM: A Fan']);
    await user.click(drawer.getByRole('button', { name: 'Save to CRM: A Fan' }));
    const form = within(await screen.findByRole('dialog', { name: 'New contact' }));
    expect(form.getByLabelText('Display name')).toHaveValue('A Fan');
    expect(form.getByLabelText('Platform 1')).toHaveValue('instagram');
    expect(form.getByLabelText('Handle 1')).toHaveValue('fan');
    await user.click(form.getByRole('button', { name: 'Save contact' }));
    expect(await drawer.findByRole('button', { name: 'Contact: A Fan' })).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: /^Save to CRM/ })).not.toBeInTheDocument();
    expect(api.to(/contacts$/).filter(({ method }) => method === 'POST')).toHaveLength(1);
  });

  it('answers the chosen comment, and the post again after that', async () => {
    const { api, user, drawer } = await open();
    expect(drawer.queryByRole('button', { name: 'Reply to Me' })).not.toBeInTheDocument();
    await user.click(drawer.getByRole('button', { name: 'Reply to A Fan' }));
    const box = drawer.getByRole('textbox');
    expect(box).toHaveFocus();
    expect(box).toHaveAccessibleDescription('Replying to @fan');
    await user.keyboard('Thanks!');
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    expect(await drawer.findByText('Reply sent')).toBeInTheDocument();
    expect(box).not.toHaveAccessibleDescription();
    await user.type(box, 'Everyone!');
    await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(api.to(/replies/)).toHaveLength(2));
    expect(api.to(/replies/).map(({ body }) => body)).toEqual([
      { connectedAccountId: instagram.id, parentCommentId: byFan.id, body: 'Thanks!' },
      { connectedAccountId: instagram.id, parentCommentId: null, body: 'Everyone!' },
    ]);
  });

  it('keeps the text but takes a new key when the target changes', async () => {
    const { api, user, drawer } = await open();
    api.intercept(/replies/, () => apiError(500, 'INTERNAL', 'Down'));
    const send = async (count: number) => {
      await user.click(drawer.getByRole('button', { name: 'Send reply' }));
      await waitFor(() => expect(api.to(/replies/)).toHaveLength(count));
      await drawer.findByRole('alert');
    };
    await user.type(drawer.getByRole('textbox'), 'Hello');
    await user.click(drawer.getByRole('button', { name: 'Reply to Maya' }));
    await send(1);
    await send(2);
    await user.click(drawer.getByRole('button', { name: /^Cancel, and reply to the post/ }));
    expect(drawer.queryByRole('alert')).not.toBeInTheDocument();
    expect(drawer.getByRole('textbox')).toHaveValue('Hello');
    await send(3);
    const sent = api.to(/replies/);
    expect(sent.map(({ body }) => (body as { parentCommentId: unknown }).parentCommentId)).toEqual([
      byMaya.id,
      byMaya.id,
      null,
    ]);
    const [first, second, third] = sent.map(({ headers }) => headers.get('idempotency-key'));
    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it('offers no reply to comments on link-only posts, but still saves their authors', async () => {
    const { drawer } = await open('Body of x_watch');
    expect(drawer.queryByRole('button', { name: /^Reply to/ })).not.toBeInTheDocument();
    expect(drawer.getByRole('button', { name: 'Save to CRM: A Fan' })).toBeInTheDocument();
  });
});

describe('needs reply', () => {
  const question = makeComment(instagramOwned, 'c1');
  const comments = [
    question,
    makeComment(instagramOwned, 'c2'),
    makeComment(studioMention, 'c1'),
    makeComment(xWatch, 'c1'),
  ];
  const toggle = () => screen.getByRole('button', { name: /^Needs reply/ });
  async function open() {
    const api = installFakeApi({ accounts, posts, comments });
    const user = renderScreen();
    await waitForFeed();
    return { api, user };
  }

  it('shows how many posts are waiting, and only those when turned on', async () => {
    const { api, user } = await open();
    expect(toggle()).toHaveTextContent('Needs reply 2');
    expect(screen.getByText('2 comments need a reply')).toBeInTheDocument();
    expect(screen.getByText('1 comment needs a reply')).toBeInTheDocument();
    await user.click(toggle());
    await waitFor(() => expect(bodies()).toEqual(['Body of ig_owned', 'Body of st_mention']));
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(api.to(/feed/).at(-1)?.url.searchParams.get('needsReply')).toBe('true');

    await user.click(screen.getByRole('button', { name: 'Mentions' }));
    await waitFor(() => expect(bodies()).toEqual(['Body of st_mention']));
    // Watchlist posts never need a reply, so choosing them turns it off.
    await user.click(screen.getByRole('button', { name: 'Watchlist' }));
    await waitFor(() => expect(bodies()).toEqual(['Body of ig_watch', 'Body of x_watch']));
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    await user.click(toggle());
    await waitFor(() => expect(bodies()).toEqual(['Body of ig_owned', 'Body of st_mention']));
  });

  it('can show only the last 3 days, together with the other filters', async () => {
    const fresh = {
      ...makePost(instagram, 'ig_fresh', 'watchlist'),
      publishedAt: new Date(Date.now() - 86_400_000).toISOString(),
    };
    const api = installFakeApi({ accounts, posts: [fresh, ...posts], comments });
    const user = renderScreen();
    await waitForFeed();
    const pill = screen.getByRole('button', { name: 'Last 3 days' });
    expect(pill).toHaveAttribute('aria-pressed', 'false');
    expect(api.to(/feed/).at(-1)?.url.searchParams.has('sinceDays')).toBe(false);

    await user.click(pill);
    await waitFor(() => expect(bodies()).toEqual(['Body of ig_fresh']));
    expect(pill).toHaveAttribute('aria-pressed', 'true');
    expect(api.to(/feed/).at(-1)?.url.searchParams.get('sinceDays')).toBe('3');
    await user.click(screen.getByRole('button', { name: 'Watchlist' }));
    await waitFor(() =>
      expect(api.to(/feed/).at(-1)?.url.search).toMatch(/feedSourceType=watchlist.*sinceDays=3/),
    );
    await user.click(screen.getByRole('button', { name: 'My posts' }));
    expect(await screen.findByText('No posts match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitFor(() => expect(bodies()).toHaveLength(posts.length + 1));
    expect(pill).toHaveAttribute('aria-pressed', 'false');
  });

  it('opens filtered from a link, until the filter is turned off', async () => {
    window.history.replaceState(null, '', '/?needsReply=true');
    installFakeApi({ accounts, posts, comments });
    const user = renderScreen(null, true);
    await waitForFeed();
    expect(bodies()).toEqual(['Body of ig_owned', 'Body of st_mention']);
    await user.click(toggle());
    await waitFor(() => expect(bodies()).toHaveLength(posts.length));
    expect(window.location.search).toBe('');
  });

  it('drops a post once it is marked as handled, down to an empty list', async () => {
    const { api, user } = await open();
    await user.click(toggle());
    await waitFor(() => expect(bodies()).toHaveLength(2));
    const card = within((await waitForFeed())[0] as HTMLElement);
    await user.click(card.getByRole('button', { name: 'Mark handled' }));
    await waitFor(() => expect(bodies()).toEqual(['Body of st_mention']));
    expect(api.to(/triage$/).map(({ url }) => url.pathname)).toEqual([
      `/api/posts/${instagramOwned.id}/triage`,
    ]);
    expect(toggle()).toHaveTextContent('Needs reply 1');

    await user.click(screen.getByRole('button', { name: 'Mark handled' }));
    expect(await screen.findByText("You're all caught up")).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show all posts' }));
    await waitFor(() => expect(bodies()).toHaveLength(posts.length));
  });

  it('can be marked in the comment drawer, and explains a failure', async () => {
    const { api, user } = await open();
    const { drawer } = await openDrawer(user, 'Body of ig_owned');
    const button = await drawer.findByRole('button', { name: 'Mark handled' });
    const restore = api.intercept(/triage$/, () => apiError(404, 'NOT_FOUND', 'No post.'));
    await user.click(button);
    expect(await drawer.findByRole('alert')).toHaveTextContent("Couldn't mark it as handled. No post.");
    restore();
    await user.click(button);
    await waitFor(() => expect(button).not.toBeInTheDocument());
    expect(toggle()).toHaveTextContent('Needs reply 1');
  });

  it('counts down as comments are answered', async () => {
    const { user } = await open();
    const { card, drawer } = await openDrawer(user, 'Body of ig_owned');
    const reply = async () => {
      await user.keyboard('Thanks!');
      await user.click(drawer.getByRole('button', { name: 'Send reply' }));
    };
    await user.click((await drawer.findAllByRole('button', { name: 'Reply to A Fan' }))[0] as HTMLElement);
    await reply();
    expect(await drawer.findByText('1 comment needs a reply')).toBeInTheDocument();
    await user.click(drawer.getByRole('textbox'));
    await reply();
    await waitFor(() => expect(drawer.queryByText(/needs? a reply$/)).not.toBeInTheDocument());
    expect(within(card).queryByText(/needs? a reply$/)).not.toBeInTheDocument();
  });
});
