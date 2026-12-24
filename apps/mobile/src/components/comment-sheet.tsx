import {
  PLATFORM_LABELS,
  UNKNOWN_HANDLE,
  type ConnectedAccount,
  type FeedPost,
  type ThreadComment,
} from '@social-crm/core/client';
import { useRef, useState } from 'react';
import { FlatList, View, type TextInputInstance } from 'react-native';
import { formatTime } from '../lib/labels';
import { createDraft, useComments, useReply, type Draft } from '../lib/queries';
import { useColors } from '../lib/theme';
import { ContactBadge, NeedsReply } from './badges';
import { contactFrom, ContactSheet, NewContactSheet } from './contact-detail-modal';
import { DeepLinkReply } from './deep-link-reply';
import { InlineReply } from './inline-reply';
import { PlatformLabel } from './platform-label';
import { Sheet } from './sheet';
import { Button, ErrorState, Loading, Row, styles, Txt } from './ui';

function Comment({
  comment,
  parent,
  onReply,
  onSaveAuthor,
  onOpenContact,
}: {
  comment: ThreadComment;
  parent: ThreadComment | undefined;
  /** Left out where replies cannot be sent from here. */
  onReply: (() => void) | undefined;
  onSaveAuthor: () => void;
  onOpenContact: (contactId: string) => void;
}) {
  const colors = useColors();
  const { contact, isOwn } = comment;
  return (
    <View
      style={[
        styles.card,
        isOwn
          ? { marginLeft: 24, borderColor: colors.accent, backgroundColor: colors.own }
          : { borderColor: colors.line, backgroundColor: colors.surface },
      ]}
    >
      <Row>
        <Txt bold>{comment.authorDisplayName}</Txt>
        <Txt size="small" tone="muted">
          @{comment.authorHandle} · {formatTime(comment.publishedAt)}
        </Txt>
        {isOwn && (
          <Txt size="small" bold tone="accent">
            You
          </Txt>
        )}
      </Row>
      {!isOwn && contact && (
        <ContactBadge contact={contact} onOpen={() => onOpenContact(contact.id)} />
      )}
      {parent && (
        <Txt size="small" tone="muted">
          Replying to {parent.isOwn ? 'you' : `@${parent.authorHandle}`}
        </Txt>
      )}
      <Txt selectable>{comment.body}</Txt>
      {!isOwn && (
        <Row style={{ gap: 20 }}>
          {onReply && (
            <Button
              label="Reply"
              spokenLabel={`Reply to ${comment.authorDisplayName}`}
              variant="text"
              onPress={onReply}
            />
          )}
          {!contact && comment.authorHandle !== UNKNOWN_HANDLE && (
            <Button
              label="+ Save"
              spokenLabel={`Save to CRM: ${comment.authorDisplayName}`}
              variant="text"
              onPress={onSaveAuthor}
            />
          )}
        </Row>
      )}
    </View>
  );
}

/** A post's comments, and the way to answer them that its platform allows. */
export function CommentSheet({
  post,
  account,
  draft,
  onDraftChange,
  onClose,
}: {
  post: FeedPost;
  /** The one that replies are sent from. */
  account: ConnectedAccount | undefined;
  draft: Draft;
  onDraftChange: (draft: Draft) => void;
  onClose: () => void;
}) {
  const thread = useComments(post.id);
  const reply = useReply(post, { onSent: () => onDraftChange(createDraft('')), onDoubt: onDraftChange });
  const input = useRef<TextInputInstance>(null);
  const [authorToSave, setAuthorToSave] = useState<ThreadComment | null>(null);
  const [contactId, setContactId] = useState<string | null>(null);

  const comments = thread.data?.pages.flatMap((page) => page.items) ?? [];
  const unansweredCount = thread.data?.pages.at(-1)?.unansweredCount ?? 0;
  const isInline = post.replyCapability === 'inline_api';

  const changeDraft = (next: Draft) => {
    // What it says about the last reply does not apply to this one.
    if (!reply.isIdle && !reply.isPending) reply.reset();
    onDraftChange(next);
  };
  const replyTo = (comment: ThreadComment) => {
    // Not while a reply is being sent, or while nobody knows whether it was.
    if (reply.isPending || draft.doubt) return;
    changeDraft(createDraft(draft.text, comment));
    input.current?.focus();
  };

  return (
    <Sheet
      title="Comments"
      scrolls={false}
      onClose={onClose}
      header={
        <>
          <PlatformLabel platform={post.platform} />
          <Txt size="small" tone="muted" numberOfLines={2}>
            {post.authorDisplayName}: {post.body}
          </Txt>
          {unansweredCount > 0 && <NeedsReply postId={post.id} count={unansweredCount} />}
        </>
      }
      footer={
        isInline ? (
          <InlineReply
            post={post}
            account={account}
            draft={draft}
            reply={reply}
            inputRef={input}
            onRefresh={() => void thread.refetch()}
            onDraftChange={changeDraft}
          />
        ) : (
          <DeepLinkReply
            post={post}
            draft={draft.text}
            onDraftChange={(text) => onDraftChange(createDraft(text))}
          />
        )
      }
    >
      <FlatList
        data={comments}
        keyExtractor={(comment) => comment.id}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshing={thread.isRefetching}
        onRefresh={() => void thread.refetch()}
        renderItem={({ item }) => (
          <Comment
            comment={item}
            parent={comments.find((other) => other.id === item.parentCommentId)}
            onReply={isInline && account ? () => replyTo(item) : undefined}
            onSaveAuthor={() => setAuthorToSave(item)}
            onOpenContact={setContactId}
          />
        )}
        ListEmptyComponent={
          thread.isError ? (
            <ErrorState
              title="Couldn't load comments"
              error={thread.error}
              onRetry={() => void thread.refetch()}
            />
          ) : thread.isPending ? (
            <Loading label="Loading comments" />
          ) : (
            <Txt tone="muted">
              {isInline || post.platform === 'x'
                ? 'No comments yet.'
                : `${PLATFORM_LABELS[post.platform]} doesn't share the comments on posts from accounts you watch.`}
            </Txt>
          )
        }
        ListFooterComponent={
          thread.hasNextPage ? (
            <Button
              label={thread.isFetchNextPageError ? "Couldn't load more. Try again" : 'Show more comments'}
              disabled={thread.isFetchingNextPage}
              onPress={() => void thread.fetchNextPage()}
            />
          ) : undefined
        }
      />
      {/* Inside this sheet, because iOS only opens another one from the topmost. */}
      {authorToSave && (
        <NewContactSheet initial={contactFrom(authorToSave)} onClose={() => setAuthorToSave(null)} />
      )}
      {contactId && <ContactSheet contactId={contactId} onClose={() => setContactId(null)} />}
    </Sheet>
  );
}
