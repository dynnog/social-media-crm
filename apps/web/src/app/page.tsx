import { FeedScreen } from '../components/feed-screen';

/** `/?contact=<id>` shows only that contact's posts. */
export default async function HomePage({ searchParams }: PageProps<'/'>) {
  const { contact } = await searchParams;
  const contactId = typeof contact === 'string' ? contact : null;
  return <FeedScreen key={contactId} contactId={contactId} />;
}
