import {
  createContactInputSchema,
  decodeCursor,
  findContactByHandleInputSchema,
  getContactInputSchema,
  listContactsInputSchema,
  NotFoundError,
  toPage,
  type ContactRepository,
  type CreateContactInput,
  type CrmContact,
  type FindContactByHandleInput,
  type GetContactInput,
  type ListContactsInput,
  type Page,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

export interface CrmService {
  /** Rejects with `ConflictError` if the user already has a contact with one of the handles. */
  createContact(input: CreateContactInput): Promise<CrmContact>;
  getContact(input: GetContactInput): Promise<CrmContact>;
  /** Finds who is behind a post or comment author. `null` if they are not a contact. */
  findContactByHandle(input: FindContactByHandleInput): Promise<CrmContact | null>;
  /** Newest first. */
  listContacts(input: ListContactsInput): Promise<Page<CrmContact>>;
}

export function createCrmService(deps: { contacts: ContactRepository }): CrmService {
  return {
    async createContact(input) {
      return deps.contacts.create(parseInput(createContactInputSchema, input));
    },

    async getContact(input) {
      const { userId, contactId } = parseInput(getContactInputSchema, input);
      const contact = await deps.contacts.find(userId, contactId);
      if (!contact) throw new NotFoundError('contact', contactId);
      return contact;
    },

    async findContactByHandle(input) {
      const { userId, ...handle } = parseInput(findContactByHandleInputSchema, input);
      return deps.contacts.findByHandle(userId, handle);
    },

    async listContacts(input) {
      const { userId, limit, cursor } = parseInput(listContactsInputSchema, input);
      const rows = await deps.contacts.list({
        userId,
        after: decodeCursor(cursor),
        limit: limit + 1,
      });
      return toPage(rows, limit, (contact) => ({ timestamp: contact.createdAt, id: contact.id }));
    },
  };
}
