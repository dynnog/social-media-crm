import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

  it('filters by tag, including custom ones, and by who is out of touch', async () => {
    const api = installFakeApi({ accounts, posts, contacts });
    const user = renderScreen();
    await waitForNames(everyone);
    await user.click(screen.getByRole('button', { name: 'Watchlist' }));
    await waitForNames(['Northlight Studio']);
    await user.click(screen.getByRole('button', { name: 'superfan' }));
    await waitForNames(['Maya Okafor']);
    await user.click(screen.getByRole('button', { name: 'All' }));
    await waitForNames(everyone);

    expect(screen.queryByRole('button', { name: 'Needs follow-up' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Out of touch' }));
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
      pipelineTrack: null,
      pipelineStage: null,
      nextFollowUpAt: null,
      nextFollowUpNote: null,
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
      pipelineTrack: null,
      pipelineStage: null,
      nextFollowUpAt: null,
      nextFollowUpNote: null,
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

describe('follow-ups', () => {
  const overdue = makeContact('Overdue', {
    nextFollowUpAt: '2026-01-15T09:30:42.123Z',
    nextFollowUpNote: 'Send the rates',
  });
  const upcoming = makeContact('Upcoming', { nextFollowUpAt: daysAgo(-3.5) });
  const everybody = [overdue, upcoming, leo];

  it('marks who is due, and filters by it', async () => {
    const api = installFakeApi({ accounts, posts, contacts: everybody });
    const user = renderScreen();
    await waitForNames(['Overdue', 'Upcoming', 'Leo']);
    const card = (name: string) => within(screen.getByRole('article', { name }));
    expect(card('Overdue').getByText('Follow-up due')).toBeInTheDocument();
    expect(card('Upcoming').getByText('Follow up in 3 days')).toBeInTheDocument();
    expect(card('Leo').queryByText(/^Follow/)).not.toBeInTheDocument();

    const filter = screen.getByRole('button', { name: 'Follow-up due' });
    await user.click(filter);
    await waitForNames(['Overdue']);
    expect(filter).toHaveAttribute('aria-pressed', 'true');
    expect(api.to(/contacts$/).at(-1)?.url.searchParams.get('followUpDue')).toBe('true');
    await user.click(filter);
    await waitForNames(['Overdue', 'Upcoming', 'Leo']);
    expect(api.to(/contacts$/)[0]?.url.searchParams.has('followUpDue')).toBe(false);
  });

  it('completes one in a single click', async () => {
    const api = installFakeApi({ accounts, posts, contacts: everybody });
    const user = renderScreen(overdue.id);
    const drawer = await dialog('Overdue');
    expect(await drawer.findByText('Send the rates')).toBeInTheDocument();
    await user.click(drawer.getByRole('button', { name: 'Complete follow-up' }));
    expect(await drawer.findByText('Follow-up completed.')).toBeInTheDocument();
    expect(drawer.queryByText('Send the rates')).not.toBeInTheDocument();
    expect(drawer.getByText('Last interacted just now')).toBeInTheDocument();
    expect(api.to(/follow-up\/complete$/)).toHaveLength(1);
  });

  it('schedules one in local time, with a note', async () => {
    const api = installFakeApi({ accounts, posts, contacts: [leo] });
    const user = renderScreen(leo.id);
    await user.click(await (await dialog('Leo')).findByRole('button', { name: 'Edit' }));
    const form = await dialog('Edit contact');
    await user.type(form.getByLabelText('What to follow up on'), 'Call');
    await user.click(form.getByRole('button', { name: 'Save changes' }));
    expect(form.getByLabelText('Date and time')).toHaveAccessibleDescription(
      'Choose when to follow up, or remove the note.',
    );
    expect(api.requests.some(({ method }) => method === 'PATCH')).toBe(false);
    await user.clear(form.getByLabelText('What to follow up on'));
    expect(form.getByLabelText('Date and time')).not.toHaveAccessibleDescription();
    expect(form.getByLabelText('Date and time')).toBeValid();
    await user.type(form.getByLabelText('What to follow up on'), 'Call');

    fireEvent.change(form.getByLabelText('Date and time'), { target: { value: '2030-05-01T14:30' } });
    await user.click(form.getByRole('button', { name: 'Save changes' }));
    expect(await (await dialog('Leo')).findByText('Call')).toBeInTheDocument();
    expect(api.requests.find(({ method }) => method === 'PATCH')?.body).toMatchObject({
      nextFollowUpAt: new Date(2030, 4, 1, 14, 30).toISOString(),
      nextFollowUpNote: 'Call',
    });
  });

  it('keeps the exact time when something else is edited, and can be cleared', async () => {
    const api = installFakeApi({ accounts, posts, contacts: [overdue] });
    const user = renderScreen(overdue.id);
    const bodies = () => api.requests.filter(({ method }) => method === 'PATCH');
    const edit = async () => {
      await user.click(await (await dialog('Overdue')).findByRole('button', { name: 'Edit' }));
      return dialog('Edit contact');
    };
    await user.click((await edit()).getByRole('button', { name: 'Save changes' }));
    await dialog('Overdue');
    expect(bodies()[0]?.body).toMatchObject({ nextFollowUpAt: overdue.nextFollowUpAt });

    const form = await edit();
    fireEvent.change(form.getByLabelText('Date and time'), { target: { value: '' } });
    await user.clear(form.getByLabelText('What to follow up on'));
    await user.click(form.getByRole('button', { name: 'Save changes' }));
    await dialog('Overdue');
    expect(bodies()[1]?.body).toMatchObject({ nextFollowUpAt: null, nextFollowUpNote: null });
  });
});

describe('pipelines', () => {
  const buyer = makeContact('Buyer', {
    pipelineTrack: 'lead',
    pipelineStage: 'asked',
    handles: [{ platform: 'x', handle: 'buyer' }],
    nextFollowUpAt: daysAgo(1),
  });
  const sponsor = makeContact('Sponsor', { pipelineTrack: 'brand', pipelineStage: 'pitched' });
  const casual = makeContact('Casual');
  const stage = (name: string) => within(screen.getByRole('region', { name }));

  async function openBoard() {
    const api = installFakeApi({ accounts, posts, contacts: [buyer, sponsor, casual] });
    const user = renderScreen();
    await waitForNames(['Buyer', 'Sponsor', 'Casual']);
    await user.click(screen.getByRole('button', { name: 'Pipeline' }));
    await waitForNames(['Buyer']);
    return { api, user };
  }

  it('shows the stage on the card in the list', async () => {
    installFakeApi({ accounts, posts, contacts: [sponsor, casual] });
    renderScreen();
    await waitForNames(['Sponsor', 'Casual']);
    expect(screen.getByText('Brand Deal: Pitched')).toBeInTheDocument();
    expect(screen.queryByText(/^Not in/)).not.toBeInTheDocument();
  });

  it('switches between the list and the board, and between tracks', async () => {
    const { user } = await openBoard();
    expect(screen.getAllByRole('region').map((region) => region.getAttribute('aria-label'))).toEqual([
      'Asked',
      'Info sent',
      'Warm lead',
      'Customer',
      'Advocate',
    ]);
    const card = within(stage('Asked').getByRole('article', { name: 'Buyer' }));
    expect(card.getByText('@buyer')).toBeInTheDocument();
    expect(card.getByText('Follow-up due')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Brand Deal' }));
    await waitForNames(['Sponsor']);
    expect(stage('Pitched').getByRole('article', { name: 'Sponsor' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Community / VIP' }));
    expect(await screen.findByText(/Nobody is in this pipeline yet/)).toBeInTheDocument();
    expect(screen.getAllByRole('region')).toHaveLength(3);

    await user.click(screen.getByRole('button', { name: 'List' }));
    await waitForNames(['Buyer', 'Sponsor', 'Casual']);
  });

  it('never shows a contact of one track under the same stage of another', async () => {
    const partner = makeContact('Partner', { pipelineTrack: 'collab', pipelineStage: 'pitched' });
    const api = installFakeApi({ accounts, posts, contacts: [sponsor, partner] });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Pipeline' }));
    await user.click(screen.getByRole('button', { name: 'Brand Deal' }));
    await waitForNames(['Sponsor']);
    await user.click(screen.getByRole('button', { name: 'Collab / Peer' }));
    await waitForNames(['Partner']);
    // Even if the list itself still holds contacts of another track.
    api.intercept(/contacts$/, () =>
      Response.json({ items: [sponsor, partner], nextCursor: null, tags: [] }),
    );
    await user.click(screen.getByRole('button', { name: 'Brand Deal' }));
    await waitForNames(['Sponsor']);
  });

  it('moves a contact to another stage and keeps the keyboard there', async () => {
    const { api, user } = await openBoard();
    await user.selectOptions(screen.getByLabelText('Move stage: Buyer'), 'Warm lead');
    await waitFor(() =>
      expect(stage('Warm lead').getByRole('article', { name: 'Buyer' })).toBeInTheDocument(),
    );
    expect(stage('Asked').queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Move stage: Buyer')).toHaveFocus();
    expect(api.requests.find(({ method }) => method === 'PATCH')?.body).toEqual({
      pipelineStage: 'warm_lead',
    });
  });

  it('leaves the contact where it was when the move fails', async () => {
    const { api, user } = await openBoard();
    api.intercept(new RegExp(buyer.id), () => apiError(400, 'VALIDATION_FAILED', 'No.'));
    await user.selectOptions(screen.getByLabelText('Move stage: Buyer'), 'Customer');
    expect(await stage('Asked').findByRole('alert')).toHaveTextContent("Couldn't move them. No.");
    expect(screen.getByLabelText('Move stage: Buyer')).toHaveValue('asked');
  });

  it('loads everyone in a track, however many there are', async () => {
    const many = Array.from({ length: 130 }, (_, index) =>
      makeContact(`Lead ${index}`, { pipelineTrack: 'lead', pipelineStage: 'asked' }),
    );
    const api = installFakeApi({ accounts, posts, contacts: many });
    const user = renderScreen();
    await user.click(screen.getByRole('button', { name: 'Pipeline' }));
    await waitFor(() => expect(names()).toHaveLength(130));
    expect(api.to(/contacts$/).filter(({ url }) => url.searchParams.has('pipelineTrack'))).toHaveLength(2);
  });

  it('opens a contact, and moves them from there', async () => {
    const { user } = await openBoard();
    await user.click(screen.getByRole('button', { name: 'Buyer' }));
    const drawer = await dialog('Buyer');
    await user.selectOptions(await drawer.findByLabelText('Move stage: Buyer'), 'Customer');
    await waitFor(() => expect(drawer.getByLabelText('Move stage: Buyer')).toHaveValue('customer'));
  });

  it('offers the stages of the chosen pipeline in the form', async () => {
    const { api, user } = await openBoard();
    await user.click(screen.getByRole('button', { name: 'New contact' }));
    const form = await dialog('New contact');
    expect(form.queryByLabelText('Stage')).not.toBeInTheDocument();
    await user.type(form.getByLabelText('Display name'), 'Peer');
    await user.selectOptions(form.getByLabelText('Pipeline'), 'Brand Deal');
    await user.selectOptions(form.getByLabelText('Stage'), 'Negotiating');
    // Another pipeline starts at its own first stage.
    await user.selectOptions(form.getByLabelText('Pipeline'), 'Collab / Peer');
    expect(form.getByLabelText('Stage')).toHaveDisplayValue('Peer');
    await user.selectOptions(form.getByLabelText('Stage'), 'Scheduled');
    await user.click(form.getByRole('button', { name: 'Save contact' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.requests.find(({ method }) => method === 'POST')?.body).toMatchObject({
      pipelineTrack: 'collab',
      pipelineStage: 'scheduled',
    });
  });
});

it.each([
  ['/', 'Feed'],
  ['/contacts', 'Contacts'],
  ['/briefings', 'Briefings'],
])('marks the current page in the navigation at %s', (pathname, current) => {
  path.current = pathname;
  render(<SiteNav />);
  expect(screen.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([
    '/',
    '/contacts',
    '/briefings',
  ]);
  expect(screen.getByRole('link', { current: 'page' })).toHaveTextContent(current);
});
