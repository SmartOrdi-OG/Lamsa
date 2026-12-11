// Thin fetch wrapper — every call is same-origin with credentials:'include'
// so the existing lamsa_session cookie authenticates automatically, exactly
// like every other Lamsa page's checkAuth() pattern. No token plumbing.

async function request(url, options) {
  const res = await fetch(url, { credentials: 'include', ...options });
  let data = null;
  try { data = await res.json(); } catch (e) { /* no body */ }
  return { ok: res.ok, status: res.status, data };
}

export function getMe() {
  return request('/api/me');
}

export function listProjects() {
  return request('/api/me?view=engineer&list=1');
}

// ownerEmail is omitted for a project the caller owns themselves (today's
// exact behavior) — pass it only when opening/saving/leaving a project
// someone else shared with the caller, exactly as ProjectList's entries
// (and the editor's own `editing` state) carry it through.
export function getProject(projectId, ownerEmail) {
  let url = '/api/me?view=engineer&projectId=' + encodeURIComponent(projectId);
  if (ownerEmail) url += '&ownerEmail=' + encodeURIComponent(ownerEmail);
  return request(url);
}

export function saveProject(projectId, project, ownerEmail) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_save', projectId: projectId || undefined, project, ownerEmail: ownerEmail || undefined })
  });
}

export function deleteProject(projectId) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_delete', projectId })
  });
}

// Share/collaborator management — all owner-only except leaveSharedProject,
// which a collaborator calls on themselves.
export function inviteCollaborator(projectId, collaboratorEmail) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_invite', projectId, collaboratorEmail })
  });
}

export function removeCollaborator(projectId, collaboratorEmail, ownerEmail) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_remove_collaborator', projectId, collaboratorEmail, ownerEmail: ownerEmail || undefined })
  });
}

export function leaveSharedProject(projectId, ownerEmail) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_leave_shared', projectId, ownerEmail })
  });
}

// Version history — same ownerEmail convention as getProject/saveProject
// above (omitted for a project the caller owns themselves).
export function listProjectVersions(projectId, ownerEmail) {
  let url = '/api/me?view=engineer&projectId=' + encodeURIComponent(projectId) + '&versions=1';
  if (ownerEmail) url += '&ownerEmail=' + encodeURIComponent(ownerEmail);
  return request(url);
}

export function restoreProjectVersion(projectId, versionIndex, ownerEmail) {
  return request('/api/me', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'engineer_restore_version', projectId, versionIndex, ownerEmail: ownerEmail || undefined })
  });
}

export function startEngineerCheckout() {
  return request('/api/create-checkout-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'engineer', plan: 'annual', return_page: 'engineers/index.html' })
  });
}

// Apple's own App Store product id for the Engineers plan — must match the
// APPLE_IAP_PLANS key in api/_stripe.js and the product id actually created
// in App Store Connect exactly.
export const APPLE_ENGINEER_PRODUCT_ID = 'com.lamsaai.app.engineers.annual';

// Wires up RevenueCat with this session's email so a purchase below can be
// tied to the same identity Stripe subscriptions already use. No-op outside
// the Capacitor iOS app (js/capacitor-iap-bridge.js checks
// window.isCapacitorApp itself) and on a config-fetch failure — never
// blocks the caller.
export async function initAppleIAP(email) {
  if (!window.isCapacitorApp || !window.LamsaIAP || !email) return;
  const result = await request('/api/me?view=config');
  if (result.ok && result.data && result.data.revenueCatPublicSdkKey) {
    await window.LamsaIAP.init(email, result.data.revenueCatPublicSdkKey);
  }
}
