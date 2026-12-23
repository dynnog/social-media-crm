import { FeedScreen } from '../components/feed-screen';

/** `/?contact=<id>` shows only that contact's posts, and `/?needsReply=true` what needs a reply. */
export default async function HomePage({ searchParams }: PageProps<'/'>) {
  const { contact, needsReply } = await searchParams;
  const contactId = typeof contact === 'string' ? contact : null;
  const isTriaging = needsReply === 'true' || null;
  return (
    <FeedScreen
      key={`${contactId}:${isTriaging}`}
      contactId={contactId}
      needsReply={isTriaging}
    />
  );
}
