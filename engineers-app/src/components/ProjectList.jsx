import { useEffect, useState } from 'react';
import ProjectsHero from './ProjectsHero.jsx';

export default function ProjectList({ projects, canCreate, onOpen, onCreate, onDelete, isRtl, t }) {
  // The animated hero panel is a nice-to-have, not a replacement for the
  // actual project list — on a narrow screen there's no room to spare for
  // a purely decorative half, so it's dropped entirely rather than stacked
  // above the list (which would just push the real content further down).
  const [isNarrow, setIsNarrow] = useState(() => (typeof window !== 'undefined' ? window.innerWidth < 860 : false));
  useEffect(() => {
    function onResize() { setIsNarrow(window.innerWidth < 860); }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  return (
    // direction:'ltr' pins the flex row to always lay out its two children
    // left-to-right physically (hero first = left, project list second =
    // right) — without this, a plain `display:flex` row flips its visual
    // order under the app's own `dir="rtl"` (set globally for Arabic),
    // putting the purely-decorative hero on the right and the actual
    // project list on the left, the opposite of the intended layout.
    // direction is reset back to the real page direction on the content
    // panel below so Arabic text inside it still reads correctly RTL.
    <div style={{ display: 'flex', minHeight: '100vh', fontFamily: 'sans-serif', direction: 'ltr' }}>
      {!isNarrow && (
        <div style={{ flex: '0 0 38%', maxWidth: 480, borderInlineEnd: '1px solid #e5e7eb' }}>
          <ProjectsHero />
        </div>
      )}
      <div style={{ flex: 1, minWidth: 0, maxWidth: 760, margin: '0 auto', padding: '40px 24px', width: '100%', direction: isRtl ? 'rtl' : 'ltr' }}>
        <a
          href="/lamsa-bilingual.html"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: '#6b7280', fontSize: 13, fontWeight: 700, textDecoration: 'none', marginBottom: 16 }}
        >
          ← {t('Back to Home')}
        </a>
        <div style={{ display: 'flex', flexWrap: 'wrap', rowGap: 10, justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
          <h1 style={{ fontSize: 22, fontWeight: 900 }}>{t('Your Projects')}</h1>
          {canCreate && (
            <button
              type="button"
              onClick={onCreate}
              style={{ background: '#c9a96e', color: '#1b1e22', border: 'none', padding: '10px 18px', borderRadius: 10, fontWeight: 800, cursor: 'pointer' }}
            >
              + {t('New Project')}
            </button>
          )}
        </div>

        {projects.length === 0 && (
          <div style={{ color: '#6b7280', textAlign: 'center', padding: 40 }}>{t('No projects yet — create your first one.')}</div>
        )}

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 14 }}>
          {projects.map((p) => (
            <div key={(p.isOwner ? 'own:' : 'shared:') + p.id} style={{ border: '1px solid #e5e7eb', borderRadius: 12, overflow: 'hidden', cursor: 'pointer', position: 'relative' }} onClick={() => onOpen(p)}>
              <div style={{ width: '100%', aspectRatio: '16 / 10', background: '#f3f4f6', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {p.thumbnail ? (
                  <img src={p.thumbnail} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                ) : (
                  <span style={{ fontSize: 11, color: '#c0c5cc' }}>{t('No preview yet')}</span>
                )}
                {!p.isOwner && (
                  <span style={{ position: 'absolute', top: 8, insetInlineStart: 8, background: 'rgba(27,30,34,0.75)', color: '#fff', fontSize: 10.5, fontWeight: 700, padding: '3px 8px', borderRadius: 999 }}>
                    {t('Shared with you')}
                  </span>
                )}
              </div>
              <div style={{ padding: 16 }}>
                <div style={{ fontWeight: 800, marginBottom: 4 }}>{p.name}</div>
                {!p.isOwner && p.ownerEmail && (
                  <div style={{ fontSize: 11.5, color: '#9ca3af', marginBottom: 4 }}>{t('Owned by {email}').replace('{email}', p.ownerEmail)}</div>
                )}
                <div style={{ fontSize: 12, color: '#9ca3af', marginBottom: 10 }}>{p.updatedAt ? new Date(p.updatedAt).toLocaleDateString() : ''}</div>
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onDelete(p); }}
                  style={{ fontSize: 12, color: '#e05555', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}
                >
                  {p.isOwner ? t('Delete') : t('Leave')}
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
