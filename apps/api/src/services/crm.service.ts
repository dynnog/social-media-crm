import {
  createContactInputSchema,
  decodeCursor,
  findContactByHandleInputSchema,
  getContactInputSchema,
  listContactsInputSchema,
  NEVER_INTERACTED,
  NotFoundError,
  recordInteractionInputSchema,
  toPage,
  updateContactInputSchema,
  ValidationError,
  type ContactDetail,
  type ContactPage,
  type ContactRepository,
  type CreateContactInput,
  type CrmContact,
  type FindContactByHandleInput,
  type GetContactInput,
  type IsoTimestamp,
  type ListContactsInput,
  type PostRepository,
  type RecordInteractionInput,
  type UpdateContactInput,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';

const RECENT_POSTS = 10;
const DAY_MS = 86_400_000;
/** Allows for a caller whose clock runs slightly ahead. */
const CLOCK_SKEW_MS = 60_000;

/**
 * Methods that take a contact reject with `NotFoundError` if the user has no such
 * contact. Those that set handles reject with `HandleTakenError`, changing nothing,
 * if one belongs to another contact.
 */
export interface CrmService {
  createContact(input: CreateContactInput): Promise<CrmContact>;
  /** Includes the contact's latest stored posts. */
  getContact(input: GetContactInput): Promise<ContactDetail>;
  /** Changes only the given fields. */
  updateContact(input: UpdateContactInput): Promise<CrmContact>;
  /** Deletes the contact and its handles. Posts and comments stay. */
  deleteContact(input: GetContactInput): Promise<void>;
  /**
   * Notes that the user was in touch with the contact, by default now. An earlier time
   * than the last interaction changes nothing.
   */
  recordInteraction(input: RecordInteractionInput): Promise<CrmContact>;
  /** Finds who is behind a post or comment author. `null` if they are not a contact. */
  findContactByHandle(input: FindContactByHandleInput): Promise<CrmContact | null>;
  /**
   * Newest first, or with `staleDays` the longest neglected first. Also returns every
   * tag in use, whatever the filters.
   */
  listContacts(input: ListContactsInput): Promise<ContactPage>;
}

export function createCrmService(deps: {
  contacts: ContactRepository;
  posts: PostRepository;
  now: () => Date;
}): CrmService {
  const { contacts, posts, now } = deps;

  /** A future time would hide the contact from follow-up until then. */
  function assertNotFuture(timestamp: IsoTimestamp | null | undefined): void {
    if (timestamp && Date.parse(timestamp) > now().getTime() + CLOCK_SKEW_MS) {
      throw new ValidationError('An interaction cannot be in the future');
    }
  }

  function found<T>(contact: T | null, contactId: string): T {
    if (contact === null) throw new NotFoundError('contact', contactId);
    return contact;
  }

  return {
    async createContact(input) {
      return contacts.create(parseInput(createContactInputSchema, input));
    },

    async getContact(input) {
      const { userId, contactId } = parseInput(getContactInputSchema, input);
      const [contact, recentPosts] = await Promise.all([
        contacts.find(userId, contactId),
        posts.listFeed({ userId, contactId, after: null, limit: RECENT_POSTS }),
      ]);
      return { ...found(contact, contactId), recentPosts };
    },

    async updateContact(input) {
      const { userId, contactId, ...changes } = parseInput(updateContactInputSchema, input);
      if (Object.values(changes).every((value) => value === undefined)) {
        throw new ValidationError('There is nothing to change');
      }
      assertNotFuture(changes.lastInteractionAt);
      return found(await contacts.update(userId, contactId, changes), contactId);
    },

    async deleteContact(input) {
      const { userId, contactId } = parseInput(getContactInputSchema, input);
      if (!(await contacts.delete(userId, contactId))) throw new NotFoundError('contact', contactId);
    },

    async recordInteraction(input) {
      const {
        userId,
        contactId,
        timestamp = now().toISOString(),
      } = parseInput(recordInteractionInputSchema, input);
      assertNotFuture(timestamp);
      return found(await contacts.recordInteraction(userId, contactId, timestamp), contactId);
    },

    async findContactByHandle(input) {
      const { userId, ...handle } = parseInput(findContactByHandleInputSchema, input);
      return contacts.findByHandle(userId, handle);
    },

    async listContacts(input) {
      const { userId, limit, cursor, staleDays, search, tag } = parseInput(
        listContactsInputSchema,
        input,
      );
      const staleSince =
        staleDays === undefined
          ? undefined
          : new Date(now().getTime() - staleDays * DAY_MS).toISOString();
      const [rows, tags] = await Promise.all([
        contacts.list({
          userId,
          search,
          tag,
          staleSince,
          after: decodeCursor(cursor),
          limit: limit + 1,
        }),
        contacts.listTags(userId),
      ]);
      const page = toPage(rows, limit, (contact) => ({
        timestamp: staleDays ? (contact.lastInteractionAt ?? NEVER_INTERACTED) : contact.createdAt,
        id: contact.id,
      }));
      return { ...page, tags };
    },
  };
}
