import {
  assertStageOfTrack,
  createContactInputSchema,
  decodeCursor,
  findContactByHandleInputSchema,
  getContactInputSchema,
  listContactsInputSchema,
  movePipeline,
  NEVER_INTERACTED,
  NOT_IN_PIPELINE,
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
  type FollowUp,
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

const NO_FOLLOW_UP: FollowUp = { nextFollowUpAt: null, nextFollowUpNote: null };

/** Applies a change, in which a field left out stays as it is. Without a time there is no note. */
function planFollowUp(
  current: FollowUp,
  change: { [Field in keyof FollowUp]?: FollowUp[Field] | undefined },
): FollowUp {
  const { nextFollowUpAt = current.nextFollowUpAt, nextFollowUpNote = current.nextFollowUpNote } =
    change;
  if (nextFollowUpAt !== null) return { nextFollowUpAt, nextFollowUpNote: nextFollowUpNote || null };
  if (change.nextFollowUpNote) throw new ValidationError('A nextFollowUpNote needs a nextFollowUpAt');
  return NO_FOLLOW_UP;
}

/**
 * Methods that take a contact reject with `NotFoundError` if the user has no such
 * contact. Those that set handles reject with `HandleTakenError`, changing nothing,
 * if one belongs to another contact. Those that set the pipeline follow `movePipeline`.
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
  /**
   * Notes that the user has just been in touch, and clears the follow-up in the same
   * step. Without a follow-up, it only notes the interaction.
   */
  completeFollowUp(input: GetContactInput): Promise<CrmContact>;
  /** Finds who is behind a post or comment author. `null` if they are not a contact. */
  findContactByHandle(input: FindContactByHandleInput): Promise<CrmContact | null>;
  /**
   * Newest first, with `staleDays` the longest neglected first, or with `followUpDue` the
   * longest due first. Also returns every tag in use, whatever the filters.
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
      const contact = parseInput(createContactInputSchema, input);
      return contacts.create({
        ...contact,
        ...movePipeline(NOT_IN_PIPELINE, contact),
        ...planFollowUp(NO_FOLLOW_UP, contact),
      });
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
      const updated = await contacts.update(userId, contactId, (current) => ({
        ...changes,
        ...movePipeline(current, changes),
        ...planFollowUp(current, changes),
      }));
      return found(updated, contactId);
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

    async completeFollowUp(input) {
      const { userId, contactId } = parseInput(getContactInputSchema, input);
      const completed = await contacts.recordInteraction(userId, contactId, now().toISOString(), {
        completesFollowUp: true,
      });
      return found(completed, contactId);
    },

    async findContactByHandle(input) {
      const { userId, ...handle } = parseInput(findContactByHandleInputSchema, input);
      return contacts.findByHandle(userId, handle);
    },

    async listContacts(input) {
      const { userId, limit, cursor, staleDays, followUpDue, ...filter } = parseInput(
        listContactsInputSchema,
        input,
      );
      const { pipelineTrack, pipelineStage } = filter;
      if (pipelineTrack && pipelineStage) assertStageOfTrack(pipelineTrack, pipelineStage);
      const staleSince =
        staleDays === undefined
          ? undefined
          : new Date(now().getTime() - staleDays * DAY_MS).toISOString();
      const [rows, tags] = await Promise.all([
        contacts.list({
          ...filter,
          userId,
          staleSince,
          followUpBy: followUpDue ? now().toISOString() : undefined,
          after: decodeCursor(cursor),
          limit: limit + 1,
        }),
        contacts.listTags(userId),
      ]);
      // What the repository sorts by.
      const sortedBy = (contact: CrmContact): IsoTimestamp => {
        if (followUpDue && contact.nextFollowUpAt) return contact.nextFollowUpAt;
        if (staleDays) return contact.lastInteractionAt ?? NEVER_INTERACTED;
        return contact.createdAt;
      };
      const page = toPage(rows, limit, (row) => ({ timestamp: sortedBy(row), id: row.id }));
      return { ...page, tags };
    },
  };
}
