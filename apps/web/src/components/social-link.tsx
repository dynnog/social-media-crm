import type { ReactNode } from 'react';
import { isSocialUrl, openExternalOrSocialWebview, useIsDesktop } from '../lib/desktop-bridge';

/** Opens a social network in the desktop app's companion window, or else in a new tab. */
export function SocialLink(props: {
  url: string;
  /** For the companion window. */
  title: string;
  className?: string;
  children: ReactNode;
}) {
  const opensInCompanion = useIsDesktop() && isSocialUrl(props.url);
  return (
    <a
      href={props.url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(event) => {
        if (!opensInCompanion) return;
        event.preventDefault();
        void openExternalOrSocialWebview(props.url, props.title);
      }}
      className={props.className}
    >
      {props.children}
    </a>
  );
}
