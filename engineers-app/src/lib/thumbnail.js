// Shrinks a captured 3D-viewport frame (Viewport3D.captureImage(), full
// canvas resolution) down to a small JPEG fit for storing inside the
// project's own JSON blob (api/me.js's engineer_save caps the whole blob
// at 500KB) and showing as a thumbnail in the project list. Scales down
// only (never up, for an already-small capture) preserving aspect ratio.
export function resizeDataUrl(dataUrl, maxWidth, maxHeight, quality = 0.6) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(maxWidth / img.width, maxHeight / img.height, 1);
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, w, h);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => reject(new Error("Failed to load captured image"));
    img.src = dataUrl;
  });
}
