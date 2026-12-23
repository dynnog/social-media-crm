import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { ContactsScreen } from '../src/components/contacts/contacts-screen';
import { SiteNav } from '../src/components/site-nav';
import { apiError, installFakeApi, makeAccount, makeComment, makeContact, makePost } from './fake-api';

const path = vi.hoisted(() => ({ current: '/contacts' }));
vi.mock('next/navigation', () => ({ usePathname: () => path.current }));

const instagram = makeAccount('instagram', 'insta.main');
const xAccount = makeAccount('x', 'xmain');
const accounts = [instagram, xAccount];
const byMaya = { ...makePost(instagram, 'by_maya', 'mention'), authorHandle: 'maya.makes' };
const posts = [byMaya, makePost(xAccount, 'other', 'mention')];

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const maya = makeContact('Maya Okafor', {
  tags: ['superfan', 'vip'],
  notes: 'Open to a collaboration.',
  handles: [
    { platform: 'instagram', handle: 'maya.makes' },
    { platform: 'x', handle: 'mayamakes' },
  ],
  lastInteractionAt: daysAgo(3),
});
const studio = makeContact('Northlight Studio', {
  tags: ['watchlist'],
  handles: [{ platform: 'instagram', handle: 'northlight' }],
  lastInteractionAt: daysAgo(40),
});
const leo = makeContact('Leo');
const contacts = [maya, studio, leo];

function renderScreen(contactId?: string) {
  render(
    <Providers>
      <ContactsScreen contactId={contactId ?? null} />
    </Providers>,
  );
  return userEvent.setup();
}

const names = () =>
  screen.queryAllByRole('article').map((card) => card.getAttribute('aria-label'));
const waitForNames = (expected: string[]) => waitFor(() => expect(names()).toEqual(expected));
const dialog = async (name: string) => within(await screen.findByRole('dialog', { name }));
const everyone = contacts.map((contact) => contact.displayName);

describe('contact list', () => {
  it('shows handles, tags, notes, the last interaction and what watchlist does', async () => {
    installFakeApi({ accounts, posts, contacts });
    renderScreen();
    await waitForNames(everyone);

    const card = within(screen.getByRole('article', { name: 'Maya Okafor' }));
    for (const text of ['@maya.makes', '@mayamakes', 'VIP', 'superfan', 'Open to a collaboration.']) {
      expect(card.getByText(text)).toBeInTheDocument();
    }
    expect(card.getByText('Last interacted 3 days ago')).toBeInTheDocument();
    expect(card.queryByText(/Watchlist feed/)).not.toBeInTheDocument();
    const watched = within(screen.getByRole('article', { name: 'Northlight Studio' }));
    expect(watched.getByText(/^Each sync adds .* to your Watchlist feed/)).toBeInTheDocument();
    expect(
      within(screen.getByRole('article', { name: 'Leo' })).getByText('Never interacted'),
    ).toBeInTheDocument();
  });

  it('searches once typing stops, and resets when nothing matches', async () => {
    const api = installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await waitForNames(everyone);
    await user.type(screen.getByLabelText('Search contacts'), 'mayamakes');
    await waitForNames(['Maya Okafor']);
    expect(api.to(/contacts$/).map(({ url }) => url.searchParams.get('q'))).toEqual([
      null,
      'mayamakes',
    ]);

    await user.type(screen.getByLabelText('Search contacts'), 'zzz');
    expect(await screen.findByText('No contacts match these filters')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset filters' }));
    await waitForNames(everyone);
    expect(screen.getByLabelText('Search contacts')).toHaveValue('');
  });

  it('filters by tag, including custom ones, and by follow-up', async () => {
    const api = installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await waitForNames(everyone);
    await user.click(screen.getByRole('button', { name: 'Watchlist' }));
    await waitForNames(['Northlight Studio']);
    await user.click(screen.getByRole('button', { name: 'superfan' }));
    await waitForNames(['Maya Okafor']);
    await user.click(screen.getByRole('button', { name: 'All' }));
    await waitForNames(everyone);

    await user.click(screen.getByRole('button', { name: 'Needs follow-up' }));
    await waitForNames(['Northlight Studio', 'Leo']);
    expect(api.to(/contacts$/).at(-1)?.url.searchParams.get('staleDays')).toBe('14');
    expect(screen.getByText('No interaction in the last 14 days, longest first.')).toBeInTheDocument();
  });

  it('loads more contacts on request', async () => {
    const many = Array.from({ length: 30 }, (_, index) => makeContact(`Contact ${index}`));
    installFakeApi({ accounts, posts, contacts: many });
    const user = renderScreen();
    await waitFor(() => expect(names()).toHaveLength(25));
    await user.click(screen.getByRole('button', { name: 'Show more contacts' }));
    await waitFor(() => expect(names()).toHaveLength(30));
    expect(screen.queryByRole('button', { name: 'Show more contacts' })).not.toBeInTheDocument();
  });

  it('explains an empty list, and recovers from an error', async () => {
    const api = installFakeApi({ accounts, posts });
    const restore = api.intercept(/contacts$/, () => apiError(400, 'BAD_REQUEST', 'No.'));
    const user = renderScreen();
    expect(await screen.findByText("Couldn't load your contacts")).toBeInTheDocument();
    restore();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('No contacts yet')).toBeInTheDocument();
  });
});

describe('contact form', () => {
  it('creates a contact with several handles and tags', async () => {
    const api = installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await waitForNames(everyone);
    await user.click(screen.getByRole('button', { name: 'New contact' }));
    const form = await dialog('New contact');

    await user.type(form.getByLabelText('Display name'), 'Dev Dispatch');
    await user.selectOptions(form.getByLabelText('Platform 1'), 'X');
    await user.type(form.getByLabelText('Handle 1'), '@DevDispatch');
    await user.click(form.getByRole('button', { name: 'Add handle' }));
    await user.selectOptions(form.getByLabelText('Platform 2'), 'Threads');
    await user.type(form.getByLabelText('Handle 2'), 'dev.dispatch');
    // Left blank, so it is ignored.
    await user.click(form.getByRole('button', { name: 'Add handle' }));
    await user.click(form.getByRole('button', { name: 'Watchlist' }));
    await user.type(form.getByLabelText('New tag'), 'Brand{Enter}');
    // Not confirmed with Enter, but still saved.
    await user.type(form.getByLabelText('New tag'), 'Press');
    await user.type(form.getByLabelText('Private notes'), 'Newsletter');
    await user.click(form.getByRole('button', { name: 'Save contact' }));

    await waitForNames(['Dev Dispatch', ...everyone]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.requests.find(({ method }) => method === 'POST')?.body).toEqual({
      displayName: 'Dev Dispatch',
      notes: 'Newsletter',
      tags: ['watchlist', 'brand', 'press'],
      handles: [
        { platform: 'x', handle: '@DevDispatch' },
        { platform: 'threads', handle: 'dev.dispatch' },
      ],
    });
    expect(screen.getByRole('button', { name: 'press' })).toBeInTheDocument();
  });

  it('points out a missing name and a bad handle without sending anything', async () => {
    const api = installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'New contact' }));
    const form = await dialog('New contact');
    await user.type(form.getByLabelText('Handle 1'), 'https://instagram.com/maya');
    await user.click(form.getByRole('button', { name: 'Save contact' }));

    expect(form.getByText('Enter a name.')).toBeInTheDocument();
    expect(form.getByLabelText('Handle 1')).toBeInvalid();
    expect(form.getByLabelText('Handle 1')).toHaveAccessibleDescription(/Enter only the handle/);
    expect(api.requests.some(({ method }) => method === 'POST')).toBe(false);
  });

  it('shows whose handle it is on a conflict, and keeps what was typed', async () => {
    installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'New contact' }));
    const form = await dialog('New contact');
    await user.type(form.getByLabelText('Display name'), 'Copy');
    await user.type(form.getByLabelText('Handle 1'), 'Maya.Makes');
    await user.click(form.getByRole('button', { name: 'Save contact' }));

    expect(await form.findByRole('alert')).toHaveTextContent(
      '@maya.makes on Instagram is already linked to Maya Okafor',
    );
    expect(form.getByLabelText('Display name')).toHaveValue('Copy');
    await user.clear(form.getByLabelText('Handle 1'));
    await user.click(form.getByRole('button', { name: 'Save contact' }));
    await waitForNames(['Copy', ...everyone]);
  });
});

describe('contact drawer', () => {
  async function openMaya() {
    const api = installFakeApi({
      accounts,
      posts,
      contacts,
      comments: [makeComment(byMaya, 'c1')],
    });
    const user = renderScreen();
    await user.click(await screen.findByRole('button', { name: 'Maya Okafor' }));
    return { api, user, drawer: await dialog('Maya Okafor') };
  }

  it('shows the details and opens the comments of a recent post', async () => {
    const { user, drawer } = await openMaya();
    expect(await drawer.findByText('Open to a collaboration.')).toBeInTheDocument();
    expect(drawer.getByRole('link', { name: 'View in feed' })).toHaveAttribute(
      'href',
      `/?contact=${maya.id}`,
    );
    expect(drawer.queryByText('Body of other')).not.toBeInTheDocument();
    await user.click(drawer.getByRole('button', { name: /Body of by_maya/ }));
    const comments = await dialog('Comments');
    expect(await comments.findByText('Comment c1')).toBeInTheDocument();
    expect(comments.getByText('@insta.main')).toBeInTheDocument();
  });

  it('edits notes, tags and handles', async () => {
    const { api, user, drawer } = await openMaya();
    await user.click(await drawer.findByRole('button', { name: 'Edit' }));
    const form = await dialog('Edit contact');
    await user.clear(form.getByLabelText('Private notes'));
    await user.type(form.getByLabelText('Private notes'), 'Met in Berlin');
    await user.click(form.getByRole('button', { name: 'Remove tag superfan' }));
    expect(form.getByRole('button', { name: 'VIP' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(form.getByRole('button', { name: 'VIP' }));
    await user.click(form.getByRole('button', { name: 'Watchlist' }));
    await user.click(form.getByRole('button', { name: 'Remove handle 2' }));
    await user.click(form.getByRole('button', { name: 'Save changes' }));

    const details = await dialog('Maya Okafor');
    expect(details.getByText('Met in Berlin')).toBeInTheDocument();
    expect(details.queryByText('@mayamakes')).not.toBeInTheDocument();
    expect(api.requests.find(({ method }) => method === 'PATCH')?.body).toEqual({
      displayName: 'Maya Okafor',
      notes: 'Met in Berlin',
      tags: ['watchlist'],
      handles: [{ platform: 'instagram', handle: 'maya.makes' }],
    });
    await waitFor(() =>
      expect(
        within(screen.getByRole('article', { name: 'Maya Okafor' })).getByText('Met in Berlin'),
      ).toBeInTheDocument(),
    );
  });

  it('logs an interaction', async () => {
    const { user, drawer } = await openMaya();
    expect(await drawer.findByText('Last interacted 3 days ago')).toBeInTheDocument();
    await user.click(drawer.getByRole('button', { name: 'Log interaction' }));
    expect(await drawer.findByText('Last interacted just now')).toBeInTheDocument();
    expect(drawer.getByRole('status')).toHaveTextContent('Interaction logged.');
  });

  it('deletes only after confirmation', async () => {
    const { api, user, drawer } = await openMaya();
    const wasDeleted = () => api.requests.some(({ method }) => method === 'DELETE');
    await user.click(await drawer.findByRole('button', { name: 'Delete' }));
    await user.click(drawer.getByRole('button', { name: 'Keep contact' }));
    await user.click(drawer.getByRole('button', { name: 'Delete' }));
    expect(wasDeleted()).toBe(false);
    await user.click(drawer.getByRole('button', { name: 'Delete contact' }));
    await waitForNames(['Northlight Studio', 'Leo']);
    expect(wasDeleted()).toBe(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the contact a link points to, and says so if it is gone', async () => {
    installFakeApi({ accounts, posts, contacts });
    renderScreen(studio.id);
    expect(await screen.findByRole('dialog', { name: 'Northlight Studio' })).toBeInTheDocument();
  });

  it('explains a link to a deleted contact', async () => {
    installFakeApi({ accounts, posts, contacts: [leo] });
    renderScreen(maya.id);
    const drawer = await dialog('Contact');
    expect(await drawer.findByText("Couldn't load this contact")).toBeInTheDocument();
  });
});

it.each([
  ['/', 'Feed'],
  ['/contacts', 'Contacts'],
])('marks the current page in the navigation at %s', (pathname, current) => {
  path.current = pathname;
  render(<SiteNav />);
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/',
    '/contacts',
  ]);
  expect(screen.getByRole('link', { current: 'page' })).toHaveTextContent(current);
});
