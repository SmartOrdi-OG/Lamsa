import { useEffect, useRef, useState } from 'react';

const overlayStyle = {
  position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', zIndex: 9999,
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20, overflowY: 'auto'
};
const cardStyle = {
  position: 'relative', background: '#fff', borderRadius: 16, padding: '24px 22px',
  maxWidth: 480, width: '100%', maxHeight: '85vh', overflowY: 'auto', textAlign: 'start',
  boxShadow: '0 30px 70px -25px rgba(0,0,0,0.5)'
};

// Mirrors PhotoRealModal's capture-from-viewport pattern, but the capture
// here is a scripted recording that runs over several seconds instead of
// an instant snapshot, so this modal needs its own idle/recording/done
// states and a progress readout rather than a single "generate" click.
export default function VideoWalkthroughModal({ onStart, onCancel, onClose, saveOrShareBlob, filenameBase, t }) {
  const [phase, setPhase] = useState('idle'); // idle | recording | done | error
  const [progress, setProgress] = useState(null); // {kind, roomNumber, roomTotal, elapsedMs, totalMs}
  const [error, setError] = useState(null);
  const [videoUrl, setVideoUrl] = useState(null);
  const [saveState, setSaveState] = useState('idle'); // idle | saving | saved | error
  const [saveError, setSaveError] = useState(null);
  const videoUrlRef = useRef(null);
  const blobRef = useRef(null);
  const extensionRef = useRef('webm');

  useEffect(() => () => {
    if (videoUrlRef.current) URL.revokeObjectURL(videoUrlRef.current);
  }, []);

  async function handleStart() {
    setPhase('recording');
    setError(null);
    setProgress(null);
    try {
      const { blob, mimeType } = await onStart({ onProgress: setProgress });
      blobRef.current = blob;
      extensionRef.current = mimeType && mimeType.includes('mp4') ? 'mp4' : 'webm';
      const url = URL.createObjectURL(blob);
      videoUrlRef.current = url;
      setVideoUrl(url);
      setPhase('done');
    } catch (e) {
      const message = e && e.message;
      if (message === 'cancelled') { setPhase('idle'); return; }
      // These are the only messages Viewport3D's startWalkthroughRecording
      // actually throws (see its Promise rejections) — translate the ones
      // a user could plausibly hit, and fall back to the raw message for
      // anything else rather than hiding real diagnostic info.
      const knownMessages = {
        'This browser cannot record video': t('This browser cannot record video'),
        'A recording is already in progress': t('A recording is already in progress'),
        'Recording produced an empty video': t('Recording produced an empty video'),
      };
      setError((message && knownMessages[message]) || message || t('Recording failed'));
      setPhase('error');
    }
  }

  function handleCancel() {
    onCancel();
  }

  // Prefers the native save-to-Photos-library path (window.LamsaMedia,
  // only present inside the iOS Capacitor app — see
  // ../../../iap-bridge/src/main.js) over the generic saveOrShareBlob
  // every other export already uses: that path turned out not to reliably
  // offer a real "Save Video" destination for a Blob inside this app's
  // WKWebView, so a saved video could silently never reach Photos at all.
  // Falls back to saveOrShareBlob outside Capacitor, or if the native
  // save itself fails for some reason — the user can still pick a
  // destination manually from the share sheet rather than being stuck.
  async function handleSave() {
    if (!blobRef.current) return;
    const filename = `${filenameBase}.${extensionRef.current}`;
    if (window.isCapacitorApp && window.LamsaMedia && window.LamsaMedia.saveVideo) {
      setSaveState('saving');
      setSaveError(null);
      const result = await window.LamsaMedia.saveVideo(blobRef.current, filename);
      if (result.ok) { setSaveState('saved'); return; }
      setSaveState('error');
      setSaveError(result.error || t('Could not save the video'));
      return;
    }
    saveOrShareBlob(blobRef.current, filename);
  }

  function handleShareInstead() {
    if (blobRef.current) saveOrShareBlob(blobRef.current, `${filenameBase}.${extensionRef.current}`);
  }

  const pct = progress && progress.totalMs ? Math.min(100, Math.round((progress.elapsedMs / progress.totalMs) * 100)) : 0;

  return (
    <div style={overlayStyle} onClick={phase === 'recording' ? undefined : onClose}>
      <div style={cardStyle} onClick={(e) => e.stopPropagation()}>
        <h2 style={{ fontSize: 18, fontWeight: 900, marginTop: 0, marginBottom: 6 }}>{t('Video Walkthrough')}</h2>
        <p style={{ color: '#6b7280', fontSize: 13, marginBottom: 16 }}>
          {t('Records an automatic flythrough of your design — an aerial view, then a tour room by room.')}
        </p>

        {phase === 'idle' && (
          <button
            type="button"
            onClick={handleStart}
            style={{ width: '100%', background: '#c9a96e', color: '#1b1e22', border: 'none', padding: 12, borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: 'pointer' }}
          >
            {t('Start recording')}
          </button>
        )}

        {phase === 'recording' && (
          <div>
            <p style={{ fontSize: 13, color: '#374151', marginBottom: 10 }}>
              {progress ? roomProgressLabel(progress, t) : t('Starting…')}
            </p>
            <div style={{ height: 8, borderRadius: 4, background: '#f3f4f6', overflow: 'hidden', marginBottom: 16 }}>
              <div style={{ height: '100%', width: `${pct}%`, background: '#c9a96e', transition: 'width 0.2s linear' }} />
            </div>
            <button
              type="button"
              onClick={handleCancel}
              style={{ width: '100%', background: '#fff', color: '#374151', border: '1px solid #d1d5db', padding: 12, borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer' }}
            >
              {t('Cancel')}
            </button>
          </div>
        )}

        {phase === 'done' && videoUrl && (
          <div>
            {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
            <video src={videoUrl} controls style={{ width: '100%', borderRadius: 10, marginBottom: 16, background: '#000' }} />
            <button
              type="button"
              onClick={handleSave}
              disabled={saveState === 'saving'}
              style={{ width: '100%', background: '#c9a96e', color: '#1b1e22', border: 'none', padding: 12, borderRadius: 10, fontWeight: 800, fontSize: 14, cursor: 'pointer', marginBottom: 10, opacity: saveState === 'saving' ? 0.6 : 1 }}
            >
              {saveState === 'saving' ? t('Saving…') : t('Save video')}
            </button>
            {saveState === 'saved' && (
              <p style={{ color: '#1a7f37', fontSize: 12.5, marginBottom: 10 }}>{t('Saved to your Photos library')}</p>
            )}
            {saveState === 'error' && (
              <div style={{ marginBottom: 10 }}>
                <p style={{ color: '#e05555', fontSize: 12.5, marginBottom: 6 }}>{saveError}</p>
                <button
                  type="button"
                  onClick={handleShareInstead}
                  style={{ width: '100%', background: '#fff', color: '#374151', border: '1px solid #d1d5db', padding: 10, borderRadius: 10, fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
                >
                  {t('Share instead')}
                </button>
              </div>
            )}
          </div>
        )}

        {phase === 'error' && (
          <div style={{ color: '#e05555', fontSize: 13, marginBottom: 16 }}>{error}</div>
        )}

        <button
          type="button"
          onClick={onClose}
          disabled={phase === 'recording'}
          style={{ marginTop: 10, width: '100%', background: '#fff', color: '#374151', border: '1px solid #d1d5db', padding: 12, borderRadius: 10, fontWeight: 700, fontSize: 14, cursor: 'pointer', opacity: phase === 'recording' ? 0.5 : 1 }}
        >
          {t('Close')}
        </button>
      </div>
    </div>
  );
}

// Each waypoint from walkthrough.js is tagged with its own kind ('aerial'
// | 'doorway' | 'room') and, for door/room waypoints, its 1-based position
// out of the true room count — Viewport3D just forwards those tags as-is,
// so this never has to reverse-engineer a room number from a raw waypoint
// index (which broke once a door-connected room started producing two
// waypoints — a doorway pause, then its spin — instead of one).
function roomProgressLabel(progress, t) {
  if (progress.kind !== 'room' && progress.kind !== 'doorway') return t('Aerial view');
  return t('Room {n} of {total}').replace('{n}', String(progress.roomNumber)).replace('{total}', String(progress.roomTotal));
}
