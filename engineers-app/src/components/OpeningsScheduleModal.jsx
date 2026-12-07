import { computeOpeningsSchedule } from '../lib/scheduleExport.js';
import { floorLabel } from '../lib/planGeometry.js';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 640, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

export default function OpeningsScheduleModal({ rooms, walls, wallHeight, t, onClose }) {
  const rows = computeOpeningsSchedule(rooms, walls, wallHeight, t);

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 16 }}>{t('Door & Window Schedule')}</h2>

        {rows.length === 0 ? (
          <p style={{ color: '#6b7280', fontSize: 14 }}>{t('No doors or windows in this project yet.')}</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid #e5e7eb', textAlign: 'start' }}>
                <th style={{ padding: '6px 8px' }}>{t('Tag')}</th>
                <th style={{ padding: '6px 8px' }}>{t('Type')}</th>
                <th style={{ padding: '6px 8px' }}>{t('Location')}</th>
                <th style={{ padding: '6px 8px' }}>{t('Floor')}</th>
                <th style={{ padding: '6px 8px' }}>{t('Width')}</th>
                <th style={{ padding: '6px 8px' }}>{t('Height')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                  <td style={{ padding: '6px 8px', fontWeight: 800 }}>{r.tag}</td>
                  <td style={{ padding: '6px 8px' }}>{r.kind === 'door' ? t('Door') : t('Window')}</td>
                  <td style={{ padding: '6px 8px' }}>{r.location}</td>
                  <td style={{ padding: '6px 8px' }}>{floorLabel(r.floor, t)}</td>
                  <td style={{ padding: '6px 8px' }}>{r.width.toFixed(2)} m</td>
                  <td style={{ padding: '6px 8px' }}>{r.height.toFixed(2)} m</td>
                </tr>
              ))}
            </tbody>
          </table>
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
