import { screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { button, flip, maya, openApp } from './open-app';

describe('contacts', () => {
  it('are found, filtered and put into the feed', async () => {
    const { api, user } = await openApp('/contacts');
    const toggle = await screen.findByLabelText('Show in feed: Maya');
    expect(toggle).toHaveProp('value', false);
    await flip(toggle, true);
    await waitFor(() =>
      expect(api.to(/feed-selection$/).at(-1)?.body).toEqual({ includeIds: [maya.id], excludeIds: [] }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText('Show in feed: Maya')).toHaveProp('value', true),
    );
    await flip(screen.getByLabelText('Show in feed: Maya'), false);
    await waitFor(() =>
      expect(api.to(/feed-selection$/).at(-1)?.body).toEqual({ includeIds: [], excludeIds: [maya.id] }),
    );

    await user.press(await button('Follow-up due'));
    await waitFor(() => expect(screen.queryByText('Maya')).not.toBeOnTheScreen());
    expect(screen.getByText('Leo')).toBeOnTheScreen();
    expect(api.to(/contacts$/).at(-1)?.params).toEqual({ followUpDue: 'true', limit: '25' });
    await user.press(await button('Follow-up due'));
    await user.type(screen.getByLabelText('Search contacts'), 'may');
    await waitFor(() => expect(api.to(/contacts$/).at(-1)?.params['q']).toBe('may'));
  });

  it('complete a follow-up', async () => {
    const { api, user } = await openApp('/contacts');
    await user.press(await button('Open contact: Leo'));
    expect(await screen.findByText('Send the photos')).toBeOnTheScreen();
    await user.press(await button('Complete follow-up'));
    expect(await screen.findByText('Follow-up completed.')).toBeOnTheScreen();
    expect(api.to(/follow-up\/complete$/)).toHaveLength(1);
  });

  it('open a LinkedIn profile, and ask about it afterwards', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const { user, leaveAndReturn } = await openApp('/contacts');
    await user.press(await button('Open contact: Maya'));
    await user.press(await button('Open maya-okafor on LinkedIn'));
    expect(openURL).toHaveBeenCalledWith('https://www.linkedin.com/in/maya-okafor/');
    await leaveAndReturn();
    expect(screen.getByText('Did you reply to Maya on LinkedIn?')).toBeOnTheScreen();
  });

  it('are edited, but not with a handle or a date that cannot be', async () => {
    const { api, user } = await openApp('/contacts');
    await user.press(await button('Open contact: Maya'));
    await user.press(await button('Edit'));
    await user.clear(await screen.findByLabelText('Handle 1'));
    await user.type(screen.getByLabelText('Handle 1'), 'https://x.com/maya');
    await user.type(screen.getByLabelText('Follow-up date'), '2027-02-30');
    await user.press(await button('Save changes'));
    expect(screen.getByText(/Enter only the handle/)).toBeOnTheScreen();
    expect(screen.getByText(/Enter the date as/)).toBeOnTheScreen();
    expect(api.to(/contacts\/.+/).some(({ method }) => method === 'PATCH')).toBe(false);

    await user.clear(screen.getByLabelText('Handle 1'));
    await user.type(screen.getByLabelText('Handle 1'), 'maya');
    await user.clear(screen.getByLabelText('Follow-up date'));
    await user.type(screen.getByLabelText('Follow-up date'), '2027-02-01');
    await user.type(screen.getByLabelText('Follow-up time'), '10:30');
    await user.press(await button('Pipeline: Brand Deal'));
    await user.press(await button('Community / VIP'));
    await user.press(await button('Save changes'));
    await waitFor(() => expect(screen.queryByText('Edit contact')).not.toBeOnTheScreen());
    expect(api.to(/contacts\/.+/).find(({ method }) => method === 'PATCH')?.body).toMatchObject({
      displayName: 'Maya',
      handles: maya.handles,
      pipelineTrack: 'community',
      pipelineStage: 'active_member',
      nextFollowUpAt: new Date(2027, 1, 1, 10, 30).toISOString(),
      nextFollowUpNote: null,
    });
  });

  it('move through a pipeline', async () => {
    const { api, user } = await openApp('/contacts');
    await user.press(await button('Pipeline'));
    expect(await screen.findByText(/Nobody is in this pipeline yet/)).toBeOnTheScreen();
    await user.press(await button('Brand Deal'));
    expect(await button('Open contact: Maya')).toBeOnTheScreen();
    await user.press(await button('Target 0'));
    expect(await screen.findByText('Nobody is at this stage.')).toBeOnTheScreen();
    await user.press(await button('Pitched 1'));
    await user.press(await button('Move stage: Maya: Pitched'));
    await user.press(await button('Negotiating'));
    expect(await button('Negotiating 1')).toBeOnTheScreen();
    expect(api.to(/contacts\/.+/).find(({ method }) => method === 'PATCH')?.body).toEqual({
      pipelineStage: 'negotiating',
    });
  });
});
