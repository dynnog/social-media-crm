import { PLATFORM_LABELS, type FeedPost } from '@social-crm/core/client';
import { setStringAsync } from 'expo-clipboard';
import { useState } from 'react';
import { manualReplyUrl } from '../lib/deep-links';
import { visitSocial } from '../lib/interaction-return';
import { Button, Field, Row, Txt } from './ui';

/** Copies a text. The status says how it went. */
export function useCopy() {
  const [status, setStatus] = useState('');
  const copy = async (text: string) => {
    const isCopied = await setStringAsync(text).catch(() => false);
    setStatus(isCopied ? 'Copied' : "Couldn't copy. Select the text and copy it yourself.");
  };
  return { status, copy, clearStatus: () => setStatus('') };
}

/** For posts that can only be answered on the platform itself. Nothing is sent from here. */
export function DeepLinkReply({
  post,
  draft,
  onDraftChange,
}: {
  post: FeedPost;
  draft: string;
  onDraftChange: (text: string) => void;
}) {
  const { status, copy, clearStatus } = useCopy();
  const [couldNotOpen, setCouldNotOpen] = useState(false);
  const platform = PLATFORM_LABELS[post.platform];

  const open = async () => {
    const isOpen = await visitSocial(manualReplyUrl(post, draft), {
      platform: post.platform,
      postId: post.id,
      name: post.authorDisplayName,
      contact: post.contact,
    });
    setCouldNotOpen(!isOpen);
  };

  return (
    <>
      <Txt size="small" tone="muted">
        {post.platform === 'x'
          ? 'X only accepts replies from apps when the author has mentioned or quoted you. Write a draft here and finish it on X.'
          : `${platform} doesn't let apps reply to these posts. Write a draft here, copy it and paste it on ${platform}.`}
      </Txt>
      <Field
        label="Draft"
        placeholder="Draft (optional)"
        multiline
        value={draft}
        onChangeText={(text) => {
          clearStatus();
          onDraftChange(text);
        }}
      />
      {status !== '' && (
        <Txt size="small" tone="muted" accessibilityLiveRegion="polite">
          {status}
        </Txt>
      )}
      {couldNotOpen && <Txt tone="danger">This link can't be opened on this phone.</Txt>}
      <Row style={{ justifyContent: 'flex-end' }}>
        <Button label="Copy draft" disabled={draft.trim() === ''} onPress={() => void copy(draft)} />
        <Button label={`Open in ${platform}`} variant="primary" onPress={() => void open()} />
      </Row>
    </>
  );
}
