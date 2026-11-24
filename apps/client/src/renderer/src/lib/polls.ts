import type { Poll } from '@letopeiras/shared';

export const isPollOver = (poll: Poll, now: number): boolean =>
  poll.closed || (poll.closesAt !== null && poll.closesAt <= now);

export interface PollResults {
  /** People who voted. */
  voters: number;
  options: {
    id: number;
    text: string;
    userIds: number[];
    count: number;
    /** Of the people who voted (a multiple choice poll can add up to more than 100). */
    percent: number;
    mine: boolean;
    leading: boolean;
  }[];
}

export function pollResults(poll: Poll, myId: number | undefined): PollResults {
  const voters = new Set(poll.options.flatMap((o) => o.userIds)).size;
  const most = Math.max(...poll.options.map((o) => o.userIds.length));
  return {
    voters,
    options: poll.options.map((option) => ({
      ...option,
      count: option.userIds.length,
      percent: voters === 0 ? 0 : Math.round((option.userIds.length / voters) * 100),
      mine: myId !== undefined && option.userIds.includes(myId),
      leading: most > 0 && option.userIds.length === most,
    })),
  };
}

/** My votes after clicking an option: the clicked one again takes it back. */
export function toggledVote(poll: Poll, myId: number, optionId: number): number[] {
  const mine = poll.options.filter((o) => o.userIds.includes(myId)).map((o) => o.id);
  if (mine.includes(optionId)) return mine.filter((id) => id !== optionId);
  return poll.multiple ? [...mine, optionId] : [optionId];
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "encerra em 3 h"; null when it only closes by hand. */
export function closingLabel(poll: Poll, now: number): string | null {
  if (poll.closesAt === null) return null;
  const left = poll.closesAt - now;
  if (left < MINUTE) return 'encerra em menos de 1 min';
  if (left < HOUR) return `encerra em ${Math.round(left / MINUTE)} min`;
  if (left < 48 * HOUR) return `encerra em ${Math.round(left / HOUR)} h`;
  return `encerra em ${Math.round(left / (24 * HOUR))} dias`;
}
