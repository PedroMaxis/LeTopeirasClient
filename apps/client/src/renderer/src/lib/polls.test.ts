import { describe, expect, it } from 'vitest';
import type { Poll } from '@letopeiras/shared';
import { closingLabel, isPollOver, pollResults, toggledVote } from './polls';

const poll = (votes: number[][], extra: Partial<Poll> = {}): Poll => ({
  question: 'Que jogo?',
  multiple: false,
  closesAt: null,
  closed: false,
  options: votes.map((userIds, i) => ({ id: i + 1, text: `opção ${i + 1}`, userIds })),
  ...extra,
});

describe('pollResults', () => {
  it('counts votes and percentages', () => {
    const results = pollResults(poll([[1, 2, 3], [4], []]), 9);
    expect(results.options.map((o) => [o.count, o.percent])).toEqual([
      [3, 75],
      [1, 25],
      [0, 0],
    ]);
    expect(results.voters).toBe(4);
  });

  it('is all zeros without votes', () => {
    const results = pollResults(poll([[], []]), 1);
    expect(results.options.map((o) => o.percent)).toEqual([0, 0]);
    expect(results.options.some((o) => o.leading)).toBe(false);
  });

  it('measures a multiple choice poll by people, not by votes', () => {
    const results = pollResults(poll([[1, 2], [1], [1]], { multiple: true }), 1);
    expect(results.voters).toBe(2);
    expect(results.options.map((o) => o.percent)).toEqual([100, 50, 50]);
  });

  it('marks what I voted for and every leading option', () => {
    const results = pollResults(poll([[1], [2], []]), 2);
    expect(results.options.map((o) => o.mine)).toEqual([false, true, false]);
    expect(results.options.map((o) => o.leading)).toEqual([true, true, false]);
  });
});

describe('toggledVote', () => {
  it('moves the vote in a single choice poll', () => {
    expect(toggledVote(poll([[1], []]), 1, 2)).toEqual([2]);
  });

  it('takes the vote back when clicked again', () => {
    expect(toggledVote(poll([[1], []]), 1, 1)).toEqual([]);
  });

  it('adds and removes in a multiple choice poll', () => {
    const multiple = poll([[1], [], [1]], { multiple: true });
    expect(toggledVote(multiple, 1, 2)).toEqual([1, 3, 2]);
    expect(toggledVote(multiple, 1, 1)).toEqual([3]);
  });
});

describe('closing', () => {
  it('is over when closed by hand or out of time', () => {
    expect(isPollOver(poll([[]]), 1000)).toBe(false);
    expect(isPollOver(poll([[]], { closed: true }), 1000)).toBe(true);
    expect(isPollOver(poll([[]], { closesAt: 1000 }), 999)).toBe(false);
    expect(isPollOver(poll([[]], { closesAt: 1000 }), 1000)).toBe(true);
  });

  it('says how long is left', () => {
    const hour = 3_600_000;
    const label = (ms: number) => closingLabel(poll([[]], { closesAt: ms }), 0);
    expect(closingLabel(poll([[]]), 0)).toBeNull();
    expect(label(30_000)).toBe('encerra em menos de 1 min');
    expect(label(5 * 60_000)).toBe('encerra em 5 min');
    expect(label(3 * hour)).toBe('encerra em 3 h');
    expect(label(50 * hour)).toBe('encerra em 2 dias');
    expect(label(24 * hour)).toBe('encerra em 24 h');
  });
});
