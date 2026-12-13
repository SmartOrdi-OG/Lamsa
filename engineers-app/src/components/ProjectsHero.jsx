// Purely decorative, text-free (so it needs no new i18n strings) animated
// isometric floor-plan drawing — fills the empty space on the Projects list
// page's left side with something that reads as "architectural design"
// rather than a plain blank panel. The roof/floor plan draws in first, then
// two shaded wall faces "grow" downward from its two front edges so the
// shape reads as an actual 3D massing block (matching the real 3D dollhouse
// view's look) instead of a flat line drawing. pathLength="1" on each
// stroked path normalizes it to one abstract unit regardless of its real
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
        @keyframes lamsa-hero-draw-walls {
          0%   { stroke-dashoffset: 1; }
          30%  { stroke-dashoffset: 1; }
          55%  { stroke-dashoffset: 0; }
          80%  { stroke-dashoffset: 0; }
          100% { stroke-dashoffset: 1; }
        }
        @keyframes lamsa-hero-fill {
          0%   { opacity: 0; }
          38%  { opacity: 0.16; }
          80%  { opacity: 0.16; }
          100% { opacity: 0; }
        }
        @keyframes lamsa-hero-fill-lit {
          0%   { opacity: 0; }
          45%  { opacity: 0; }
          65%  { opacity: 0.42; }
          80%  { opacity: 0.42; }
          100% { opacity: 0; }
        }
        @keyframes lamsa-hero-fill-shadow {
          0%   { opacity: 0; }
          45%  { opacity: 0; }
          65%  { opacity: 0.68; }
          80%  { opacity: 0.68; }
          100% { opacity: 0; }
        }
        .lamsa-hero-wall { stroke-dasharray: 1; stroke-dashoffset: 1; animation: lamsa-hero-draw 7s ease-in-out infinite; }
        .lamsa-hero-walledge { stroke-dasharray: 1; stroke-dashoffset: 1; animation: lamsa-hero-draw-walls 7s ease-in-out infinite; }
        .lamsa-hero-room { animation: lamsa-hero-fill 7s ease-in-out infinite; }
        .lamsa-hero-face-lit { animation: lamsa-hero-fill-lit 7s ease-in-out infinite; }
        .lamsa-hero-face-shadow { animation: lamsa-hero-fill-shadow 7s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) {
          .lamsa-hero-wall, .lamsa-hero-walledge { animation: none; stroke-dashoffset: 0; }
          .lamsa-hero-room { animation: none; opacity: 0.12; }
          .lamsa-hero-face-lit { animation: none; opacity: 0.32; }
          .lamsa-hero-face-shadow { animation: none; opacity: 0.5; }
        }
      `}</style>
      <svg viewBox="0 0 300 230" width="68%" style={{ maxWidth: 320, overflow: 'visible' }} aria-hidden="true">
        {/* Four isometric rooms sharing a center point — the roof/floor plan,
            same diamond-grid projection the 3D dollhouse view itself renders
            from. */}
        <path className="lamsa-hero-room" style={{ animationDelay: '0.3s' }} fill="#c9a96e" d="M150,60 L200,88 L150,116 L100,88 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.5s' }} fill="#c9a96e" d="M200,88 L250,116 L200,144 L150,116 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.7s' }} fill="#c9a96e" d="M100,88 L150,116 L100,144 L50,116 Z" />
        <path className="lamsa-hero-room" style={{ animationDelay: '0.9s' }} fill="#c9a96e" d="M150,116 L200,144 L150,172 L100,144 Z" />
        {/* Two shaded wall faces, extruded straight down from the roof's two
            front edges — the "box" that gives the shape real depth instead
            of reading as a flat outline. Same gold hue as everything else,
            just two different fill opacities: lighter (lit) on the right
            face, darker (shadow) on the left, mirroring the two visible
            exterior wall faces in an actual isometric dollhouse render. */}
        <path className="lamsa-hero-face-lit" fill="#c9a96e" d="M200,144 L150,172 L150,212 L200,184 Z" />
        <path className="lamsa-hero-face-shadow" fill="#c9a96e" d="M150,172 L100,144 L100,184 L150,212 Z" />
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
        {/* The extrusion's visible edges — two verticals plus the bottom
            "floor line" — drawn in right after the roof outline finishes,
            so the block visibly rises beneath it. */}
        <path
          className="lamsa-hero-walledge" pathLength="1"
          d="M200,144 L200,184 L150,212 L150,172 M100,144 L100,184 L150,212"
          {...strokeProps}
        />
      </svg>
    </div>
  );
}
