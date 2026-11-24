import { useEffect, useState } from 'react';
import type { Message, Poll } from '@letopeiras/shared';
import { closingLabel, isPollOver, pollResults, toggledVote } from '../../lib/polls';
import { useStore } from '../../lib/store';
import { useSession } from '../../state/session';

const TICK_MS = 15_000;

/** The time now, refreshed while a poll that closes by itself is open. */
function useNow(poll: Poll): number {
  const [now, setNow] = useState(() => Date.now());
  const ticking = poll.closesAt !== null && !isPollOver(poll, now);
  useEffect(() => {
    if (!ticking) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** A poll in the chat: click an option to vote, again to take it back. */
export function PollView({ message, poll }: { message: Message; poll: Poll }) {
  const { chat } = useSession();
  const me = useStore(chat.store, (s) => s.me);
  const users = useStore(chat.store, (s) => s.users);
  const now = useNow(poll);
  const over = isPollOver(poll, now);
  const { voters, options } = pollResults(poll, me?.id);
  const canClose = !over && (message.authorId === me?.id || me?.isAdmin === true);
  const closing = over ? 'encerrada' : closingLabel(poll, now);

  return (
    <div className={`poll ${over ? 'over' : ''}`}>
      <div className="poll-question">{poll.question}</div>
      {poll.multiple && !over && <div className="poll-hint">Pode marcar mais de uma</div>}
      <div className="poll-options">
        {options.map((option) => {
          const names = option.userIds.map((id) => users[id]?.displayName ?? 'Alguém');
          return (
            <button
              type="button"
              key={option.id}
              className={`poll-option ${option.mine ? 'mine' : ''} ${over && option.leading ? 'winner' : ''}`}
              aria-pressed={option.mine}
              disabled={over}
              title={names.length > 0 ? names.join(', ') : undefined}
              onClick={() => me && chat.votePoll(message.id, toggledVote(poll, me.id, option.id))}
            >
              <span className="poll-bar" style={{ width: `${option.percent}%` }} />
              <span className={`poll-mark ${poll.multiple ? 'square' : ''}`} aria-hidden="true" />
              <span className="poll-text">{option.text}</span>
              <span className="poll-count">
                {option.count > 0 && `${option.count} · `}
                {option.percent}%
              </span>
            </button>
          );
        })}
      </div>
      <div className="poll-footer">
        {voters === 1 ? '1 pessoa votou' : `${voters} pessoas votaram`}
        {closing && ` · ${closing}`}
        {canClose && (
          <>
            {' · '}
            <button type="button" className="link" onClick={() => chat.closePoll(message.id)}>
              Encerrar
            </button>
          </>
        )}
      </div>
    </div>
  );
}
