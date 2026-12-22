import { useState } from 'react';
import { computeStructuralEstimate, DEFAULT_SOIL_BEARING_KPA, DRAWN_FOOTING_WIDTH_M } from '../lib/structuralEstimate.js';
import { computeLintelSchedule } from '../lib/lintelEstimate.js';
import { floorLabel } from '../lib/planGeometry.js';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 680, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

function fmt(n, d = 1) {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}

export default function StructuralReportModal({ rooms, walls, wallHeight, t, onClose }) {
  const [soilBearing, setSoilBearing] = useState(DEFAULT_SOIL_BEARING_KPA);
  const soilBearingKpa = Number(soilBearing) > 0 ? Number(soilBearing) : DEFAULT_SOIL_BEARING_KPA;
  const floors = computeStructuralEstimate(rooms, wallHeight, soilBearingKpa);
  const lintels = computeLintelSchedule(rooms, walls, wallHeight, t);

  return (
    <div style={overlayStyle} onClick={onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 10 }}>{t('Structural Estimate')}</h2>

        <div style={{ background: '#fff7ed', border: '1px solid #fdba74', borderRadius: 10, padding: '10px 12px', marginBottom: 16, fontSize: 12.5, color: '#9a3412', fontWeight: 700 }}>
          {t('Preliminary estimate only, using typical/representative load and soil values — not a substitute for a licensed structural engineer\'s review and calculations.')}
        </div>

        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: '#374151', marginBottom: 4, flexWrap: 'wrap' }}>
          {t('Assumed soil bearing capacity (kPa)')}
          <input
            type="number"
            min="1"
            value={soilBearing}
            onChange={(e) => setSoilBearing(e.target.value)}
            style={{ width: 90, padding: '6px 8px', borderRadius: 6, border: '1px solid #d1d5db', fontSize: 13 }}
          />
        </label>
        <p style={{ fontSize: 12, color: '#9ca3af', marginTop: 0, marginBottom: 18 }}>
          {t('Replace with your actual geotechnical report value for this site — this default is only a common placeholder for ordinary firm soil.')}
        </p>

        {floors.map((f) => (
          <div key={f.floor} style={{ marginBottom: 20 }}>
            <h3 style={{ fontSize: 14, fontWeight: 800, color: '#1b1e22', marginBottom: 8 }}>{floorLabel(f.floor, t)}</h3>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'start', color: '#6b7280', borderBottom: '1px solid #e5e7eb' }}>
                  <th style={{ padding: '6px 8px' }}>{t('Room')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Area (m²)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Slab load (kN)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Wall load (kN/m)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Required footing width (m)')}</th>
                </tr>
              </thead>
              <tbody>
                {f.rooms.map((r) => (
                  <tr key={r.roomId} style={{ borderBottom: '1px solid #f3f4f6' }}>
                    <td style={{ padding: '6px 8px' }}>{r.name}</td>
                    <td style={{ padding: '6px 8px' }}>{fmt(r.areaM2)}</td>
                    <td style={{ padding: '6px 8px' }}>
                      {fmt(r.slabLoadKn)}
                      {r.accumulatedAboveKn > 0.05 && (
                        <div style={{ fontSize: 10.5, color: '#9ca3af', fontWeight: 400, marginTop: 2 }}>
                          {t('+ {v} kN from floor(s) above').replace('{v}', fmt(r.accumulatedAboveKn))}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px' }}>
                      {fmt(r.wallLoadKnPerM, 2)}
                      {r.bySide && (
                        <div style={{ fontSize: 10.5, color: '#9ca3af', fontWeight: 400, marginTop: 2 }}>
                          {r.bySide.isOneWay
                            ? t('one-way span — long walls {v}, short walls ~0').replace('{v}', fmt(r.wallLoadKnPerM, 2))
                            : t('top/bottom {tb} · left/right {lr}').replace('{tb}', fmt(r.bySide.top, 2)).replace('{lr}', fmt(r.bySide.left, 2))}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '6px 8px', color: r.exceedsDrawnFooting ? '#b45309' : 'inherit', fontWeight: r.exceedsDrawnFooting ? 700 : 400 }}>
                      {fmt(r.requiredFootingWidthM, 2)}
                      {r.exceedsDrawnFooting ? ' ⚠' : ''}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6 }}>
              {t('Total load: {load} kN over {area} m² footprint').replace('{load}', fmt(f.totalLoadKn)).replace('{area}', fmt(f.footprintAreaM2))}
            </div>
          </div>
        ))}

        {floors.some((f) => f.rooms.some((r) => r.exceedsDrawnFooting)) && (
          <p style={{ fontSize: 12, color: '#b45309', marginBottom: 16 }}>
            {t('⚠ marks a room whose estimated required footing width exceeds the {width} m footing this app currently draws.').replace('{width}', fmt(DRAWN_FOOTING_WIDTH_M, 2))}
          </p>
        )}

        {lintels.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <h3 style={{ fontSize: 14, fontWeight: 800, color: '#1b1e22', marginBottom: 4 }}>{t('Lintels / Beams over Openings')}</h3>
            <p style={{ fontSize: 12, color: '#9ca3af', marginTop: 0, marginBottom: 8 }}>
              {t('Conservative: assumes the full wall/slab load bears directly on the lintel, with no relieving arch — errs toward a larger lintel, not a smaller one. Suggested depth is a common rule of thumb (span/{ratio}), not a material-specific design.').replace('{ratio}', '10')}
            </p>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr style={{ textAlign: 'start', color: '#6b7280', borderBottom: '1px solid #e5e7eb' }}>
                  <th style={{ padding: '6px 8px' }}>{t('Tag')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Floor')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Location')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Span (m)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Moment (kN·m)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Shear (kN)')}</th>
                  <th style={{ padding: '6px 8px' }}>{t('Suggested depth (m)')}</th>
                </tr>
              </thead>
              <tbody>
                {lintels.map((l) => (
                  <tr key={l.id} style={{ borderBottom: '1px solid #f3f4f6' }}>
                    <td style={{ padding: '6px 8px', fontWeight: 800 }}>{l.tag}</td>
                    <td style={{ padding: '6px 8px' }}>{floorLabel(l.floor, t)}</td>
                    <td style={{ padding: '6px 8px' }}>{l.location}</td>
                    <td style={{ padding: '6px 8px' }}>{fmt(l.span, 2)}</td>
                    <td style={{ padding: '6px 8px' }}>{fmt(l.momentKnm, 2)}</td>
                    <td style={{ padding: '6px 8px' }}>{fmt(l.shearKn, 2)}</td>
                    <td style={{ padding: '6px 8px' }}>{fmt(l.suggestedDepthM, 2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          style={{ marginTop: 4, width: '100%', background: '#c9a96e', color: '#1b1e22', border: 'none', padding: 12, borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: 'pointer' }}
        >
          {t('Close')}
        </button>
      </div>
    </div>
  );
}
