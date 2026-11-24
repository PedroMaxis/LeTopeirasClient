import { useEffect, useState, type FormEvent } from 'react';
import { LIMITS, type Channel } from '@letopeiras/shared';
import { useSession } from '../../state/session';
import { FieldLabel, IconButton, Toggle } from '../ui/controls';

const DURATIONS: { value: string; label: string }[] = [
  { value: '', label: 'Sem prazo' },
  { value: '1', label: '1 hora' },
  { value: '4', label: '4 horas' },
  { value: '24', label: '1 dia' },
  { value: '72', label: '3 dias' },
  { value: '168', label: '7 dias' },
];

/** "Criar enquete" for a channel. */
export function PollDialog({ channel, onClose }: { channel: Channel; onClose(): void }) {
  const { chat } = useSession();
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [hours, setHours] = useState('');

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const filled = options.map((o) => o.trim()).filter(Boolean);
  const repeated = new Set(filled.map((o) => o.toLowerCase())).size !== filled.length;
  const ready = question.trim() !== '' && filled.length >= LIMITS.pollOptionsMin && !repeated;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const sent = chat.createPoll({
      channelId: channel.id,
      question: question.trim(),
      options: filled,
      multiple,
      durationHours: hours ? Number(hours) : null,
    });
    // Without a connection the toast says so, and what was typed stays.
    if (sent) onClose();
  };

  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <form
        className="modal poll-dialog"
        role="dialog"
        aria-label="Criar enquete"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={submit}
      >
        <header className="modal-header">
          <h2>Criar enquete</h2>
          <IconButton icon="close" label="Fechar" onClick={onClose} />
        </header>
        <div className="poll-dialog-body">
          <div className="field">
            <FieldLabel htmlFor="poll-question">PERGUNTA</FieldLabel>
            <input
              id="poll-question"
              className="input"
              autoFocus
              value={question}
              maxLength={LIMITS.pollQuestionMax}
              placeholder="Que jogo hoje?"
              onChange={(e) => setQuestion(e.target.value)}
            />
          </div>
          <div className="field">
            <FieldLabel>OPÇÕES</FieldLabel>
            <div className="poll-dialog-options">
              {options.map((option, i) => (
                <div key={i} className="poll-dialog-option">
                  <input
                    className="input"
                    aria-label={`Opção ${i + 1}`}
                    value={option}
                    maxLength={LIMITS.pollOptionMax}
                    placeholder={`Opção ${i + 1}`}
                    onChange={(e) =>
                      setOptions(options.map((o, j) => (j === i ? e.target.value : o)))
                    }
                  />
                  {options.length > LIMITS.pollOptionsMin && (
                    <IconButton
                      icon="close"
                      size={16}
                      label={`Remover opção ${i + 1}`}
                      onClick={() => setOptions(options.filter((_, j) => j !== i))}
                    />
                  )}
                </div>
              ))}
            </div>
            {repeated && <div className="field-hint">Tem opções repetidas.</div>}
            {options.length < LIMITS.pollOptionsMax && (
              <button
                type="button"
                className="button secondary small poll-dialog-add"
                onClick={() => setOptions([...options, ''])}
              >
                Adicionar opção
              </button>
            )}
          </div>
          <div className="field">
            <FieldLabel htmlFor="poll-duration">PRAZO</FieldLabel>
            <select
              id="poll-duration"
              className="select"
              value={hours}
              onChange={(e) => setHours(e.target.value)}
            >
              {DURATIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.label}
                </option>
              ))}
            </select>
          </div>
          <div className="poll-dialog-toggle">
            <span>Pode marcar mais de uma opção</span>
            <Toggle
              checked={multiple}
              onChange={setMultiple}
              label="Pode marcar mais de uma opção"
            />
          </div>
        </div>
        <footer className="modal-footer">
          <button type="button" className="button ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="button primary" disabled={!ready}>
            Criar enquete
          </button>
        </footer>
      </form>
    </div>
  );
}
