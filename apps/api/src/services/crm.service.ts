import {
  AdapterError,
  assertStageOfTrack,
  AuthExpiredError,
  createContactInputSchema,
  decodeCursor,
  findContactByHandleInputSchema,
  contactRefSchema,
  getContactInputSchema,
  importLinkedInCsvInputSchema,
  importXFollowingInputSchema,
  listContactsInputSchema,
  MAX_TAGS,
  movePipeline,
  NEVER_INTERACTED,
  NOT_IN_PIPELINE,
  NotFoundError,
  parseLinkedInConnections,
  PlatformMismatchError,
  QuotaExceededError,
  recordInteractionInputSchema,
  setFeedSelectionInputSchema,
  toPage,
  updateContactInputSchema,
  ValidationError,
  WATCHLIST_TAG,
  type AccountRepository,
  type AdapterRegistry,
  type ContactDetail,
  type ContactLimits,
  type ContactPage,
  type ContactRepository,
  type CreateContactInput,
  type CrmContact,
  type CrmContactHandle,
  type FeedSelectionResult,
  type FindContactByHandleInput,
  type FollowUp,
  type ContactRef,
  type GetContactInput,
  type ImportLinkedInCsvInput,
  type ImportXFollowingInput,
  type IsoTimestamp,
  type LinkedInImportResult,
  type ListContactsInput,
  type PostRepository,
  type RecordInteractionInput,
  type SetFeedSelectionInput,
  type UpdateContactInput,
  type UsageRepository,
  type XFollowingImportResult,
} from '@social-crm/core';
import { parseInput } from './parse-input.js';
import { nextMonthDate } from './periods.js';
import { contactLimitOf, watchLimitOf, type PlanService } from './plan.service.js';
import { createXBudget, followingImportOf } from './x-budget.js';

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
 * if one belongs to another contact. Those that set the pipeline follow `movePipeline`. Those
 * that add contacts, or somebody to the feed, reject with `PlanLimitError`, changing nothing, if
 * the user's plan has no room for them. More than that from before stays, and can be changed.
 */
export interface CrmService {
  createContact(input: CreateContactInput): Promise<CrmContact>;
  /** Includes the contact's latest stored posts. */
  getContact(input: GetContactInput): Promise<ContactDetail>;
  /** Changes only the given fields. */
  updateContact(input: UpdateContactInput): Promise<CrmContact>;
  /** Deletes the contact and its handles. Posts and comments stay. */
  deleteContact(input: ContactRef): Promise<void>;
  /**
   * Notes that the user was in touch with the contact, by default now. An earlier time
   * than the last interaction changes nothing.
   */
  recordInteraction(input: RecordInteractionInput): Promise<CrmContact>;
  /**
   * Notes that the user has just been in touch, and clears the follow-up in the same
   * step. Without a follow-up, it only notes the interaction.
   */
  completeFollowUp(input: ContactRef): Promise<CrmContact>;
  /** Finds who is behind a post or comment author. `null` if they are not a contact. */
  findContactByHandle(input: FindContactByHandleInput): Promise<CrmContact | null>;
  /**
   * Newest first, with `staleDays` the longest neglected first, or with `followUpDue` the
   * longest due first. Also returns every tag in use, whatever the filters.
   */
  listContacts(input: ListContactsInput): Promise<ContactPage>;
  /**
   * Chooses whose posts the next syncs read, by adding or removing the `watchlist` tag.
   * All or nothing: rejects with `NotFoundError` if any of the contacts does not exist.
   */
  setFeedSelection(input: SetFeedSelectionInput): Promise<FeedSelectionResult>;
  /**
   * Adds the people in a `Connections.csv` from LinkedIn's data export as contacts. Existing
   * contacts are never changed, so importing a file again adds nothing. If the user's plan has
   * room for only some, those that come first are added. LinkedIn is not contacted, and nobody is
   * added to the feed.
   */
  importLinkedInCsv(input: ImportLinkedInCsvInput): Promise<LinkedInImportResult>;
  /**
   * Adds accounts that the user follows on X as contacts, in the order X gives them.
   * Existing contacts are never changed. X charges for each account it returns, and if the
   * spending limits leave room for fewer, it reads fewer. Rejects with `QuotaExceededError`
   * if whom this X account follows was already imported this month.
   */
  importXFollowing(input: ImportXFollowingInput): Promise<XFollowingImportResult>;
}

export function createCrmService(deps: {
  accounts: AccountRepository;
  contacts: ContactRepository;
  posts: PostRepository;
  usage: UsageRepository;
  adapters: AdapterRegistry;
  plans: PlanService;
  now: () => Date;
}): CrmService {
  const { accounts, contacts, posts, usage, plans, now } = deps;
  const watchLimitFor = async (userId: string) => watchLimitOf(await plans.limitsOf(userId));

  /** Leaves everyone alone who is already a contact. In the list, the first of a handle counts. */
  async function importPeople(
    userId: string,
    people: readonly { handle: CrmContactHandle; displayName: string; notes: string }[],
    limits: ContactLimits,
    tags: string[] = [],
  ): Promise<{ imported: number; skipped: number; overLimit: number }> {
    const seen = new Set<string>();
    const unique = people.filter(({ handle: { handle } }) => !seen.has(handle) && seen.add(handle));
    const { added, overLimit } = await contacts.createMissing(
      userId,
      unique.map(({ handle, displayName, notes }) => {
        const { userId: _userId, ...contact } = parseInput(createContactInputSchema, {
          userId,
          displayName,
          notes,
          tags,
          handles: [handle],
        });
        return { ...contact, ...NOT_IN_PIPELINE, ...NO_FOLLOW_UP };
      }),
      limits,
    );
    return { imported: added, skipped: people.length - added - overLimit, overLimit };
  }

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
      const limits = await plans.limitsOf(contact.userId);
      return contacts.create(
        {
          ...contact,
          ...movePipeline(NOT_IN_PIPELINE, contact),
          ...planFollowUp(NO_FOLLOW_UP, contact),
        },
        {
          total: contactLimitOf(limits),
          watched: contact.tags.includes(WATCHLIST_TAG) ? watchLimitOf(limits) : null,
        },
      );
    },

    async getContact(input) {
      const { userId, contactId, postPlatforms } = parseInput(getContactInputSchema, input);
      const [contact, recentPosts] = await Promise.all([
        contacts.find(userId, contactId),
        postPlatforms?.length === 0
          ? []
          : posts.listFeed({
              userId,
              contactId,
              platforms: postPlatforms,
              after: null,
              limit: RECENT_POSTS,
            }),
      ]);
      return { ...found(contact, contactId), recentPosts };
    },

    async updateContact(input) {
      const { userId, contactId, ...changes } = parseInput(updateContactInputSchema, input);
      if (Object.values(changes).every((value) => value === undefined)) {
        throw new ValidationError('There is nothing to change');
      }
      assertNotFuture(changes.lastInteractionAt);
      const updated = await contacts.update(
        userId,
        contactId,
        (current) => ({
          ...changes,
          ...movePipeline(current, changes),
          ...planFollowUp(current, changes),
        }),
        changes.tags?.includes(WATCHLIST_TAG) ? await watchLimitFor(userId) : null,
      );
      return found(updated, contactId);
    },

    async deleteContact(input) {
      const { userId, contactId } = parseInput(contactRefSchema, input);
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
      const { userId, contactId } = parseInput(contactRefSchema, input);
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

    async setFeedSelection(input) {
      const { userId, includeIds, excludeIds } = parseInput(setFeedSelectionInputSchema, input);
      const included = new Set(includeIds);
      let added = 0;
      let removed = 0;
      const unknown = await contacts.retag(
        userId,
        [...includeIds, ...excludeIds],
        ({ id, displayName, tags }) => {
          const isTagged = tags.includes(WATCHLIST_TAG);
          if (included.has(id) === isTagged) return tags;
          if (isTagged) {
            removed += 1;
            return tags.filter((tag) => tag !== WATCHLIST_TAG);
          }
          if (tags.length >= MAX_TAGS) {
            throw new ValidationError(`${displayName} already has ${MAX_TAGS} tags. Remove one first`);
          }
          added += 1;
          return [...tags, WATCHLIST_TAG];
        },
        includeIds.length > 0 ? await watchLimitFor(userId) : null,
      );
      if (unknown !== null) throw new NotFoundError('contact', unknown);
      return { added, removed, inFeed: await contacts.count({ userId, tag: WATCHLIST_TAG }) };
    },

    async importLinkedInCsv(input) {
      const { userId, csv } = parseInput(importLinkedInCsvInputSchema, input);
      const { connections, duplicates, invalid, totalRows } = parseLinkedInConnections(csv);
      const result = await importPeople(
        userId,
        connections.map(({ handle, displayName, headline }) => ({
          handle: { platform: 'linkedin', handle },
          displayName,
          notes: headline,
        })),
        { total: contactLimitOf(await plans.limitsOf(userId)) },
      );
      return { ...result, skipped: result.skipped + duplicates, invalid, totalRows };
    },

    async importXFollowing(input) {
      const { userId, connectedAccountId, limit, addToFeed } = parseInput(
        importXFollowingInputSchema,
        input,
      );
      const account = await accounts.find(userId, connectedAccountId);
      if (!account) throw new NotFoundError('account', connectedAccountId);
      if (account.platform !== 'x') throw new PlatformMismatchError(account.platform, ['x']);
      if (account.status !== 'active') throw new AuthExpiredError('x', account.id);
      const adapter = deps.adapters.get('x');
      if (!adapter.fetchFollowing) throw new AdapterError('x', 'X cannot be asked whom you follow');

      const limits = await plans.limitsOf(userId);
      await plans.assertUsable(account, limits);
      const watchLimit = addToFeed ? watchLimitOf(limits) : null;
      if (watchLimit) {
        // Before X is asked, and paid: nothing could be done with the answer.
        const watched = await contacts.count({ userId, tag: WATCHLIST_TAG });
        if (watched + limit > watchLimit.max) throw watchLimit.exceeded();
      }

      const at = now();
      const month = followingImportOf(account, at);
      if ((await usage.reserve(month, { wanted: 1, minimum: 1, cap: 1 })) === null) {
        throw new QuotaExceededError(
          `Whom @${account.handle} follows was already imported this month. You can do that again from ${nextMonthDate(at)}.`,
        );
      }
      try {
        const budget = createXBudget({ usage, account, limits: limits.xSpend, now });
        const following = await adapter.fetchFollowing(account, { limit, budget });
        // There was no money left to ask, so this was no import.
        if (following.budgetLimited && following.accounts.length === 0) await usage.release(month, 1);
        const result = await importPeople(
          userId,
          following.accounts.map(({ handle, displayName, bio }) => ({
            handle: { platform: 'x', handle },
            displayName,
            notes: bio,
          })),
          { total: contactLimitOf(limits), watched: watchLimit },
          addToFeed ? [WATCHLIST_TAG] : [],
        );
        return { ...result, budgetLimited: following.budgetLimited };
      } catch (error) {
        await usage.release(month, 1);
        if (error instanceof AuthExpiredError) await accounts.setStatus(userId, account.id, 'expired');
        throw error;
      }
    },
  };
}
