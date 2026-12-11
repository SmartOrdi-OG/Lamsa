import { computeClashes } from '../lib/clashDetection.js';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 560, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

export default function ClashReportModal({ rooms, walls, columns, stairs, wallHeight, standard, t, onClose }) {
  const issues = computeClashes(rooms, walls, columns, stairs, wallHeight, t, standard);

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 16 }}>{t('Design Check')}</h2>

        {issues.length === 0 ? (
          <p style={{ color: '#1a7f37', fontSize: 14, fontWeight: 700 }}>
            {t('No issues found — your design looks clean.')}
          </p>
        ) : (
          <>
            <p style={{ color: '#6b7280', fontSize: 13, marginBottom: 14 }}>
              {t('For review — not necessarily mistakes (e.g. an embedded column is often intentional).')}
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, fontSize: 14, color: '#374151' }}>
              {issues.map((issue, i) => (
                <li key={i} style={{ padding: '10px 0', borderBottom: i < issues.length - 1 ? '1px solid #f3f4f6' : 'none' }}>
                  {issue.message}
                </li>
              ))}
            </ul>
          </>
        )}

        <button
          type="button"
          onClick={onClose}
          style={{ marginTop: 20, width: '100%', background: '#c9a96e', color: '#1b1e22', border: 'none', padding: 12, borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: 'pointer' }}
        >
          {t('Close')}
        </button>
      </div>
    </div>
  );
}
