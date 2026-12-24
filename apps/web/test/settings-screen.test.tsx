import { MCP_META_CONSENT_VERSION, MCP_META_DISCLOSURE } from '@social-crm/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Providers } from '../src/app/providers';
import { SettingsScreen } from '../src/components/settings/settings-screen';
import { apiError, installFakeApi, makeBilling, makeUsage } from './fake-api';

const assign = vi.fn();
beforeEach(() => {
  assign.mockClear();
  vi.spyOn(window.location, 'assign').mockImplementation(assign);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function open(options: Partial<Parameters<typeof installFakeApi>[0]> = {}, returnedFrom?: 'done' | 'mock') {
  const api = installFakeApi({ accounts: [], posts: [], ...options });
  render(
    <Providers>
      <SettingsScreen returnedFrom={returnedFrom ?? null} />
    </Providers>,
  );
  return { api, user: userEvent.setup({ writeToClipboard: false }) };
}

describe('the plan', () => {
  it('shows the trial, what is in it, and how much of it is used', async () => {
    open({
      billing: makeBilling(9),
      usage: makeUsage({
        connectedAccounts: { limit: 5, used: 2 },
        contacts: { limit: null, used: 41 },
        watchedContacts: { limit: 50, used: 12 },
        aiDrafts: { limit: 100, left: 70 },
      }),
    });
    expect(await screen.findByText('Creator trial, 9 days left')).toBeInTheDocument();
    expect(screen.getByText(/Your trial ends on .+ Everything you have stays/)).toBeInTheDocument();
    const included = within(screen.getByRole('list', { name: 'Included' }));
    expect(included.getByText('5 connected accounts')).toBeInTheDocument();
    expect(included.getByText('X is not included')).toBeInTheDocument();
    expect(await screen.findByText('2 of 5')).toBeInTheDocument();
    expect(screen.getByText('41')).toBeInTheDocument();
    expect(screen.getByText('12 of 50')).toBeInTheDocument();
    expect(included.getByText('Unlimited contacts')).toBeInTheDocument();
    // An add-on is only for those who already pay for a plan.
    expect(screen.getByRole('button', { name: 'Get Creator' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add X Pack' })).not.toBeInTheDocument();
    expect(screen.getByText('30 of 100')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Manage billing' })).not.toBeInTheDocument();
  });

  it('leads to the payment page for the chosen plan and interval', async () => {
    const { api, user } = open({ billing: makeBilling(0) });
    expect(await screen.findByText('Free plan')).toBeInTheDocument();
    const included = within(screen.getByRole('list', { name: 'Included' }));
    expect(included.getByText('Up to 25 contacts')).toBeInTheDocument();
    expect(screen.getByText('$24 a month')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Year' }));
    expect(screen.getByText('$49 a month, paid yearly')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Get Business' }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://checkout.stripe.com/c/1'));
    expect(api.to(/checkout/)[0]?.body).toEqual({
      plan: 'business',
      interval: 'year',
      successUrl: `${window.location.origin}/settings?billing=done`,
      cancelUrl: `${window.location.origin}/settings`,
    });
    // An add-on needs a plan to add it to.
    expect(screen.queryByRole('button', { name: 'Add X Pack' })).not.toBeInTheDocument();
  });

  it('sells no second plan, but add-ons and the way to manage it', async () => {
    const { api, user } = open({
      billing: makeBilling(0, [{ cancelsAt: '2026-08-01T00:00:00.000Z', addOns: { x_pack: 1, extra_whatsapp: 0 } }]),
    });
    expect(await screen.findByText('Creator plan, paid by the month')).toBeInTheDocument();
    expect(screen.getByText(/It ends on/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Get / })).not.toBeInTheDocument();
    expect(screen.getByText(/You have 1\./)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add X Pack' }));
    await waitFor(() => expect(api.to(/checkout/)[0]?.body).toMatchObject({ addOns: { x_pack: 1 } }));
    await user.click(screen.getByRole('button', { name: 'Manage billing' }));
    await waitFor(() => expect(api.to(/portal/)).toHaveLength(1));
    expect(assign).toHaveBeenCalledTimes(2);
  });

  it('says when a payment failed, and when Stripe is down', async () => {
    const { api, user } = open({ billing: makeBilling(0, [{ status: 'past_due' }]) });
    expect(await screen.findByRole('alert')).toHaveTextContent(/last payment did not work/);
    api.intercept(/portal/, () => apiError(503, 'BILLING_UNAVAILABLE', "Stripe can't be reached."));
    await user.click(screen.getByRole('button', { name: 'Manage billing' }));
    expect(await screen.findByText(/Couldn't open it\. Stripe can't be reached/)).toBeInTheDocument();
    expect(assign).not.toHaveBeenCalled();
  });

  it('looks for the payment after coming back, until it is there', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const data = { billing: makeBilling(5) };
    const { api } = open(data, 'done');
    expect(await screen.findByText(/as soon as the payment is confirmed/)).toBeInTheDocument();
    api.intercept(/billing\/status/, () => Response.json(makeBilling(5, [{}])));
    await vi.advanceTimersByTimeAsync(3_100);
    expect(await screen.findByText('Thank you! Your plan is active.')).toBeInTheDocument();
    const asked = api.to(/billing\/status/).length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(api.to(/billing\/status/)).toHaveLength(asked);
  });

  it('does not pretend that something was bought without Stripe', async () => {
    open({ billing: makeBilling(5) }, 'mock');
    expect(await screen.findByText(/nothing was bought or charged/)).toBeInTheDocument();
  });

  it('is nowhere to be seen on a personal installation', async () => {
    open();
    expect(await screen.findByRole('heading', { name: MCP_META_DISCLOSURE.title })).toBeInTheDocument();
    expect(screen.queryByText('Your plan')).not.toBeInTheDocument();
    expect(screen.queryByText('Access for AI agents')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Sign out' })).not.toBeInTheDocument();
  });
});

describe('tokens for agents', () => {
  it('shows a new one once, with a way to copy it', async () => {
    const { user } = open({ billing: makeBilling(9) });
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue();
    const create = await screen.findByRole('button', { name: 'Create token' });
    expect(create).toBeDisabled();
    await user.type(screen.getByLabelText('What is it for?'), ' Claude ');
    await user.click(create);
    expect(await screen.findByText('ucrm_mcp_abcdefgh')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy' }));
    expect(write).toHaveBeenCalledWith('ucrm_mcp_abcdefgh');
    expect(await screen.findByText('Copied')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Done' }));
    expect(screen.queryByText('ucrm_mcp_abcdefgh')).not.toBeInTheDocument();
    const list = within(await screen.findByRole('list', { name: 'Tokens' }));
    expect(list.getByText('Claude')).toBeInTheDocument();
    expect(list.getByText('ucrm_mcp_abcd…')).toBeInTheDocument();
  });

  it('asks before it revokes one, and says so if that failed', async () => {
    const { api, user } = open({ billing: makeBilling(9) });
    await user.type(await screen.findByLabelText('What is it for?'), 'Claude');
    await user.click(screen.getByRole('button', { name: 'Create token' }));
    await user.click(await screen.findByRole('button', { name: 'Done' }));
    await user.click(await screen.findByRole('button', { name: 'Revoke Claude' }));
    await user.click(screen.getByRole('button', { name: 'Keep it' }));
    expect(api.to(/tokens\//)).toEqual([]);

    const restore = api.intercept(/tokens\//, () => apiError(500, 'INTERNAL', 'Something went wrong.'));
    await user.click(screen.getByRole('button', { name: 'Revoke Claude' }));
    await user.click(screen.getByRole('button', { name: 'Revoke Claude' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/so it still works/);
    restore();
    await user.click(screen.getByRole('button', { name: 'Revoke Claude' }));
    await waitFor(() => expect(screen.queryByRole('list', { name: 'Tokens' })).not.toBeInTheDocument());
  });
});

describe('sharing data from Meta with agents', () => {
  it('shows everything the user agrees to before they do, and can be taken back', async () => {
    // Also on a personal installation, whose agents go to the same companies.
    const { api, user } = open();
    const agree = await screen.findByRole('button', { name: /^I agree/ });
    expect(screen.getByText('Not shared')).toBeInTheDocument();
    for (const text of [MCP_META_DISCLOSURE.summary, ...MCP_META_DISCLOSURE.details]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
    expect(api.to(/consent/).map(({ method }) => method)).toEqual(['GET']);
    await user.click(agree);
    expect(await screen.findByText(/^Shared since/)).toBeInTheDocument();
    expect(api.to(/consent/).at(-1)?.body).toEqual({ granted: true, version: MCP_META_CONSENT_VERSION });
    await user.click(screen.getByRole('button', { name: 'Stop sharing' }));
    expect(await screen.findByText('Not shared')).toBeInTheDocument();
    expect(api.to(/consent/).at(-1)?.body).toEqual({ granted: false });
  });

  it('never shows something as shared or not that it does not know', async () => {
    const api = installFakeApi({ accounts: [], posts: [] });
    api.intercept(/consent/, () => apiError(400, 'VALIDATION_FAILED', 'No.'));
    render(
      <Providers>
        <SettingsScreen />
      </Providers>,
    );
    expect(await screen.findByText("Couldn't load what you share with AI agents")).toBeInTheDocument();
    expect(screen.queryByText('Not shared')).not.toBeInTheDocument();
  });
});
