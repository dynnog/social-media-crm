import {
  MEDIA_LABELS,
  PLATFORM_LABELS,
  SOURCE_BADGES,
  UNKNOWN_HANDLE,
  type FeedPost,
} from '@social-crm/core/client';
import { memo, useState } from 'react';
import { Image } from 'react-native';
import { openSocialDeepLink } from '../lib/deep-links';
import { formatCount, formatTime } from '../lib/labels';
import { ContactBadge, NeedsReply } from './badges';
import { PlatformLabel } from './platform-label';
import { Badge, Button, Card, Row, Txt } from './ui';

function MediaPreview({ post }: { post: FeedPost }) {
  const [hasFailed, setHasFailed] = useState(false);
  const url = post.mediaUrls[0];
  // Videos have no picture here, only the address of the video.
  const isPicture = post.mediaType === 'image' || post.mediaType === 'carousel';
  if (hasFailed || !isPicture || !url?.startsWith('https://')) return null;
  return (
    <Image
      source={{ uri: url }}
      accessibilityLabel={`${MEDIA_LABELS[post.mediaType]} by ${post.authorDisplayName}`}
      resizeMode="cover"
      // The addresses that platforms give for pictures stop working after a while.
      onError={() => setHasFailed(true)}
      style={{ width: '100%', aspectRatio: 1.6, borderRadius: 8 }}
    />
  );
}

export const FeedCard = memo(function FeedCard({
  post,
  accountHandle,
  onOpenComments,
  onSaveAuthor,
  onOpenContact,
}: {
  post: FeedPost;
  /** Of the account whose feed it came from. */
  accountHandle: string | undefined;
  onOpenComments: (post: FeedPost) => void;
  onSaveAuthor: (post: FeedPost) => void;
  onOpenContact: (contactId: string) => void;
}) {
  const platform = PLATFORM_LABELS[post.platform];
  const { contact } = post;
  const metrics = (['likes', 'shares', 'views'] as const).flatMap((name) => {
    const value = post.metrics?.[name] ?? null;
    return value === null ? [] : [`${formatCount(value)} ${name}`];
  });
  const canSaveAuthor =
    !contact && post.feedSourceType !== 'owned' && post.authorHandle !== UNKNOWN_HANDLE;

  return (
    <Card>
      <Row style={{ justifyContent: 'space-between' }}>
        <PlatformLabel
          platform={post.platform}
          text={accountHandle ? `${platform} · @${accountHandle}` : platform}
        />
        <Badge label={SOURCE_BADGES[post.feedSourceType]} />
      </Row>
      <Row>
        <Txt bold>{post.authorDisplayName}</Txt>
        <Txt size="small" tone="muted">
          @{post.authorHandle} · {formatTime(post.publishedAt)}
        </Txt>
      </Row>
      {contact && <ContactBadge contact={contact} onOpen={() => onOpenContact(contact.id)} />}
      {post.title && <Txt bold>{post.title}</Txt>}
      {post.body !== '' && <Txt>{post.body}</Txt>}
      <MediaPreview post={post} />
      <Txt size="small" tone="muted">
        {[MEDIA_LABELS[post.mediaType], ...metrics].join(' · ')}
      </Txt>
      {post.unansweredCount > 0 && <NeedsReply postId={post.id} count={post.unansweredCount} />}
      <Row style={{ gap: 16 }}>
        <Button
          label={`Comments ${formatCount(post.commentCount)}`}
          spokenLabel={`Open comments, ${post.commentCount}`}
          onPress={() => onOpenComments(post)}
        />
        <Button
          label="View post"
          spokenLabel={`View on ${platform}`}
          variant="text"
          onPress={() => void openSocialDeepLink(post.externalUrl)}
        />
        {canSaveAuthor && (
          <Button
            label="+ Save"
            spokenLabel={`Save to CRM: ${post.authorDisplayName}`}
            variant="text"
            onPress={() => onSaveAuthor(post)}
          />
        )}
      </Row>
    </Card>
  );
});
