import { screen, waitFor } from '@testing-library/react-native';
import { setStringAsync } from 'expo-clipboard';
import { Linking } from 'react-native';
import { apiError, type installFakeApi } from './fake-api';
import { button, instagram, maya, openApp, openComments, owned, question, watched } from './open-app';

describe('feed', () => {
  it('asks for exactly what the filters say', async () => {
    const { api, user } = await openApp();
    await screen.findByText('Body of ig_owned');
    const last = () => api.to(/\/api\/feed$/).at(-1)?.params;
    expect(last()).toEqual({ limit: '10' });

    await user.press(await button('Last 3 days'));
    await waitFor(() => expect(last()).toEqual({ sinceDays: '3', limit: '10' }));
    await user.press(await button('Needs reply 1'));
    await waitFor(() => expect(last()).toEqual({ needsReply: 'true', sinceDays: '3', limit: '10' }));
    await user.press(await button('Instagram'));
    await waitFor(() =>
      expect(last()).toEqual({ platform: 'instagram', needsReply: 'true', sinceDays: '3', limit: '10' }),
    );
    // Nothing on the watchlist can need a reply.
    await user.press(await button('Watchlist'));
    await waitFor(() =>
      expect(last()).toEqual({
        platform: 'instagram',
        feedSourceType: 'watchlist',
        sinceDays: '3',
        limit: '10',
      }),
    );
    expect(await screen.findByText('Body of ig_watched')).toBeOnTheScreen();
    expect(screen.queryByText('Body of ig_owned')).not.toBeOnTheScreen();
  });

  it('marks a post as handled', async () => {
    const { api, user } = await openApp();
    await user.press(await button('Mark handled'));
    await waitFor(() => expect(api.to(/triage$/)).toHaveLength(1));
    expect(api.to(/triage$/)[0]?.path).toBe(`/api/posts/${owned.id}/triage`);
  });

  it('says what is wrong, and tries again', async () => {
    const { api, user } = await openApp('/', { posts: [] });
    expect(await screen.findByText('No posts yet')).toBeOnTheScreen();
    const restore = api.intercept(/feed$/, () => apiError(401, 'TOKEN_REQUIRED', 'Needs the token.'));
    await user.press(await button('Last 3 days'));
    expect(await screen.findByText('Needs the token.')).toBeOnTheScreen();
    restore();
    await user.press(await button('Try again'));
    expect(await screen.findByText('No posts match these filters')).toBeOnTheScreen();
  });
});

describe('comments that can be answered here', () => {
  const box = () => screen.getByLabelText('Reply as @insta.main on Instagram');
  const keys = (api: ReturnType<typeof installFakeApi>) =>
    api.to(/replies$/).map(({ headers }) => headers.get('idempotency-key'));

  it('are answered one by one, or the post is', async () => {
    const { api, user } = await openApp();
    await openComments(user, 'Body of ig_owned');
    await user.press(await button('Reply to A Fan'));
    expect(screen.getByText('@fan')).toBeOnTheScreen();
    await user.type(box(), 'Thanks!');
    await user.press(await button('Send reply'));
    expect(await screen.findByText('Reply sent')).toBeOnTheScreen();
    expect(await screen.findByText('Thanks!')).toBeOnTheScreen();
    expect(box()).toHaveProp('value', '');

    await user.press(await button('Reply to A Fan'));
    await user.press(await button('Cancel, and reply to the post instead'));
    await user.type(box(), 'For everyone');
    await user.press(await button('Send reply'));
    await waitFor(() => expect(api.to(/replies$/)).toHaveLength(2));
    expect(api.to(/replies$/).map(({ body }) => body)).toEqual([
      { connectedAccountId: instagram.id, parentCommentId: question.id, body: 'Thanks!' },
      { connectedAccountId: instagram.id, parentCommentId: null, body: 'For everyone' },
    ]);
    expect(keys(api)[0]).toMatch(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-/);
    expect(keys(api)[1]).not.toBe(keys(api)[0]);
    expect(screen.queryByRole('button', { name: /^Open in/ })).not.toBeOnTheScreen();
  });

  it('never repeat a reply by themselves when nobody knows whether it was posted', async () => {
    const { api, user } = await openApp();
    await openComments(user, 'Body of ig_owned');
    const restore = api.intercept(/replies$/, () => apiError(409, 'REPLY_OUTCOME_UNKNOWN', 'Unclear'));
    await user.type(box(), 'Hello');
    await user.press(await button('Send reply'));
    const warning = /Reply may have already been sent — refresh before retrying/;
    expect(await screen.findByText(warning)).toBeOnTheScreen();
    // An edit would make it another reply, next to one that may be there.
    expect(box()).toHaveProp('editable', false);
    expect(screen.queryByRole('button', { name: 'Send reply' })).not.toBeOnTheScreen();
    await user.press(screen.getByRole('button', { name: 'Reply to A Fan' }));
    expect(screen.queryByText('@fan')).not.toBeOnTheScreen();

    const loaded = api.to(/comments$/).length;
    await user.press(await button('Refresh comments'));
    await waitFor(() => expect(api.to(/comments$/)).toHaveLength(loaded + 1));
    // It is still in doubt after closing and coming back.
    await user.press(await button('Close'));
    await openComments(user, 'Body of ig_owned');
    expect(await screen.findByText(warning)).toBeOnTheScreen();
    expect(keys(api)).toHaveLength(1);

    restore();
    await user.press(await button("It isn't there, send again"));
    expect(await screen.findByText('Reply sent')).toBeOnTheScreen();
    expect(keys(api)).toHaveLength(2);
    expect(keys(api)[1]).not.toBe(keys(api)[0]);
  });

  it('retry with the same key when our own API did not answer', async () => {
    const { api, user } = await openApp();
    await openComments(user, 'Body of ig_owned');
    const restore = api.intercept(/replies$/, () => Promise.reject(new TypeError('Network')));
    await user.type(box(), 'Hello');
    await user.press(await button('Send reply'));
    expect(await screen.findByText(/won't be posted twice/)).toBeOnTheScreen();
    expect(box()).toHaveProp('editable', false);
    restore();
    await user.press(await button('Send again'));
    expect(await screen.findByText('Reply sent')).toBeOnTheScreen();
    expect(keys(api)).toHaveLength(2);
    expect(keys(api)[1]).toBe(keys(api)[0]);
  });

  it('keep the text after a refusal, which means that nothing was posted', async () => {
    const { api, user } = await openApp();
    await openComments(user, 'Body of ig_owned');
    api.intercept(/replies$/, () => apiError(429, 'RATE_LIMITED', 'Slow down.'));
    await user.type(box(), 'Hello');
    await user.press(await button('Send reply'));
    expect(await screen.findByText("Your reply wasn't sent. Slow down.")).toBeOnTheScreen();
    expect(box()).toHaveProp('editable', true);
    expect(box()).toHaveProp('value', 'Hello');
  });

  it('save who wrote one as a contact', async () => {
    const { api, user } = await openApp();
    await openComments(user, 'Body of ig_owned');
    await user.press(await button('Save to CRM: A Fan'));
    await user.press(await button('Save contact'));
    await waitFor(() => expect(api.to(/contacts$/).some(({ method }) => method === 'POST')).toBe(true));
    expect(api.to(/contacts$/).find(({ method }) => method === 'POST')?.body).toMatchObject({
      displayName: 'A Fan',
      handles: [{ platform: 'instagram', handle: 'fan' }],
      pipelineTrack: null,
      nextFollowUpAt: null,
    });
    expect(await button('Contact: A Fan')).toBeOnTheScreen();
  });
});

describe('posts that can only be answered elsewhere', () => {
  let openURL: jest.SpyInstance;
  beforeEach(() => {
    openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  });

  it('go to X with the draft, and ask about it afterwards', async () => {
    const { api, user, leaveAndReturn } = await openApp();
    await openComments(user, 'Body of 777');
    expect(screen.queryByRole('button', { name: 'Send reply' })).not.toBeOnTheScreen();
    await user.type(screen.getByLabelText('Draft'), 'Nice & true?');
    await user.press(await button('Copy draft'));
    expect(setStringAsync).toHaveBeenCalledWith('Nice & true?');
    expect(await screen.findByText('Copied')).toBeOnTheScreen();

    await leaveAndReturn();
    expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen();
    await user.press(await button('Open in X'));
    expect(openURL).toHaveBeenCalledWith(
      'https://x.com/intent/tweet?in_reply_to=777&text=Nice%20%26%20true%3F',
    );
    expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen();
    await leaveAndReturn();
    // Once, on top of the open sheet, and not also below it.
    expect(screen.getAllByText('Mark as interacted?')).toHaveLength(1);
    expect(screen.getByText('Did you reply to Maya on X?')).toBeOnTheScreen();

    await user.press(await button('Yes, mark it'));
    await waitFor(() => expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen());
    expect(api.to(/interactions$/).map(({ path }) => path)).toEqual([
      `/api/contacts/${maya.id}/interactions`,
    ]);
    await leaveAndReturn();
    expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen();
    expect(api.to(/replies$/)).toHaveLength(0);
  });

  it('are marked as handled if the author is no contact', async () => {
    const { api, user, leaveAndReturn } = await openApp();
    await openComments(user, 'Body of ig_watched');
    await user.press(await button('Open in Instagram'));
    expect(openURL).toHaveBeenCalledWith('https://www.instagram.com/p/ig_watched');
    await leaveAndReturn();
    await user.press(await button('Yes, mark it'));
    await waitFor(() => expect(api.to(/triage$/)).toHaveLength(1));
    expect(api.to(/interactions$/)).toHaveLength(0);
  });

  it('are left alone if the user says no', async () => {
    const { api, user, leaveAndReturn } = await openApp();
    await openComments(user, 'Body of 777');
    await user.press(await button('Open in X'));
    await leaveAndReturn();
    await user.press(await button('No, dismiss'));
    expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen();
    expect(api.to(/interactions$|triage$/)).toHaveLength(0);
  });

  it('are not opened if the address is not one of a social network', async () => {
    const strange = { ...watched, externalUrl: 'https://evil.example/p/1' };
    const { user, leaveAndReturn } = await openApp('/', { posts: [strange] });
    await openComments(user, 'Body of ig_watched');
    await user.press(await button('Open in Instagram'));
    expect(await screen.findByText("This link can't be opened on this phone.")).toBeOnTheScreen();
    expect(openURL).not.toHaveBeenCalled();
    await leaveAndReturn();
    expect(screen.queryByText('Mark as interacted?')).not.toBeOnTheScreen();
  });
});
