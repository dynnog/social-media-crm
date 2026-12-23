import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DesktopNotifier } from '../src/components/desktop-notifier';
import { ManualReply } from '../src/components/reply-forms';
import { SiteNav } from '../src/components/site-nav';
import {
  isSocialUrl,
  isTauriDesktop,
  openExternalOrSocialWebview,
  sendDesktopNotification,
  setNotificationsEnabled,
  SOCIAL_HOSTS,
} from '../src/lib/desktop-bridge';
import { installFakeApi, makeAccount, makeBriefing, makeComment, makeContact, makePost } from './fake-api';

vi.mock('next/navigation', () => ({ usePathname: () => '/' }));

const account = makeAccount('instagram', 'insta');
const watched = {
  ...makePost(account, 'watched', 'watchlist'),
  externalUrl: 'https://www.instagram.com/p/abc/',
};
const xWatched = makePost(makeAccount('x', 'xmain'), '123', 'watchlist');

const invoke = vi.fn<(command: string, args: unknown) => Promise<unknown>>();
const openTab = vi.fn();
/** What the notification plugin was asked to show. */
const shown = vi.fn<(title: string, body: string) => void>();

/** What Tauri and its notification plugin add to every page in the desktop app. */
function startDesktop(permission = 'granted') {
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
  vi.stubGlobal(
    'Notification',
    class {
      static permission = permission;
      static requestPermission = vi.fn(() => Promise.resolve('denied'));
      constructor(title: string, { body }: { body: string }) {
        shown(title, body);
      }
    },
  );
}

beforeEach(() => {
  invoke.mockReset().mockResolvedValue(null);
  openTab.mockReset();
  shown.mockReset();
  vi.stubGlobal('open', openTab);
  vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

const renderReply = (post = watched, draft = '') =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ManualReply post={post} draft={draft} onDraftChange={() => {}} />
    </QueryClientProvider>,
  );

describe('which links are social', () => {
  it('uses the same list as the desktop app', () => {
    const rust = readFileSync('../desktop/src-tauri/src/social_webview.rs', 'utf8');
    const list = /SOCIAL_HOSTS: &\[&str\] = &\[([^\]]+)\]/.exec(rust)?.[1] ?? '';
    expect([...list.matchAll(/"([^"]+)"/g)].map((match) => match[1])).toEqual([...SOCIAL_HOSTS]);
  });

  it.each([
    'https://www.instagram.com/p/abc/',
    'https://x.com/intent/tweet?in_reply_to=123&text=hi',
    'https://WWW.LinkedIn.com:443/in/someone',
  ])('accepts %s', (url) => expect(isSocialUrl(url)).toBe(true));

  it.each([
    '',
    'http://instagram.com',
    'javascript:alert(1)',
    'https://instagram.com.evil.com',
    'https://evil@instagram.com',
    'https://instagram.com:8443',
    'https://example.com',
  ])('refuses %j', (url) => expect(isSocialUrl(url)).toBe(false));
});

describe('in a browser', () => {
  it('shows no desktop controls', () => {
    render(<SiteNav />);
    expect(isTauriDesktop()).toBe(false);
    expect(screen.getByRole('link', { name: 'Feed' })).toBeInTheDocument();
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('keeps ordinary links on posts to answer by hand', async () => {
    renderReply();
    const link = screen.getByRole('link');
    expect(link).toHaveAccessibleName('Open in Instagram');
    expect(link).toHaveAttribute('href', watched.externalUrl);
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.getByText(/signed in to Instagram in your browser/)).toBeInTheDocument();
    let wasPrevented = true;
    window.addEventListener('click', (event) => {
      wasPrevented = event.defaultPrevented;
      event.preventDefault();
    }, { once: true });
    await userEvent.click(link);
    expect(wasPrevented).toBe(false);
    expect(openTab).not.toHaveBeenCalled();
  });

  it('opens links in a new tab, and never asks to show notifications', async () => {
    await openExternalOrSocialWebview(watched.externalUrl);
    expect(openTab).toHaveBeenCalledWith(watched.externalUrl, '_blank', 'noopener,noreferrer');
    expect(await sendDesktopNotification({ title: 'a', body: 'b' })).toBe(false);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'file:///C:/x', 'not a link', ''])(
    'never opens %j',
    async (url) => {
      await openExternalOrSocialWebview(url);
      startDesktop();
      await openExternalOrSocialWebview(url);
      expect(openTab).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    },
  );

  it('does not even load what the notifier needs', async () => {
    const api = installFakeApi({ accounts: [], posts: [] });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <DesktopNotifier />
      </QueryClientProvider>,
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(api.to(/./)).toHaveLength(0);
  });
});

describe('in the desktop app', () => {
  beforeEach(() => startDesktop());

  it('renders on the server like in a browser, so that hydration matches', () => {
    expect(renderToString(<SiteNav />)).not.toContain('Notifications');
  });

  it('opens social networks beside the CRM', async () => {
    render(<SiteNav />);
    const bar = within(screen.getByRole('group', { name: 'Desktop companion' }));
    for (const [name, url] of [
      ['Instagram', 'https://www.instagram.com/'],
      ['X', 'https://x.com/'],
      ['Threads', 'https://www.threads.com/'],
      ['LinkedIn', 'https://www.linkedin.com/'],
    ] as const) {
      await userEvent.click(bar.getByRole('button', { name }));
      expect(invoke).toHaveBeenLastCalledWith('open_social_webview', { url, title: name }, undefined);
    }
    expect(openTab).not.toHaveBeenCalled();
  });

  it('opens a post there, with the draft for X, or in the browser instead', async () => {
    renderReply(xWatched, 'Nice & new');
    const url = 'https://x.com/intent/tweet?in_reply_to=123&text=Nice%20%26%20new';
    expect(screen.getByText(/signed in to X in the companion window/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('link', { name: 'Open in X' }));
    expect(invoke).toHaveBeenCalledExactlyOnceWith('open_social_webview', { url, title: 'X' }, undefined);
    expect(openTab).not.toHaveBeenCalled();

    // The desktop app sends new tabs to the browser.
    const other = screen.getByRole('link', { name: 'Use my browser' });
    expect(other).toHaveAttribute('href', url);
    expect(other).toHaveAttribute('target', '_blank');
  });

  it('never sends other sites to the companion', async () => {
    renderReply({ ...watched, externalUrl: 'https://example.com/post' });
    expect(screen.getAllByRole('link')).toHaveLength(1);
    await openExternalOrSocialWebview('https://example.com/post');
    expect(invoke).not.toHaveBeenCalled();
    expect(openTab).toHaveBeenCalledOnce();
  });

  it('falls back to the browser if the companion fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockRejectedValue('no window');
    await openExternalOrSocialWebview(watched.externalUrl);
    expect(openTab).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
  });

  it('sends a test notification, and remembers the switch', async () => {
    const { unmount } = render(<SiteNav />);
    const toggle = screen.getByRole('switch', { name: 'Desktop notifications' });
    expect(toggle).toBeChecked();
    await userEvent.click(screen.getByRole('button', { name: 'Test notification' }));
    expect(await screen.findByText('Sent')).toBeInTheDocument();
    expect(shown).toHaveBeenCalledOnce();

    await userEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    expect(screen.queryByRole('button', { name: 'Test notification' })).not.toBeInTheDocument();
    unmount();
    render(<SiteNav />);
    expect(screen.getByRole('switch')).not.toBeChecked();
    await userEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('switch')).toBeChecked();
  });

  it.each(['full', 'turned off'])('keeps the switch working while storage is %s', async (problem) => {
    const refuse = () => {
      throw new DOMException('No storage', 'SecurityError');
    };
    if (problem === 'full') {
      vi.stubGlobal('localStorage', { getItem: () => null, setItem: refuse, removeItem: refuse });
      vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: refuse, removeItem: refuse });
    } else {
      // Even using it fails then.
      for (const name of ['localStorage', 'sessionStorage']) {
        vi.stubGlobal(name, undefined);
      }
    }
    try {
      render(<SiteNav />);
      const toggle = screen.getByRole('switch');
      expect(toggle).toBeChecked();
      await userEvent.click(toggle);
      expect(toggle).not.toBeChecked();
      await userEvent.click(toggle);
      expect(toggle).toBeChecked();
    } finally {
      vi.unstubAllGlobals();
      setNotificationsEnabled(true);
    }
  });

  it('says so if notifications are not allowed', async () => {
    startDesktop('denied');
    render(<SiteNav />);
    await userEvent.click(screen.getByRole('button', { name: 'Test notification' }));
    expect(await screen.findByText("Couldn't send it")).toBeInTheDocument();
    expect(shown).not.toHaveBeenCalled();
  });
});

describe('the notifier', () => {
  const DUE = '2026-01-10T09:00:00.000Z';
  const own = ['one', 'two', 'three'].map((key) => makePost(account, key, 'owned'));
  const maya = makeContact('Maya', { nextFollowUpAt: DUE });
  const leo = makeContact('Leo', { nextFollowUpAt: DUE });

  let queryClient: QueryClient;
  /** What the API answers from now on: posts that need a reply, due contacts and briefings. */
  function serve(waiting: number, contacts = [maya], briefings = ['first']) {
    return installFakeApi({
      accounts: [account],
      posts: own,
      comments: own.slice(0, waiting).map((post) => makeComment(post, 'c')),
      contacts,
      briefings: briefings.map((key) => makeBriefing(key)),
    });
  }
  function open() {
    queryClient = new QueryClient();
    return render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <DesktopNotifier />
        </QueryClientProvider>
      </StrictMode>,
    );
  }
  const loaded = () =>
    waitFor(() => {
      const states = queryClient.getQueryCache().getAll().map(({ state }) => state);
      expect(states.map(({ status }) => status)).toEqual(['success', 'success', 'success']);
      expect(states.every(({ fetchStatus }) => fetchStatus === 'idle')).toBe(true);
    });
  const reload = () => act(() => queryClient.invalidateQueries());
  /** Lets a notification that should not be there arrive. */
  const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

  beforeEach(() => startDesktop());

  it('says nothing about what was already there, and nothing twice', async () => {
    serve(2);
    open();
    await loaded();
    await reload();
    await reload();
    await settle();
    expect(shown).not.toHaveBeenCalled();
  });

  it('announces each new thing once, also after the page was loaded again', async () => {
    serve(1);
    const { unmount } = open();
    await loaded();

    serve(2, [maya, leo], ['second', 'first']);
    await reload();
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(3));
    expect(shown).toHaveBeenCalledWith('New comments', '2 posts need a reply.');
    expect(shown).toHaveBeenCalledWith('Follow-up due', 'Leo');
    expect(shown).toHaveBeenCalledWith('New briefing', expect.any(String));

    await reload();
    unmount();
    open();
    await loaded();
    await settle();
    expect(shown).toHaveBeenCalledTimes(3);
  });

  it('counts from the latest number, not from the highest', async () => {
    serve(3);
    open();
    await loaded();
    serve(0);
    await reload();
    await settle();
    expect(shown).not.toHaveBeenCalled();
    serve(1);
    await reload();
    await waitFor(() => expect(shown).toHaveBeenCalledWith('New comments', '1 post needs a reply.'));
  });

  it('announces the next follow-up with the same contact, and the first briefing', async () => {
    serve(0, [maya], []);
    open();
    await loaded();
    serve(0, [{ ...maya, nextFollowUpAt: '2026-01-12T09:00:00.000Z' }], ['first']);
    await reload();
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(2));
    expect(shown).toHaveBeenCalledWith('Follow-up due', 'Maya');
  });

  it('stops when turned off, and is not late when turned on again', async () => {
    serve(1);
    open();
    render(<SiteNav />);
    await loaded();
    await userEvent.click(screen.getByRole('switch'));

    const api = serve(3, [maya, leo], ['second']);
    await reload();
    await settle();
    expect(api.to(/./)).toHaveLength(0);

    await userEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(api.to(/./).length).toBeGreaterThanOrEqual(3));
    await loaded();
    await settle();
    expect(shown).not.toHaveBeenCalled();
  });

  it('still announces each thing once if nothing can be stored', async () => {
    const setItem = vi.fn(() => {
      throw new DOMException('Full', 'QuotaExceededError');
    });
    vi.stubGlobal('sessionStorage', { getItem: () => null, setItem, removeItem: setItem, clear() {} });
    serve(1);
    open();
    await loaded();
    serve(2);
    await reload();
    await waitFor(() => expect(shown).toHaveBeenCalledTimes(1));
    await reload();
    await settle();
    expect(shown).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalled();
  });

  it('survives damaged storage', async () => {
    sessionStorage.setItem('desktop-notifications-seen', '{"followUps":7');
    serve(1);
    open();
    await loaded();
    await settle();
    expect(shown).not.toHaveBeenCalled();
  });
});
