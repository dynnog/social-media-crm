import { formatCount, formatRelative, fromLocalFields, toLocalFields } from '../src/lib/labels';

it('shortens numbers', () => {
  const numbers = [0, 7.25, 999, 1_000, 1_250, 12_000, 3_400_000, 2e9];
  expect(numbers.map(formatCount)).toEqual(['0', '7.3', '999', '1K', '1.3K', '12K', '3.4M', '2B']);
});

it('describes how far away a time is', () => {
  const at = (seconds: number) => formatRelative(new Date(Date.now() + seconds * 1_000).toISOString());
  expect([-5, -61, -7_300, -90_000, -8 * 86_400, -800 * 86_400].map(at)).toEqual([
    'just now',
    '1 minute ago',
    '2 hours ago',
    '1 day ago',
    '1 week ago',
    '2 years ago',
  ]);
  expect(at(3 * 86_400 + 60)).toBe('in 3 days');
});

it('reads the date and time that the user typed, and nothing else', () => {
  const time = fromLocalFields('2027-1-31', '9:05');
  expect(time).toBe(new Date(2027, 0, 31, 9, 5).toISOString());
  expect(toLocalFields(time)).toEqual({ date: '2027-01-31', time: '09:05' });
  expect(toLocalFields(null)).toEqual({ date: '', time: '' });
  const wrong = [
    ['2027-02-30', '09:00'],
    ['2027-13-01', '09:00'],
    ['2027-01-01', '24:00'],
    ['2027-01-01', '09:60'],
    ['2027-01-01', ''],
    ['', '09:00'],
    ['31.1.2027', '09:00'],
  ] as const;
  for (const [date, clock] of wrong) expect(fromLocalFields(date, clock)).toBeNull();
});
