import { useEffect, useState } from 'react';
import { listProjectVersions } from '../api/client.js';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 480, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

// Owner and collaborators alike can view/restore — same full read/write
// parity the sharing feature already promises everywhere else, no
// special-casing needed here. onRestore (a callback into EditorView,
// not a direct API call from here) is what actually reloads the
// restored project into the live canvas via actions.setProject, since
// this modal has no access to that reducer itself.
export default function VersionHistoryModal({ projectId, ownerEmail, onRestore, onClose, t }) {
  const [versions, setVersions] = useState(null); // null = loading
  const [loadError, setLoadError] = useState(null);
  const [confirmIndex, setConfirmIndex] = useState(null);
  const [restoringIndex, setRestoringIndex] = useState(null);
  const [restoreError, setRestoreError] = useState(null);

  useEffect(() => {
    if (!projectId) return;
    let cancelled = false;
    listProjectVersions(projectId, ownerEmail).then((result) => {
      if (cancelled) return;
      if (!result.ok || !result.data) {
        setLoadError((result.data && result.data.error) || t('Failed to load version history'));
        setVersions([]);
        return;
      }
      setVersions(result.data.versions || []);
    });
    return () => { cancelled = true; };
  }, [projectId, ownerEmail]);

  async function handleRestore(index) {
    setRestoringIndex(index);
    setRestoreError(null);
    const result = await onRestore(index);
    setRestoringIndex(null);
    if (!result.ok) { setRestoreError(result.error); return; }
    onClose();
  }

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 6 }}>{t('Version History')}</h2>
        <p style={{ color: '#6b7280', fontSize: 13, marginBottom: 16 }}>
          {t('Only your last {n} saves are kept — older ones are dropped automatically.').replace('{n}', '20')}
        </p>

        {!projectId ? (
          <p style={{ color: '#b45309', fontSize: 13, marginBottom: 16 }}>{t('Save the project first, then view its version history.')}</p>
        ) : (
          <>
            {versions === null && <p style={{ color: '#9ca3af', fontSize: 13 }}>{t('Loading…')}</p>}
            {loadError && <div style={{ color: '#e05555', fontSize: 12.5, marginBottom: 12 }}>{loadError}</div>}
            {versions && versions.length === 0 && !loadError && (
              <p style={{ color: '#9ca3af', fontSize: 13 }}>{t('No earlier versions yet — they appear here after you save again.')}</p>
            )}
            {restoreError && <div style={{ color: '#e05555', fontSize: 12.5, marginBottom: 12 }}>{restoreError}</div>}
            {versions && versions.length > 0 && (
              <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
                {versions.map((v) => (
                  <li key={v.index} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderBottom: '1px solid #f3f4f6' }}>
                    <span style={{ fontSize: 13, color: '#374151' }}>
                      {new Date(v.updatedAt).toLocaleString()}
                      {v.lastEditedBy ? ` · ${t('by {email}').replace('{email}', v.lastEditedBy)}` : ''}
                    </span>
                    {confirmIndex === v.index ? (
                      <span style={{ display: 'flex', gap: 6, flex: '0 0 auto' }}>
                        <button
                          type="button"
                          onClick={() => handleRestore(v.index)}
                          disabled={restoringIndex === v.index}
                          style={{ fontSize: 12, color: '#fff', background: '#b45309', border: 'none', borderRadius: 6, padding: '6px 10px', cursor: 'pointer', opacity: restoringIndex === v.index ? 0.6 : 1, whiteSpace: 'nowrap' }}
                        >
                          {restoringIndex === v.index ? t('Restoring…') : t('Confirm restore')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmIndex(null)}
                          style={{ fontSize: 12, color: '#374151', background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, padding: '6px 10px', cursor: 'pointer' }}
                        >
                          {t('Cancel')}
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmIndex(v.index)}
                        style={{ fontSize: 12, color: '#374151', background: '#fff', border: '1px solid #d1d5db', borderRadius: 6, padding: '6px 10px', cursor: 'pointer', flex: '0 0 auto' }}
                      >
                        {t('Restore')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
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
