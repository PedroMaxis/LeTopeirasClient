import { useState } from 'react';
import type { PasswordResetResponse, User } from '@letopeiras/shared';
import { errorMessage } from '../../lib/api';
import { formatTimestamp } from '../../lib/format';
import { nameColor } from '../../lib/roles';
import { useStore } from '../../lib/store';
import { showToast } from '../../lib/toast';
import { useSession } from '../../state/session';
import { Avatar } from '../ui/Avatar';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { FieldLabel, IconButton } from '../ui/controls';

/** Who has which tag (clicking a chip toggles it), password reset codes and removing people. */
export function AdminMembers() {
  const { api, chat } = useSession();
  const [resetting, setResetting] = useState<User | null>(null);
  const [removing, setRemoving] = useState<User | null>(null);
  const users = useStore(chat.store, (s) => s.users);
  const roles = useStore(chat.store, (s) => s.roles);

  const everyone = Object.values(users).sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'pt-BR'),
  );
  const members = everyone.filter((u) => !u.disabled);
  const removed = everyone.filter((u) => u.disabled);

  // What changed comes back through the gateway.
  const attempt = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (err) {
      showToast(errorMessage(err));
    }
  };

  const toggle = (user: User, roleId: number) => {
    const roleIds = user.roleIds.includes(roleId)
      ? user.roleIds.filter((id) => id !== roleId)
      : [...user.roleIds, roleId];
    return attempt(() => api.setUserRoles(user.id, roleIds));
  };

  return (
    <>
      <h2 className="settings-title">Membros</h2>
      {roles.length === 0 && (
        <p className="settings-text">Crie uma tag em "Tags" para poder dar ela para alguém.</p>
      )}
      <div className="admin-list">
        {members.map((user) => (
          <div key={user.id} className="admin-row member-row">
            <Avatar user={user} size={32} />
            <div className="member-row-names">
              <span className="admin-row-name" style={{ color: nameColor(user, roles) }}>
                {user.displayName}
                {user.isAdmin && <span className="admin-badge">ADMIN</span>}
              </span>
              <span className="admin-row-sub">@{user.username}</span>
            </div>
            <div className="tag-chips">
              {roles.map((role) => {
                const has = user.roleIds.includes(role.id);
                return (
                  <button
                    type="button"
                    key={role.id}
                    className={`tag-chip ${has ? 'on' : ''}`}
                    style={has ? { borderColor: role.color, color: role.color } : undefined}
                    aria-pressed={has}
                    title={has ? `Tirar ${role.name}` : `Dar ${role.name}`}
                    onClick={() => void toggle(user, role.id)}
                  >
                    <span className="tag-dot" style={{ background: role.color }} />
                    {role.name}
                  </button>
                );
              })}
            </div>
            {!user.isAdmin && (
              <>
                <IconButton
                  icon="key"
                  size={16}
                  label={`Redefinir a senha de ${user.displayName}`}
                  onClick={() => setResetting(user)}
                />
                <IconButton
                  icon="trash"
                  size={16}
                  danger
                  label={`Remover ${user.displayName} do grupo`}
                  onClick={() => setRemoving(user)}
                />
              </>
            )}
          </div>
        ))}
      </div>

      {removed.length > 0 && (
        <>
          <FieldLabel>REMOVIDOS DO GRUPO</FieldLabel>
          <div className="admin-list">
            {removed.map((user) => (
              <div key={user.id} className="admin-row member-row">
                <Avatar user={user} size={32} />
                <div className="member-row-names">
                  <span className="admin-row-name">{user.displayName}</span>
                  <span className="admin-row-sub">@{user.username}</span>
                </div>
                <button
                  type="button"
                  className="button secondary small member-row-restore"
                  onClick={() => void attempt(() => api.restoreMember(user.id))}
                >
                  Trazer de volta
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {resetting && <PasswordResetDialog user={resetting} onClose={() => setResetting(null)} />}
      {removing && (
        <ConfirmDialog
          title={`Remover ${removing.displayName} do grupo`}
          confirmLabel="Remover"
          danger
          onCancel={() => setRemoving(null)}
          onConfirm={() => {
            const user = removing;
            setRemoving(null);
            void attempt(() => api.removeMember(user.id));
          }}
        >
          <p>
            A conta @{removing.username} é desconectada e não consegue mais entrar. As mensagens
            continuam no chat, e você pode trazer a pessoa de volta depois.
          </p>
        </ConfirmDialog>
      )}
    </>
  );
}

/** Confirms, then shows the one-time code (the server keeps only its hash). */
function PasswordResetDialog({ user, onClose }: { user: User; onClose(): void }) {
  const { api } = useSession();
  const [reset, setReset] = useState<PasswordResetResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const generate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      setReset(await api.createPasswordReset(user.id));
    } catch (err) {
      showToast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      showToast('Código copiado.', 'info');
    } catch (err) {
      showToast(`Não foi possível copiar: ${errorMessage(err)}`);
    }
  };

  if (!reset) {
    return (
      <ConfirmDialog
        title={`Redefinir a senha de ${user.displayName}`}
        confirmLabel={busy ? 'Gerando…' : 'Gerar código'}
        onCancel={onClose}
        onConfirm={() => void generate()}
      >
        <p>
          Você recebe um código para mandar por fora (WhatsApp, por exemplo). Com ele,{' '}
          {user.displayName} escolhe uma senha nova na tela de login. A senha atual continua valendo
          até o código ser usado.
        </p>
      </ConfirmDialog>
    );
  }
  return (
    <ConfirmDialog
      title={`Código de ${user.displayName}`}
      confirmLabel="Copiar código"
      cancelLabel="Fechar"
      onCancel={onClose}
      onConfirm={() => void copy(reset.code)}
    >
      <p>
        <code className="invite-code">{reset.code}</code>
      </p>
      <p>
        Na tela de login: <strong>Esqueci minha senha</strong>. O usuário é{' '}
        <strong>@{user.username}</strong>. O código vale uma vez, até{' '}
        {formatTimestamp(reset.expiresAt)}, e não aparece de novo depois que você fechar.
      </p>
    </ConfirmDialog>
  );
}
