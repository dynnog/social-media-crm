import { describe, expect, it } from 'vitest';
import {
  linkedInHandleOf,
  linkedInProfileUrl,
  MAX_LINKEDIN_CSV_BYTES,
  MAX_LINKEDIN_CSV_ROWS,
  parseLinkedInConnections,
  ValidationError,
} from '../src/index.js';

const HEADER = 'First Name,Last Name,URL,Email Address,Company,Position,Connected On';
const row = (name: string, url = `https://www.linkedin.com/in/${name.toLowerCase()}`) =>
  `${name},Doe,${url},,Acme,Engineer,01 Jan 2026`;
const file = (...rows: string[]) => [HEADER, ...rows].join('\n');
const handles = (csv: string) =>
  parseLinkedInConnections(csv).connections.map((connection) => connection.handle);

describe('parseLinkedInConnections', () => {
  it('reads a file as LinkedIn writes it, with notes, a byte order mark and CRLF', () => {
    const csv = [
      '\uFEFFNotes:',
      '"When exporting your connection data, you may notice that some of the ""email addresses"" are missing, or not."',
      '',
      HEADER,
      'Ana,"O\'Neil, PhD",https://www.linkedin.com/in/ana-oneil-1a2b,ana@example.com,"Acme, Inc.","VP, ""Growth""",12 Mar 2024',
      'José,García,https://www.linkedin.com/in/Jos%C3%A9-Garc%C3%ADa/,,,Founder,1 Jan 2020',
      'Li,,https://linkedin.com/in/li,,Acme,,1 Jan 2020',
      '',
    ].join('\r\n');
    expect(parseLinkedInConnections(csv)).toEqual({
      connections: [
        { displayName: "Ana O'Neil, PhD", handle: 'ana-oneil-1a2b', headline: 'VP, "Growth" at Acme, Inc.' },
        { displayName: 'José García', handle: 'josé-garcía', headline: 'Founder' },
        { displayName: 'Li', handle: 'li', headline: 'Acme' },
      ],
      duplicates: 0,
      invalid: 0,
      totalRows: 3,
    });
  });

  it('finds the header below notes with a stray quote, and columns in any order', () => {
    const csv = `A 5" note, and one that never "closes\nURL,Last Name,First Name\nhttps://www.linkedin.com/in/a,B,A`;
    expect(parseLinkedInConnections(csv).connections).toEqual([
      { displayName: 'A B', handle: 'a', headline: '' },
    ]);
  });

  it('keeps line breaks inside quotes in one row', () => {
    const csv = file('"Ann\r\nMarie",Doe,https://www.linkedin.com/in/ann,,"Acme\nGroup",,x', row('Bo'));
    const { connections, totalRows } = parseLinkedInConnections(csv);
    expect(totalRows).toBe(2);
    expect(connections[0]).toMatchObject({ displayName: 'Ann Marie Doe', headline: 'Acme Group' });
  });

  it('counts rows without a usable link, and keeps the others', () => {
    const bad = [
      '',
      'http://www.linkedin.com/in/x',
      'javascript:alert(1)',
      'javascript://www.linkedin.com/in/x',
      'https://evil.example/in/x',
      'https://www.linkedin.com.evil.example/in/x',
      'https://evil@www.linkedin.com/in/x',
      'https://www.linkedin.com:8443/in/x',
      'https://www.linkedin.com/company/acme',
      'https://www.linkedin.com/in/',
      'https://www.linkedin.com/in/a/b',
      'https://www.linkedin.com/in/%E0%A4%A',
      'https://www.linkedin.com/in/a%2Fb',
      'not a link',
    ];
    const csv = file(row('Good'), ...bad.map((url) => row('Bad', url)), ',,,,,,', 'only-one-field', row('Fine'));
    const result = parseLinkedInConnections(csv);
    expect(result.connections.map(({ handle }) => handle)).toEqual(['good', 'fine']);
    expect(result).toMatchObject({ invalid: bad.length + 2, totalRows: bad.length + 4 });
  });

  it('takes the first row of a profile, and counts the later ones', () => {
    const again = 'Second,Name,https://linkedin.com/in/ANA/,,Other,Boss,02 Jan 2026';
    const result = parseLinkedInConnections(file(row('Ana'), row('Bo'), again, again));
    expect(result).toEqual({
      connections: [
        { displayName: 'Ana Doe', handle: 'ana', headline: 'Engineer at Acme' },
        { displayName: 'Bo Doe', handle: 'bo', headline: 'Engineer at Acme' },
      ],
      duplicates: 2,
      invalid: 0,
      totalRows: 4,
    });
  });

  it('leaves out what a database cannot store, and falls back to the handle as the name', () => {
    const csv = file(`A\u0000na,\u0007,https://www.linkedin.com/in/ana,,,,`, ',,https://www.linkedin.com/in/no-name,,,,');
    expect(parseLinkedInConnections(csv).connections.map(({ displayName }) => displayName)).toEqual([
      'A na',
      'no-name',
    ]);
    const long = parseLinkedInConnections(file(`${'x'.repeat(500)},,https://www.linkedin.com/in/x,,,,`));
    expect(long.connections[0]?.displayName).toHaveLength(200);
  });

  it('refuses other files and those that are too long', () => {
    for (const csv of ['', 'Name,Email\nA,b', '"', 'First Name,Last Name\nA,B']) {
      expect(() => parseLinkedInConnections(csv)).toThrow(ValidationError);
    }
    const rows = Array.from({ length: MAX_LINKEDIN_CSV_ROWS }, (_, index) => row(`p${index}`));
    expect(handles(file(...rows))).toHaveLength(MAX_LINKEDIN_CSV_ROWS);
    expect(() => parseLinkedInConnections(file(...rows, row('more')))).toThrow(/more than 2000/);
    // In bytes, not characters.
    expect(() => parseLinkedInConnections(file(row('a'), 'é'.repeat(MAX_LINKEDIN_CSV_BYTES / 2)))).toThrow(/2 MB/);
  });

  it('accepts a header without any rows', () => {
    expect(parseLinkedInConnections(HEADER)).toEqual({
      connections: [],
      duplicates: 0,
      invalid: 0,
      totalRows: 0,
    });
  });
});

it('turns handles into profile links and back', () => {
  for (const handle of ['ana-oneil-1a2b', 'josé-garcía']) {
    expect(linkedInHandleOf(linkedInProfileUrl(handle))).toBe(handle);
  }
  expect(linkedInProfileUrl('../../evil?x')).toBe('https://www.linkedin.com/in/..%2F..%2Fevil%3Fx/');
});
