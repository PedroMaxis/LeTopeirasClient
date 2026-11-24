import { useEffect } from 'react';
import type { Channel } from '@letopeiras/shared';
import { useStore } from '../../lib/store';
import { useSession } from '../../state/session';
import { IconButton } from '../ui/controls';
import { Icon } from '../ui/Icon';
import { jumpToMessage } from './events';
import { MessagePreview } from './MessagePreview';

/** The channel's pinned messages, beside the chat (where the member list goes). */
export function PinsPanel({ channel, onClose }: { channel: Channel; onClose(): void }) {
  const { chat } = useSession();
  const pins = useStore(chat.store, (s) => s.pins[channel.id]);

  // Also after a reconnect, which forgets them.
  useEffect(() => {
    if (!pins) void chat.loadPins(channel.id);
  }, [chat, channel.id, pins]);

  return (
    <aside className="search-panel">
      <header className="search-panel-header">
        <div className="search-panel-title">Mensagens fixadas</div>
        <IconButton icon="close" label="Fechar fixadas" onClick={onClose} />
      </header>
      <div className="search-results">
        {pins?.length === 0 && (
          <div className="search-empty">
            <Icon name="pin" size={32} />
            <p>Nada fixado aqui. Clique direito numa mensagem e escolha Fixar.</p>
          </div>
        )}
        {pins?.map((message) => (
          <MessagePreview
            key={message.id}
            message={message}
            onOpen={() => jumpToMessage({ channelId: channel.id, messageId: message.id })}
            actions={
              <IconButton
                icon="close"
                size={14}
                label="Desafixar"
                onClick={() => chat.setPinned(message.id, false)}
              />
            }
          />
        ))}
      </div>
    </aside>
  );
}
