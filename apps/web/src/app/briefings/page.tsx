import type { Metadata } from 'next';
import { BriefingsScreen } from '../../components/briefings/briefings-screen';

export const metadata: Metadata = { title: 'Briefings | Social CRM' };

/** `/briefings?repurpose=<post id>` opens the studio with that post. */
export default async function BriefingsPage({ searchParams }: PageProps<'/briefings'>) {
  const { repurpose } = await searchParams;
  const postId = typeof repurpose === 'string' ? repurpose : null;
  return <BriefingsScreen key={postId} postId={postId} />;
}
