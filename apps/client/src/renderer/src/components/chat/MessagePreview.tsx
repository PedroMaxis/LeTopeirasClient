import type { ReactNode } from 'react';
import type { Message } from '@letopeiras/shared';
import { formatTimestamp } from '../../lib/format';
import { renderMarkdown } from '../../lib/markdown';
import { nameColor } from '../../lib/roles';
import { useStore } from '../../lib/store';
import { useSession } from '../../state/session';
import { Avatar } from '../ui/Avatar';
import { emojiRenderer } from './CustomEmoji';

/** A message in a side panel (search results, pins). Clicking it goes to the message. */
export function MessagePreview(props: {
  message: Message;
  /** Small line above it, e.g. the channel. */
  label?: string;
  onOpen(): void;
  /** Buttons on the corner. */
  actions?: ReactNode;
}) {
  const { chat } = useSession();
  const { message } = props;
  const author = useStore(chat.store, (s) => s.users[message.authorId]);
  const roles = useStore(chat.store, (s) => s.roles);
  const emojis = useStore(chat.store, (s) => s.emojis);
  return (
    <div className="search-result-wrap">
      <button type="button" className="search-result" onClick={props.onOpen}>
        {props.label && <div className="search-result-channel">{props.label}</div>}
        <div className="search-result-row">
          <Avatar user={author} size={32} />
          <div className="search-result-body">
            <div className="message-header">
              <span className="message-author" style={{ color: nameColor(author, roles) }}>
                {author?.displayName ?? 'Alguém'}
              </span>
              <span className="message-time">{formatTimestamp(message.createdAt)}</span>
            </div>
            <div className="message-content">
              {message.content
                ? renderMarkdown(message.content, undefined, emojiRenderer(emojis))
                : '📷 Imagem'}
            </div>
          </div>
        </div>
      </button>
      {props.actions && <div className="search-result-actions">{props.actions}</div>}
    </div>
  );
}
