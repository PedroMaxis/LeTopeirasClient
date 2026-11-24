import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createCustomEmojiQuerySchema, LIMITS, type CustomEmoji } from '@letopeiras/shared';
import { errorMessage } from '../../lib/api';
import { fileUrl } from '../../lib/attachments';
import { normalize } from '../../lib/emoji';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { useSession } from '../../state/session';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FieldLabel, IconButton, Segmented } from '../ui/controls';

type Kind = CustomEmoji['kind'];

const KINDS: { value: Kind; label: string }[] = [
  { value: 'emoji', label: 'Emoji' },
  { value: 'sticker', label: 'Figurinha' },
];

/** "Gato Feliz.png" → "gato_feliz" */
const nameFromFile = (fileName: string) =>
  normalize(fileName.replace(/\.\w+$/, ''))
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, LIMITS.customEmojiNameMax);

/** The group's own emojis and stickers: anyone adds, whoever added (or an admin) deletes. */
export function EmojiSettings() {
  const { api, chat } = useSession();
  const me = useStore(chat.store, (s) => s.me);
  const users = useStore(chat.store, (s) => s.users);
  const emojis = useStore(chat.store, (s) => s.emojis);
  const [kind, setKind] = useState<Kind>('emoji');
  const [file, setFile] = useState<File | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [deleting, setDeleting] = useState<CustomEmoji | null>(null);

  const preview = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);
  useEffect(() => () => void (preview && URL.revokeObjectURL(preview)), [preview]);

  const valid = createCustomEmojiQuerySchema.safeParse({ name, kind }).success;
  const sorted = Object.values(emojis).sort((a, b) => a.name.localeCompare(b.name));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file || busy) return;
    setBusy(true);
    try {
      await api.addEmoji(file, { name, kind });
      setFile(null);
      setName('');
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (emoji: CustomEmoji) => {
    try {
      await api.deleteEmoji(emoji.id);
    } catch (err) {
      showToast(errorMessage(err));
    }
  };

  const list = (listed: Kind, label: string, max: number) => {
    const items = sorted.filter((e) => e.kind === listed);
    return (
      <>
        <FieldLabel>
          {label} — {items.length}/{max}
        </FieldLabel>
        {items.length === 0 && <p className="settings-empty">Nada aqui ainda.</p>}
        <div className={`custom-emoji-list ${listed}`}>
          {items.map((emoji) => {
            const author = emoji.createdBy === null ? undefined : users[emoji.createdBy];
            const canDelete = me?.isAdmin || emoji.createdBy === me?.id;
            return (
              <div
                key={emoji.id}
                className="custom-emoji-card"
                title={author ? `Adicionado por ${author.displayName}` : undefined}
              >
                <img src={fileUrl(emoji.url)} alt="" draggable={false} />
                <span className="custom-emoji-name">:{emoji.name}:</span>
                {canDelete && (
                  <IconButton
                    icon="trash"
                    size={14}
                    danger
                    label={`Apagar :${emoji.name}:`}
                    onClick={() => setDeleting(emoji)}
                  />
                )}
              </div>
            );
          })}
        </div>
      </>
    );
  };

  return (
    <>
      <h2 className="settings-title">Emojis e figurinhas</h2>
      <p className="settings-text">
        O que você adicionar vale para todo mundo do grupo. Emojis entram no texto e nas reações;
        figurinhas vão sozinhas, em tamanho grande.
      </p>
      <form className="custom-emoji-form" onSubmit={(e) => void submit(e)}>
        <label className="custom-emoji-pick" title="Escolher imagem">
          {preview ? <img src={preview} alt="" /> : <span>Escolher imagem</span>}
          <input
            type="file"
            hidden
            aria-label="Imagem"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => {
              const picked = e.target.files?.[0];
              e.target.value = '';
              if (!picked) return;
              if (picked.size > LIMITS.customEmojiMaxBytes) {
                showToast('A imagem pode ter até 5 MB.');
                return;
              }
              setFile(picked);
              if (!name) setName(nameFromFile(picked.name));
            }}
          />
        </label>
        <div className="custom-emoji-fields">
          <div className="field">
            <FieldLabel>TIPO</FieldLabel>
            <Segmented value={kind} options={KINDS} onChange={setKind} />
          </div>
          <div className="field">
            <FieldLabel htmlFor="emoji-name">NOME</FieldLabel>
            <input
              id="emoji-name"
              className="input"
              value={name}
              maxLength={LIMITS.customEmojiNameMax}
              spellCheck={false}
              placeholder="topeira_feliz"
              onChange={(e) =>
                setName(
                  normalize(e.target.value)
                    .replace(/\s/g, '_')
                    .replace(/[^a-z0-9_]/g, ''),
                )
              }
            />
            <div className="field-hint">
              Letras, números e _ (mínimo {LIMITS.customEmojiNameMin}). Usa-se como :
              {name || 'nome'}:
            </div>
          </div>
          <button type="submit" className="button primary" disabled={!file || !valid || busy}>
            {busy ? 'Enviando…' : 'Adicionar'}
          </button>
        </div>
      </form>
      {list('emoji', 'EMOJIS', LIMITS.customEmojis)}
      {list('sticker', 'FIGURINHAS', LIMITS.customStickers)}

      {deleting && (
        <ConfirmDialog
          title={`Apagar :${deleting.name}:`}
          confirmLabel="Apagar"
          danger
          onCancel={() => setDeleting(null)}
          onConfirm={() => {
            const emoji = deleting;
            setDeleting(null);
            void remove(emoji);
          }}
        >
          <p>Onde ele já foi usado, vai aparecer só o texto :{deleting.name}:.</p>
        </ConfirmDialog>
      )}
    </>
  );
}
