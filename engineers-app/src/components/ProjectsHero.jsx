// Purely decorative, text-free (so it needs no new i18n strings) animated
// line-drawing of an isometric 4-room floor plan — fills the empty space
// on the Projects list page's left side with something that reads as
// "architectural design" rather than a plain blank panel. pathLength="1"
// on each path normalizes it to one abstract unit regardless of its real
// geometry, so the stroke-dasharray/-dashoffset draw-in animation below
// doesn't need each path's actual pixel length computed by hand.
const strokeProps = { fill: 'none', stroke: '#c9a96e', strokeWidth: 2.2, strokeLinejoin: 'round', strokeLinecap: 'round' };

export default function ProjectsHero() {
  return (
    <div
      style={{
        position: 'relative', width: '100%', height: '100%', minHeight: 320,
        display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden',
        background: 'radial-gradient(circle at 50% 42%, #fbf6ec 0%, #f3ede0 55%, #ece4d4 100%)'
      }}
    >
      <style>{`
        @keyframes lamsa-hero-draw {
          0%   { stroke-dashoffset: 1; }
          30%  { stroke-dashoffset: 0; }
          80%  { stroke-dashoffset: 0; }
          100% { stroke-dashoffset: 1; }
        }
        @keyframes lamsa-hero-fill {
          0%   { opacity: 0; }
          38%  { opacity: 0.16; }
          80%  { opacity: 0.16; }
          100% { opacity: 0; }
        }
        .lamsa-hero-wall { stroke-dasharray: 1; stroke-dashoffset: 1; animation: lamsa-hero-draw 7s ease-in-out infinite; }
        .lamsa-hero-room { animation: lamsa-hero-fill 7s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .lamsa-hero-wall, .lamsa-hero-room { animation: none; stroke-dashoffset: 0; opacity: 0.12; }
        }
      `}</style>
      <svg viewBox="0 0 300 220" width="68%" style={{ maxWidth: 320, overflow: 'visible' }} aria-hidden="true">
        {/* Four isometric rooms sharing a center point, same diamond-grid
            projection the 3D dollhouse view itself renders from. */}
        <path className="lamsa-hero-room" style={{ animationDelay: '0.3s' }} fill="#c9a96e" d="M150,60 L200,88 L150,116 L100,88 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.5s' }} fill="#c9a96e" d="M200,88 L250,116 L200,144 L150,116 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.7s' }} fill="#c9a96e" d="M100,88 L150,116 L100,144 L50,116 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.9s' }} fill="#c9a96e" d="M150,116 L200,144 L150,172 L100,144 Z" />
        <path
          className="lamsa-hero-wall" pathLength="1" style={{ animationDelay: '0s' }}
          d="M150,60 L200,88 L250,116 L200,144 L150,172 L100,144 L50,116 L100,88 Z"
          {...strokeProps}
        />
        <path
          className="lamsa-hero-wall" pathLength="1" style={{ animationDelay: '1.3s' }}
          d="M200,88 L150,116 L100,144 M100,88 L150,116 L200,144"
          {...strokeProps}
        />
      </svg>
    </div>
  );
}
