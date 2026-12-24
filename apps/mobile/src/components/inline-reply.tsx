import { PLATFORM_LABELS, type ConnectedAccount, type FeedPost } from '@social-crm/core/client';
import type { Ref } from 'react';
import { View, type TextInputInstance } from 'react-native';
import { openSocialDeepLink } from '../lib/deep-links';
import { createDraft, type Draft, type useReply } from '../lib/queries';
import { Button, Field, Notice, Row, styles, Txt } from './ui';

/** What to do about a reply that may or may not be public. Nothing happens by itself. */
function Doubt({
  post,
  draft,
  isPending,
  onRefresh,
  onSend,
  onDraftChange,
}: {
  post: FeedPost;
  draft: Draft;
  isPending: boolean;
  onRefresh: () => void;
  onSend: (draft: Draft) => void;
  onDraftChange: (draft: Draft) => void;
}) {
  const platform = PLATFORM_LABELS[post.platform];
  const discard = (
    <Button label="Discard draft" disabled={isPending} onPress={() => onDraftChange(createDraft(''))} />
  );
  if (draft.doubt === 'unconfirmed') {
    return (
      <Notice>
        <Txt tone="danger">
          Couldn't confirm your reply. Send it again to check: it won't be posted twice.
        </Txt>
        <Row>
          <Button label="Send again" variant="primary" disabled={isPending} onPress={() => onSend(draft)} />
          {discard}
        </Row>
      </Notice>
    );
  }
  return (
    <Notice>
      <Txt tone="danger">
        Reply may have already been sent — refresh before retrying. {platform} never confirmed it, so
        look at the post first.
      </Txt>
      <Row>
        <Button label="Refresh comments" variant="primary" onPress={onRefresh} />
        <Button label={`Check on ${platform}`} onPress={() => void openSocialDeepLink(post.externalUrl)} />
        <Button
          label="It isn't there, send again"
          disabled={isPending}
          // A new key makes it a new reply, which is what the user has just confirmed.
          onPress={() => onSend(createDraft(draft.text, draft.replyTo))}
        />
        {discard}
      </Row>
    </Notice>
  );
}

export function InlineReply({
  post,
  account,
  draft,
  reply,
  inputRef,
  onRefresh,
  onDraftChange,
}: {
  post: FeedPost;
  account: ConnectedAccount | undefined;
  draft: Draft;
  reply: ReturnType<typeof useReply>;
  inputRef: Ref<TextInputInstance>;
  onRefresh: () => void;
  onDraftChange: (draft: Draft) => void;
}) {
  const { replyTo } = draft;
  const platform = PLATFORM_LABELS[post.platform];
  // Never send without showing who it will be from.
  if (!account) {
    return (
      <Txt tone="muted">
        The {platform} account for this post is no longer connected, so you can't reply here.
      </Txt>
    );
  }

  const send = (next: Draft) => {
    if (reply.isPending) return;
    if (next !== draft) onDraftChange(next);
    reply.mutate(next);
  };
  const isLocked = reply.isPending || draft.doubt !== null;
  return (
    <>
      {draft.doubt && (
        <Doubt
          post={post}
          draft={draft}
          isPending={reply.isPending}
          onRefresh={onRefresh}
          onSend={send}
          onDraftChange={onDraftChange}
        />
      )}
      {reply.isError && !draft.doubt && (
        <Notice>
          <Txt tone="danger">Your reply wasn't sent. {reply.error.message}</Txt>
        </Notice>
      )}
      {replyTo && (
        <View style={styles.between}>
          <Txt style={styles.shrink} numberOfLines={1}>
            Replying to <Txt bold>@{replyTo.authorHandle}</Txt>
          </Txt>
          <Button
            label="Cancel"
            spokenLabel="Cancel, and reply to the post instead"
            variant="text"
            disabled={isLocked}
            onPress={() => onDraftChange(createDraft(draft.text))}
          />
        </View>
      )}
      <Field
        label={`Reply as @${account.handle} on ${platform}`}
        placeholder={`Reply as @${account.handle}`}
        inputRef={inputRef}
        multiline
        // Nothing typed while sending may get lost when it succeeds.
        editable={!isLocked}
        value={draft.text}
        onChangeText={(text) => onDraftChange(createDraft(text, replyTo))}
      />
      {!draft.doubt && (
        <View style={styles.between}>
          <Txt size="small" tone="muted" accessibilityLiveRegion="polite" style={styles.shrink}>
            {reply.isSuccess ? 'Reply sent' : ''}
          </Txt>
          <Button
            label={reply.isPending ? 'Sending…' : 'Send reply'}
            variant="primary"
            disabled={isLocked || draft.text.trim() === ''}
            onPress={() => send(draft)}
          />
        </View>
      )}
    </>
  );
}
