import { useEffect, useState } from 'react';
import PaywallScreen from './components/PaywallScreen.jsx';
import ProjectList from './components/ProjectList.jsx';
import EditorView from './components/EditorView.jsx';
import {
  getMe, listProjects, getProject, saveProject, deleteProject, initAppleIAP,
  inviteCollaborator, removeCollaborator, leaveSharedProject
} from './api/client.js';
import { createEmptyProject } from './state/projectStore.js';
import { useLang } from './i18n.js';

function hasAccess(entitlement) {
  return !!entitlement && (entitlement.status === 'active' || entitlement.status === 'trialing');
}

export default function App() {
  const { t, lang } = useLang();
  // 'loading' | 'signin' | 'paywall' | 'list' | 'editor'
  const [view, setView] = useState('loading');
  const [entitlementStatus, setEntitlementStatus] = useState(null);
  const [hasOwnAccess, setHasOwnAccess] = useState(false);
  const [projects, setProjects] = useState([]);
  // { projectId, project, ownerEmail, isOwner, collaborators, lastEditedBy }
  const [editing, setEditing] = useState(null);
  const [myEmail, setMyEmail] = useState(null);

  useEffect(() => {
    getMe().then((result) => {
      if (result.status === 401) {
        setView('signin');
        return;
      }
      if (!result.ok || !result.data) {
        setView('signin');
        return;
      }
      // Fire-and-forget: configures RevenueCat for this session's email so
      // PaywallScreen's purchase button works once tapped. A no-op outside
      // the Capacitor iOS app or if it fails — never blocks this view.
      initAppleIAP(result.data.email);
      setMyEmail(result.data.email);

      const entitlement = result.data.engineerSubscription;
      setEntitlementStatus(entitlement ? entitlement.status : null);
      // Don't decide paywall-vs-list from the own entitlement alone
      // anymore — someone with no Engineers subscription of their own but
      // at least one project shared with them still gets in; loadProjects
      // makes the real call once it knows whether the list is actually empty.
      loadProjects();
    });
  }, []);

  function loadProjects() {
    listProjects().then((result) => {
      const ownAccess = !!(result.ok && result.data && result.data.hasOwnEngineerAccess);
      const list = (result.ok && result.data && result.data.projects) || [];
      setHasOwnAccess(ownAccess);
      setProjects(list);
      if (!ownAccess && list.length === 0) {
        setView('paywall');
        return;
      }
      setView('list');
    });
  }

  function handleCreate() {
    setEditing({ projectId: null, project: createEmptyProject(t('Untitled Project')), ownerEmail: myEmail, isOwner: true, collaborators: [], lastEditedBy: null });
    setView('editor');
  }

  function handleOpen(p) {
    getProject(p.id, p.isOwner ? undefined : p.ownerEmail).then((result) => {
      if (result.status === 403) { setView('paywall'); return; }
      if (!result.ok || !result.data) return;
      setEditing({
        projectId: p.id,
        project: result.data.project,
        ownerEmail: result.data.ownerEmail || myEmail,
        isOwner: result.data.isOwner !== false,
        collaborators: result.data.collaborators || [],
        lastEditedBy: result.data.lastEditedBy || null,
      });
      setView('editor');
    });
  }

  function handleDelete(p) {
    // A collaborator can't delete someone else's project — they leave it
    // instead; the server would reject a delete attempt either way, but
    // the UI only ever offers the action that actually applies.
    const action = p.isOwner ? deleteProject(p.id) : leaveSharedProject(p.id, p.ownerEmail);
    action.then(() => loadProjects());
  }

  async function handleSave(projectId, projectBlob) {
    const ownerEmail = editing && !editing.isOwner ? editing.ownerEmail : undefined;
    const result = await saveProject(projectId, projectBlob, ownerEmail);
    if (result.status === 403) { setView('paywall'); return { ok: false, error: 'Engineers access required' }; }
    if (result.ok && result.data) {
      setEditing((e) => ({ ...e, projectId: result.data.projectId }));
    }
    return result.ok ? { ok: true } : { ok: false, error: (result.data && result.data.error) || 'Save failed' };
  }

  async function handleInvite(collaboratorEmail) {
    if (!editing || !editing.projectId) return { ok: false, error: t('Save the project first') };
    const result = await inviteCollaborator(editing.projectId, collaboratorEmail);
    if (result.ok && result.data) setEditing((e) => ({ ...e, collaborators: result.data.collaborators }));
    return result.ok ? { ok: true } : { ok: false, error: (result.data && result.data.error) || 'Failed to invite' };
  }

  async function handleRemoveCollaborator(collaboratorEmail) {
    if (!editing || !editing.projectId) return;
    const result = await removeCollaborator(editing.projectId, collaboratorEmail, editing.isOwner ? undefined : editing.ownerEmail);
    if (result.ok && result.data) setEditing((e) => ({ ...e, collaborators: result.data.collaborators }));
  }

  if (view === 'loading') return null;

  if (view === 'signin') {
    return (
      <div style={{ maxWidth: 420, margin: '100px auto', textAlign: 'center', fontFamily: 'sans-serif' }}>
        <h1 style={{ fontSize: 20, fontWeight: 800, marginBottom: 12 }}>{t('Lamsa Engineers')}</h1>
        <p style={{ color: '#6b7280', marginBottom: 20 }}>{t('Please sign in to continue.')}</p>
        <a
          href="/lamsa-auth.html?return=engineers/index.html"
          style={{ display: 'inline-block', background: '#c9a96e', color: '#1b1e22', padding: '12px 24px', borderRadius: 10, fontWeight: 800, textDecoration: 'none' }}
        >
          {t('Sign in')}
        </a>
        <div style={{ marginTop: 16 }}>
          <a href="/lamsa-bilingual.html" style={{ color: '#6b7280', fontSize: 14, textDecoration: 'none' }}>
            {t('Back to Home')}
          </a>
        </div>
      </div>
    );
  }

  if (view === 'paywall') return <PaywallScreen status={entitlementStatus} t={t} />;

  if (view === 'editor' && editing) {
    return (
      <EditorView
        initialProject={editing.project}
        projectId={editing.projectId}
        isOwner={editing.isOwner}
        ownerEmail={editing.ownerEmail}
        collaborators={editing.collaborators}
        lastEditedBy={editing.lastEditedBy}
        onInvite={handleInvite}
        onRemoveCollaborator={handleRemoveCollaborator}
        onBack={() => loadProjects()}
        onSave={handleSave}
        t={t}
      />
    );
  }

  return (
    <ProjectList
      projects={projects}
      canCreate={hasOwnAccess}
      onOpen={handleOpen}
      onCreate={handleCreate}
      onDelete={handleDelete}
      isRtl={lang === 'ar'}
      t={t}
    />
  );
}
