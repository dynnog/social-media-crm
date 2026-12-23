import type { Metadata } from 'next';
import { ContactsScreen } from '../../components/contacts/contacts-screen';

export const metadata: Metadata = { title: 'Contacts | Social CRM' };

/** `/contacts?contact=<id>` opens that contact. */
export default async function ContactsPage({ searchParams }: PageProps<'/contacts'>) {
  const { contact } = await searchParams;
  const contactId = typeof contact === 'string' ? contact : null;
  return <ContactsScreen key={contactId} contactId={contactId} />;
}
