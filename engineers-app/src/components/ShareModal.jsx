import { useState } from 'react';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 440, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

// Owner-only: invites people by email to the project currently being
// edited. An invited collaborator just needs their own regular Lamsa
// account — they ride on the owner's Engineers subscription for this one
// project rather than needing their own (enforced server-side in
// api/me.js; this UI only reflects that choice).
export default function ShareModal({ projectId, collaborators, onInvite, onRemove, onClose, t }) {
  const [emailInput, setEmailInput] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  async function handleInvite() {
    const trimmed = emailInput.trim();
    if (!trimmed) return;
    setBusy(true);
    setError(null);
    const result = await onInvite(trimmed);
    setBusy(false);
    if (!result.ok) { setError(result.error); return; }
    setEmailInput('');
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 6 }}>{t('Share this project')}</h2>
        <p style={{ color: '#6b7280', fontSize: 13, marginBottom: 16 }}>
          {t("Anyone you add can open and edit this project with their own Lamsa account — they don't need their own Engineers subscription.")}
        </p>

        {!projectId ? (
          <p style={{ color: '#b45309', fontSize: 13, marginBottom: 16 }}>{t('Save the project first, then share it.')}</p>
        ) : (
          <>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <input
                type="email"
                value={emailInput}
                onChange={(e) => setEmailInput(e.target.value)}
                placeholder={t("Colleague's email")}
                style={{ flex: 1, padding: '10px 12px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 14 }}
              />
              <button
                type="button"
                onClick={handleInvite}
                disabled={busy || !emailInput.trim()}
                style={{ background: '#c9a96e', color: '#1b1e22', border: 'none', padding: '10px 16px', borderRadius: 8, fontWeight: 800, fontSize: 13, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}
              >
                {t('Invite')}
              </button>
            </div>
            {error && <div style={{ color: '#e05555', fontSize: 12.5, marginBottom: 12 }}>{error}</div>}

            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: '#6b7280', marginBottom: 8 }}>{t('People with access')}</div>
              {(!collaborators || collaborators.length === 0) ? (
                <div style={{ fontSize: 13, color: '#9ca3af' }}>{t('Nobody else yet.')}</div>
              ) : (
                <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                  {collaborators.map((email) => (
                    <li key={email} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '8px 0', borderBottom: '1px solid #f3f4f6', fontSize: 13.5 }}>
                      <span>{email}</span>
                      <button
                        type="button"
                        onClick={() => onRemove(email)}
                        style={{ fontSize: 12, color: '#e05555', background: 'none', border: 'none', cursor: 'pointer' }}
                      >
                        {t('Remove')}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        <button
          type="button"
          onClick={onClose}
          style={{ marginTop: 20, width: '100%', background: '#fff', color: '#374151', border: '1px solid #d1d5db', padding: 12, borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
        >
          {t('Close')}
        </button>
      </div>
    </div>
  );
}
