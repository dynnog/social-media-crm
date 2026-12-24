import { ValidationError } from '../errors.js';
import { linkedInHandleOf } from '../profile-url.js';

/** Enough for thousands of connections, and little enough to read in one go. */
export const MAX_LINKEDIN_CSV_BYTES = 2 * 1024 * 1024;
export const MAX_LINKEDIN_CSV_ROWS = 2_000;
const MAX_NAME_LENGTH = 200;
const MAX_HEADLINE_LENGTH = 500;

export interface LinkedInConnection {
  displayName: string;
  /** The last part of the profile's address. */
  handle: string;
  /** Such as "VP, Engineering at Acme". Empty if the file has neither. */
  headline: string;
}

export interface LinkedInConnections {
  /** Each profile once, as in the first row that has it. */
  connections: LinkedInConnection[];
  /** Later rows with a profile that an earlier row already had. */
  duplicates: number;
  /** Rows without a usable link to a LinkedIn profile. */
  invalid: number;
  totalRows: number;
}

/** The records of an RFC 4180 file. Lines may end in CRLF, LF or CR. */
function* readRecords(text: string): Generator<string[]> {
  let record: string[] = [];
  let position = 0;
  while (position < text.length) {
    let field = '';
    if (text[position] === '"') {
      position += 1;
      for (;;) {
        const quote = text.indexOf('"', position);
        const end = quote === -1 ? text.length : quote;
        field += text.slice(position, end);
        position = end + 1;
        // Two quotes stand for one. A single one ends the field.
        if (text[position] !== '"') break;
        field += '"';
        position += 1;
      }
    }
    // The whole field, or whatever a careless program wrote after the closing quote.
    const start = position;
    while (position < text.length && !',\r\n'.includes(text.charAt(position))) position += 1;
    record.push(field + text.slice(start, position));

    if (text[position] === ',') {
      position += 1;
      // A comma at the very end still starts a last, empty field.
      if (position < text.length) continue;
      record.push('');
    } else if (text[position] === '\r' && text[position + 1] === '\n') {
      position += 2;
    } else {
      position += 1;
    }
    yield record;
    record = [];
  }
}

const COLUMNS = {
  firstName: 'first name',
  lastName: 'last name',
  url: 'url',
  company: 'company',
  position: 'position',
} as const;
type Column = keyof typeof COLUMNS;

/** Where each column is, or `null` if this is not the header. */
function readHeader(record: readonly string[]): Record<Column, number> | null {
  const names = record.map((name) => name.trim().toLowerCase());
  const at = (column: Column) => names.indexOf(COLUMNS[column]);
  if (at('firstName') === -1 || at('lastName') === -1 || at('url') === -1) return null;
  return {
    firstName: at('firstName'),
    lastName: at('lastName'),
    url: at('url'),
    company: at('company'),
    position: at('position'),
  };
}

/** One line, without control characters, some of which a database cannot store. */
const clean = (text: string | undefined, maxLength: number): string =>
  (text ?? '').replace(/[\p{Cc}\s]+/gu, ' ').trim().slice(0, maxLength).toWellFormed();

/**
 * Reads the `Connections.csv` from LinkedIn's own data export. LinkedIn puts a few lines
 * of notes above the header, so everything before that is skipped. E-mail addresses and
 * dates in the file are ignored.
 *
 * Rejects the whole file with a `ValidationError` if it is something else or too long. A
 * row that cannot be used only counts as `invalid`.
 */
export function parseLinkedInConnections(csv: string): LinkedInConnections {
  if (new TextEncoder().encode(csv).length > MAX_LINKEDIN_CSV_BYTES) {
    throw new ValidationError('The file is larger than 2 MB. Split it, keeping the header in each part');
  }
  const text = csv.replace(/^\uFEFF/, '');
  // Looked for line by line, because a stray quote in the notes could hide the header.
  let header: Record<Column, number> | null = null;
  let start = 0;
  for (const line of text.matchAll(/[^\r\n]+/g)) {
    const [record = []] = readRecords(line[0]);
    header = readHeader(record);
    if (header) {
      start = line.index + line[0].length;
      break;
    }
  }
  if (!header) {
    throw new ValidationError(
      'This is not a LinkedIn Connections.csv: it has no "First Name", "Last Name" and "URL" columns',
    );
  }

  const result: LinkedInConnections = { connections: [], duplicates: 0, invalid: 0, totalRows: 0 };
  const seen = new Set<string>();
  for (const record of readRecords(text.slice(start))) {
    // An empty line.
    if (record.length === 1 && record[0]?.trim() === '') continue;
    result.totalRows += 1;
    if (result.totalRows > MAX_LINKEDIN_CSV_ROWS) {
      throw new ValidationError(
        `The file has more than ${MAX_LINKEDIN_CSV_ROWS} connections. Split it, keeping the header in each part`,
      );
    }
    const field = (column: Column, maxLength: number) =>
      clean(record[header[column]], maxLength);
    const handle = linkedInHandleOf(record[header.url] ?? '');
    if (!handle) {
      result.invalid += 1;
      continue;
    }
    if (seen.has(handle)) {
      result.duplicates += 1;
      continue;
    }
    seen.add(handle);
    const name = `${field('firstName', MAX_NAME_LENGTH)} ${field('lastName', MAX_NAME_LENGTH)}`;
    const jobParts = [field('position', MAX_HEADLINE_LENGTH), field('company', MAX_HEADLINE_LENGTH)];
    result.connections.push({
      displayName: clean(name, MAX_NAME_LENGTH) || handle,
      handle,
      headline: jobParts.filter(Boolean).join(' at '),
    });
  }
  return result;
}
