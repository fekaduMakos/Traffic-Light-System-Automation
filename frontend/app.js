const API = window.location.origin;
let TOKEN = localStorage.getItem('token') || '';
let ROLE  = localStorage.getItem('role')  || '';
let NAME  = localStorage.getItem('name')  || '';
let INTER = localStorage.getItem('inter') || '';
let monitorTimer = null;
let statsTimer = null;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showLanding() {
  document.getElementById('landingView').classList.remove('hidden');
  document.getElementById('adminLoginView').classList.add('hidden');
  document.getElementById('policeLoginView').classList.add('hidden');
  document.getElementById('appView').classList.add('hidden');
  window.scrollTo(0, 0);
}

function showLogin(type) {
  document.getElementById('landingView').classList.add('hidden');
  if (type === 'admin') document.getElementById('adminLoginView').classList.remove('hidden');
  else document.getElementById('policeLoginView').classList.remove('hidden');
}

async function login(type) {
  let username, password, errorDiv;
  if (type === 'admin') {
    username = document.getElementById('adminUser').value.trim();
    password = document.getElementById('adminPass').value;
    errorDiv = document.getElementById('adminError');
  } else {
    username = document.getElementById('policeUser').value.trim();
    password = document.getElementById('policePass').value;
    errorDiv = document.getElementById('policeError');
  }
  errorDiv.textContent = '';

  try {
    const r = await fetch(`${API}/api/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || 'Login failed');
    if (type === 'admin' && d.role !== 'admin') throw new Error('Please use the Police Login portal.');
    if (type === 'police' && d.role !== 'police') throw new Error('Please use the Admin Login portal.');

    TOKEN = d.token;
    ROLE = d.role;
    NAME = d.fullname || d.username;
    INTER = d.intersection_id || '';

    localStorage.setItem('token', TOKEN);
    localStorage.setItem('role', ROLE);
    localStorage.setItem('name', NAME);
    localStorage.setItem('inter', INTER);
    showApp();
  } catch (e) {
    errorDiv.textContent = e.message;
  }
}

function logout() {
  localStorage.clear();
  TOKEN = ROLE = NAME = INTER = '';
  lastMonitorMode = '';
  emMaxEmergency = 60;
  if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  document.getElementById('adminUser').value = '';
  document.getElementById('adminPass').value = '';
  document.getElementById('policeUser').value = '';
  document.getElementById('policePass').value = '';
  showLanding();
}

function showApp() {
  document.getElementById('landingView').classList.add('hidden');
  document.getElementById('adminLoginView').classList.add('hidden');
  document.getElementById('policeLoginView').classList.add('hidden');
  document.getElementById('appView').classList.remove('hidden');
  document.body.dataset.role = ROLE;
  document.getElementById('userInfo').innerHTML = `<b>${escapeHtml(NAME)}</b><br/>Role: ${escapeHtml(ROLE.toUpperCase())}`;
  buildNav();
  go('dashboard');
}

function buildNav() {
  const items = [
    { key: 'dashboard', label: '📊 Dashboard', roles: ['admin', 'police'] },
    { key: 'accounts', label: '👤 Police Accounts', roles: ['admin'] },
    { key: 'intersections', label: '🛣️ Intersections', roles: ['admin'] },
    { key: 'config', label: '⚙️ Configure Signals', roles: ['admin'] },
    { key: 'inbox', label: '📥 Admin Inbox', roles: ['admin'] },
    { key: 'incidents', label: '📝 Incident Reports', roles: ['admin', 'police'] },
    { key: 'problems', label: '⚠️ Problem Reports', roles: ['admin', 'police'] },
    { key: 'emergency', label: '🚨 Emergency Priority', roles: ['police'] },
    { key: 'reports', label: '📑 Reports', roles: ['admin', 'police'] }
  ];
  const nav = document.getElementById('navMenu');
  nav.innerHTML = '';
  items.filter(i => i.roles.includes(ROLE)).forEach(i => {
    const b = document.createElement('button');
    b.textContent = i.label;
    b.dataset.view = i.key;
    b.onclick = () => go(i.key);
    nav.appendChild(b);
  });
}

function configureReportPages() {
  const isAdmin = ROLE === 'admin';
  const incidentForm = document.getElementById('incidentForm');
  const problemForm = document.getElementById('problemForm');
  if (incidentForm) incidentForm.style.display = isAdmin ? 'none' : '';
  if (problemForm) problemForm.style.display = isAdmin ? 'none' : '';
}

function go(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  const target = document.getElementById('view-' + view);
  if (!target) return;
  target.classList.remove('hidden');

  if (view === 'incidents' || view === 'problems') configureReportPages();
  document.querySelectorAll('#navMenu button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('pageTitle').textContent =
    document.querySelector(`#navMenu button[data-view="${view}"]`)?.textContent || 'Dashboard';

  if (view === 'accounts') loadPolice();
  if (view === 'intersections') loadIntersections();
  if (view === 'config') loadConfigOptions();
  if (view === 'incidents') loadIncidents();
  if (view === 'problems') loadProblems();
  if (view === 'reports') { loadSummary(); loadEmergencyLogs(); }
  if (view === 'inbox') loadAdminInbox();
  if (view === 'emergency') {
    loadEmergencyOptions();
    startMonitor(false);
  } else if (view === 'dashboard') {
    loadSummary();
    startMonitor(true);
  } else {
    if (monitorTimer) { clearInterval(monitorTimer); monitorTimer = null; }
    if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  }
}

async function api(path, opts = {}) {
  const headers = { ...(opts.headers || {}) };
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;
  if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';

  const r = await fetch(API + path, { ...opts, headers });
  if (r.status === 401) {
    logout();
    throw new Error('Session expired. Please sign in again.');
  }
  if (!r.ok) {
    const t = await r.text();
    throw new Error(t || `Request failed (${r.status})`);
  }
  return r.json();
}

async function loadSummary() {
  try {
    const d = await api('/api/reports/summary');
    updateStat('statIncidents', d.incidents);
    updateStat('statProblems', d.problems);
    updateStat('statEmergency', d.emergency);
    updateStat('statPending', d.pending);
    updateStat('statInProgress', d.in_progress);
    updateStat('statResolved', d.resolved);
    if (!document.getElementById('view-dashboard').classList.contains('hidden')) {
      await loadDashboardReports();
    }
  } catch (e) {
    console.log('Failed to load summary:', e.message);
  }
}

async function loadDashboardReports() {
  try {
    const rows = await api('/api/reports/recent');
    const tbody = document.querySelector('#dashboardReportsTable tbody');
    if (!tbody) return;
    const cols = ROLE === 'admin' ? 8 : 7;

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="${cols}">No reports submitted yet.</td></tr>`;
      return;
    }

    tbody.innerHTML = rows.map(row => `
      <tr>
        <td>${escapeHtml(row.ref)}</td>
        <td>${escapeHtml(row.report_type)}</td>
        <td>${escapeHtml(row.subject || '')}</td>
        <td>${escapeHtml(row.officer_name || '')}</td>
        <td>${escapeHtml(row.level || '')}</td>
        <td>${escapeHtml(row.status || 'Pending')}</td>
        <td>${escapeHtml(row.created_at ? new Date(row.created_at).toLocaleString() : '')}</td>
        ${ROLE === 'admin' ? `<td>${statusSelect(row.report_type === 'Incident' ? 'incident' : 'problem', row.id, row.status || 'Pending')}</td>` : ''}
      </tr>`).join('');
  } catch (e) {
    console.log('Could not load dashboard reports:', e.message);
  }
}

function updateStat(id, value) {
  const el = document.getElementById(id);
  if (el && el.textContent !== String(value)) {
    el.style.opacity = '0.5';
    setTimeout(() => { el.textContent = value; el.style.opacity = '1'; }, 150);
  }
}

const EMERGENCY_RULES = {
  N: { code: 'N', label: 'North', summary: 'North is GREEN — South, East, West are RED', lights: { N: 'green', S: 'red', E: 'red', W: 'red' } },
  NORTH: { code: 'N', label: 'North', summary: 'North is GREEN — South, East, West are RED', lights: { N: 'green', S: 'red', E: 'red', W: 'red' } },
  S: { code: 'S', label: 'South', summary: 'South is GREEN — North, East, West are RED', lights: { N: 'red', S: 'green', E: 'red', W: 'red' } },
  SOUTH: { code: 'S', label: 'South', summary: 'South is GREEN — North, East, West are RED', lights: { N: 'red', S: 'green', E: 'red', W: 'red' } },
  E: { code: 'E', label: 'East', summary: 'East is GREEN — North, South, West are RED', lights: { N: 'red', S: 'red', E: 'green', W: 'red' } },
  EAST: { code: 'E', label: 'East', summary: 'East is GREEN — North, South, West are RED', lights: { N: 'red', S: 'red', E: 'green', W: 'red' } },
  W: { code: 'W', label: 'West', summary: 'West is GREEN — North, South, East are RED', lights: { N: 'red', S: 'red', E: 'red', W: 'green' } },
  WEST: { code: 'W', label: 'West', summary: 'West is GREEN — North, South, East are RED', lights: { N: 'red', S: 'red', E: 'red', W: 'green' } },
  ALL_RED: { code: 'ALL_RED', label: 'All Red', summary: 'ALL RED — North, South, East, West are all RED', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  ALL: { code: 'ALL_RED', label: 'All Red', summary: 'ALL RED — North, South, East, West are all RED', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  'ALL RED': { code: 'ALL_RED', label: 'All Red', summary: 'ALL RED — North, South, East, West are all RED', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  NS: { code: 'NS', label: 'North & South', summary: 'North & South are GREEN — East & West are RED', lights: { N: 'green', S: 'green', E: 'red', W: 'red' } },
  EW: { code: 'EW', label: 'East & West', summary: 'East & West are GREEN — North & South are RED', lights: { N: 'red', S: 'red', E: 'green', W: 'green' } }
};

const FIXED_PHASE_LIGHTS = [
  { N: 'green', S: 'green', E: 'red', W: 'red' },
  { N: 'yellow', S: 'yellow', E: 'red', W: 'red' },
  { N: 'red', S: 'red', E: 'green', W: 'green' },
  { N: 'red', S: 'red', E: 'yellow', W: 'yellow' }
];

let emMaxEmergency = 60;
let lastMonitorMode = '';

function resolveEmergencyRule(dir) {
  const key = String(dir ?? '').trim().toUpperCase();
  return EMERGENCY_RULES[key] || EMERGENCY_RULES.ALL_RED;
}

function resolveLightsFromMonitor(d) {
  if (d.lights && typeof d.lights === 'object') {
    return {
      N: String(d.lights.N || 'red').toLowerCase(),
      S: String(d.lights.S || 'red').toLowerCase(),
      E: String(d.lights.E || 'red').toLowerCase(),
      W: String(d.lights.W || 'red').toLowerCase()
    };
  }
  if (d.mode === 'emergency') return { ...resolveEmergencyRule(d.direction).lights };
  if (d.mode === 'manual_red') return { N: 'red', S: 'red', E: 'red', W: 'red' };
  if (d.mode === 'manual_yellow') return { N: 'yellow', S: 'yellow', E: 'yellow', W: 'yellow' };
  if (d.mode === 'manual_green') return { N: 'green', S: 'green', E: 'green', W: 'green' };
  const phaseIdx = Number(d.phase);
  return { ...(FIXED_PHASE_LIGHTS[phaseIdx] || FIXED_PHASE_LIGHTS[0]) };
}

function renderDashboardLamps(lights) {
  const map = { N: 'n', S: 's', E: 'e', W: 'w' };
  const suffix = { red: 'Red', yellow: 'Yel', green: 'Grn' };
  Object.entries(map).forEach(([upper, lower]) => {
    ['Red', 'Yel', 'Grn'].forEach(col => {
      const el = document.getElementById(lower + col);
      if (el) el.classList.remove('active');
    });
    const activeSuffix = suffix[lights[upper]];
    if (activeSuffix) {
      const activeEl = document.getElementById(lower + activeSuffix);
      if (activeEl) activeEl.classList.add('active');
    }
  });
}

function renderPreviewBoxes(lights) {
  ['N', 'S', 'E', 'W'].forEach(dir => {
    const color = lights[dir] || 'red';
    const box = document.getElementById('emBox' + dir);
    const label = document.getElementById('emStatus' + dir);
    if (box) box.className = 'em-light-box is-' + color;
    if (label) label.textContent = color.toUpperCase();
  });
}

function startMonitor(includeStats = true) {
  if (monitorTimer) clearInterval(monitorTimer);
  if (statsTimer) clearInterval(statsTimer);
  pollMonitor();
  monitorTimer = setInterval(pollMonitor, 1000);
  if (includeStats) {
    statsTimer = setInterval(loadSummary, 3000);
  }

  const adminCtrl = document.getElementById('adminControls');
  if (adminCtrl) {
    if (ROLE !== 'admin') adminCtrl.classList.add('hidden');
    else adminCtrl.classList.remove('hidden');
  }
}

async function pollMonitor() {
  const emView = document.getElementById('view-emergency');
  const emVisible = emView && !emView.classList.contains('hidden');
  const selectedEmInter = emVisible ? document.getElementById('emIntersection')?.value : '';
  const id = Number(selectedEmInter || INTER || 1);

  try {
    const d = await api('/api/monitor/' + id);
    const statusPill = document.getElementById('statusPill');

    if (d.online) {
      statusPill.className = 'pill online';
      statusPill.textContent = '● online';
    } else {
      statusPill.className = 'pill offline';
      statusPill.textContent = '● offline';
    }

    const hasLights = d.online || d.simulated || Boolean(d.lights);
    const lights = hasLights ? resolveLightsFromMonitor(d) : { N: '', S: '', E: '', W: '' };
    renderDashboardLamps(lights);

    const isEmergency = d.mode === 'emergency';
    const rule = isEmergency ? resolveEmergencyRule(d.direction) : null;

    const monitorCard = document.getElementById('monitorCard');
    const banner = document.getElementById('mEmergencyBanner');
    if (monitorCard) monitorCard.classList.toggle('emergency-active', isEmergency);
    if (banner) {
      if (isEmergency && rule) {
        banner.textContent = `🚨 EMERGENCY ACTIVE: ${rule.summary} (${d.countdown ?? '–'}s remaining)`;
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }

    document.getElementById('mMode').textContent = isEmergency && rule ? `EMERGENCY (${rule.label})` : (d.mode || '–');
    document.getElementById('mCount').textContent = hasLights ? (d.countdown ?? '–') : '–';
    document.getElementById('mUpdated').textContent = d.online
      ? 'Last update: ' + new Date(d.ts).toLocaleTimeString()
      : 'ESP32 unreachable (software simulation preview)';

    updateEmergencyMonitorUI(d, lights, isEmergency, rule);

    if (lastMonitorMode === 'emergency' && d.mode === 'fixed') {
      const emMsg = document.getElementById('emMsg');
      if (emMsg && emVisible) emMsg.textContent = '✅ Emergency time finished — returned to Fixed cycle';
      loadSummary();
    }
    lastMonitorMode = d.mode || '';
  } catch {
    document.getElementById('statusPill').className = 'pill offline';
    document.getElementById('statusPill').textContent = '● offline';
  }
}

function updateEmergencyMonitorUI(d, lights, isEmergency, rule) {
  const badge = document.getElementById('emStatusBadge');
  const liveMode = document.getElementById('emLiveMode');
  const countdownEl = document.getElementById('emCountdown');
  const titleEl = document.getElementById('emPreviewTitle');

  if (!badge || !liveMode || !countdownEl) return;

  if (isEmergency && rule) {
    badge.className = 'pill offline';
    badge.textContent = `🚨 ACTIVE: ${rule.label}`;
    liveMode.textContent = `EMERGENCY — ${rule.summary}`;
    countdownEl.textContent = d.countdown ?? '–';
    if (titleEl) titleEl.textContent = 'Live Active Emergency State';
    renderPreviewBoxes(lights);
  } else {
    badge.className = 'pill online';
    badge.textContent = `Cycle: ${d.mode || 'fixed'}`;
    liveMode.textContent = d.mode || 'fixed';
    countdownEl.textContent = d.countdown ?? '–';
    if (titleEl) titleEl.textContent = 'Selected Direction Preview';
    updateEmergencyPreview();
  }
}

// Manual & mode controls for Admin
async function control(color) {
  try {
    await api('/api/mode', {
      method: 'POST',
      body: JSON.stringify({ mode: 'manual_' + color, color, intersection_id: Number(INTER || 1) })
    });
    setTimeout(pollMonitor, 250);
  } catch (e) {
    alert('Manual control failed: ' + e.message);
  }
}

async function setMode(mode) {
  try {
    await api('/api/mode', {
      method: 'POST',
      body: JSON.stringify({ mode, intersection_id: Number(INTER || 1) })
    });
    setTimeout(pollMonitor, 250);
  } catch (e) {
    alert('Mode update failed: ' + e.message);
  }
}

// Police Accounts (Admin)
async function loadPolice() {
  try {
    const [police, intersections] = await Promise.all([
      api('/api/police'),
      api('/api/intersections')
    ]);
    const interMap = Object.fromEntries(intersections.map(i => [i.id, i.name]));
    const sel = document.getElementById('pIntersection');
    if (sel) {
      sel.innerHTML = `<option value="">Assign Intersection</option>` +
        intersections.map(i => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name)}</option>`).join('');
    }

    const tbody = document.querySelector('#policeTable tbody');
    if (!tbody) return;
    tbody.innerHTML = police.map(u => `
      <tr>
        <td>${escapeHtml(u.id)}</td>
        <td>${escapeHtml(u.username)}</td>
        <td>${escapeHtml(u.fullname)}</td>
        <td>${u.active ? 'Active' : 'Inactive'}</td>
        <td>${escapeHtml(interMap[u.intersection_id] || u.intersection_id || 'Unassigned')}</td>
        <td><button class="btn-red" onclick="deletePolice(${Number(u.id)})">${u.active ? 'Remove' : 'Delete'}</button></td>
      </tr>`).join('');
  } catch (e) {
    alert('Failed to load police accounts: ' + e.message);
  }
}

async function createPolice() {
  const username = document.getElementById('pUsername').value.trim();
  const password = document.getElementById('pPassword').value;
  const fullname = document.getElementById('pFullname').value.trim();
  const intersection_id = document.getElementById('pIntersection').value || null;
  if (!username || !password || !fullname) return alert('Fill username, password, and full name.');

  try {
    await api('/api/police', {
      method: 'POST',
      body: JSON.stringify({ username, password, fullname, intersection_id })
    });
    document.getElementById('pUsername').value = '';
    document.getElementById('pPassword').value = '';
    document.getElementById('pFullname').value = '';
    await loadPolice();
  } catch (e) {
    alert('Could not create account: ' + e.message);
  }
}

async function deletePolice(id) {
  try {
    await api('/api/police/' + id, { method: 'DELETE' });
    await loadPolice();
  } catch (e) {
    alert('Could not remove account: ' + e.message);
  }
}

// Intersections (Admin)
async function loadIntersections() {
  try {
    const rows = await api('/api/intersections');
    const tbody = document.querySelector('#interTable tbody');
    if (!tbody) return;
    tbody.innerHTML = rows.map(i => `
      <tr>
        <td>${escapeHtml(i.id)}</td>
        <td>${escapeHtml(i.name)}</td>
        <td>${escapeHtml(i.location)}</td>
        <td>${i.active === 0 ? 'Inactive' : 'Active'}</td>
      </tr>`).join('');
  } catch (e) {
    alert('Failed to load intersections: ' + e.message);
  }
}

async function createIntersection() {
  const name = document.getElementById('iName').value.trim();
  const location = document.getElementById('iLoc').value.trim();
  if (!name || !location) return alert('Enter both intersection name and location.');

  try {
    await api('/api/intersections', {
      method: 'POST',
      body: JSON.stringify({ name, location })
    });
    document.getElementById('iName').value = '';
    document.getElementById('iLoc').value = '';
    await loadIntersections();
  } catch (e) {
    alert('Could not register intersection (ensure POST /api/intersections exists on backend): ' + e.message);
  }
}

// Status & Reports
function statusSelect(kind, id, current) {
  const options = ['Pending', 'In Progress', 'Resolved'];
  return `<select onchange="updateReportStatus('${escapeHtml(kind)}',${Number(id)},this.value)">
    ${options.map(value => `<option value="${value}" ${value === current ? 'selected' : ''}>${value}</option>`).join('')}
  </select>`;
}

async function updateReportStatus(kind, id, newStatus) {
  try {
    await api(`/api/reports/${kind}/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: newStatus })
    });
    await loadSummary();
    if (kind === 'incident') await loadIncidents();
    else await loadProblems();
    if (!document.getElementById('view-inbox').classList.contains('hidden')) loadAdminInbox();
  } catch (e) {
    alert('Could not update status: ' + e.message);
  }
}

async function recordIncident() {
  try {
    const r = await api('/api/incidents', {
      method: 'POST',
      body: JSON.stringify({
        type: document.getElementById('incType').value,
        severity: document.getElementById('incSeverity').value,
        description: document.getElementById('incDesc').value
      })
    });
    document.getElementById('incDesc').value = '';
    document.getElementById('incMsg').textContent = '✅ Saved, ref: ' + r.ref;
    await loadIncidents();
    await loadSummary();
  } catch (e) {
    document.getElementById('incMsg').textContent = '❌ ' + e.message;
  }
}

async function loadIncidents() {
  const data = await api('/api/incidents');
  document.querySelector('#incTable tbody').innerHTML = data.map(i => `
    <tr>
      <td>${escapeHtml(i.ref)}</td>
      <td>${escapeHtml(i.type)}</td>
      <td>${escapeHtml(i.severity || '')}</td>
      <td>${escapeHtml(i.fullname || NAME)}</td>
      <td>${escapeHtml(i.status || 'Pending')}</td>
      <td>${escapeHtml(i.created_at ? new Date(i.created_at).toLocaleString() : '')}</td>
      ${ROLE === 'admin' ? `<td>${statusSelect('incident', i.id, i.status || 'Pending')}</td>` : ''}
    </tr>`).join('');
}

async function reportProblem() {
  try {
    const r = await api('/api/problems', {
      method: 'POST',
      body: JSON.stringify({
        category: document.getElementById('prbCategory').value,
        urgency: document.getElementById('prbUrgency').value,
        details: document.getElementById('prbDetails').value
      })
    });
    document.getElementById('prbDetails').value = '';
    document.getElementById('prbMsg').textContent = '✅ Submitted, ref: ' + r.ref;
    await loadProblems();
    await loadSummary();
  } catch (e) {
    document.getElementById('prbMsg').textContent = '❌ ' + e.message;
  }
}

async function loadProblems() {
  const data = await api('/api/problems');
  document.querySelector('#prbTable tbody').innerHTML = data.map(p => `
    <tr>
      <td>${escapeHtml(p.ref)}</td>
      <td>${escapeHtml(p.category)}</td>
      <td>${escapeHtml(p.urgency || '')}</td>
      <td>${escapeHtml(p.fullname || NAME)}</td>
      <td>${escapeHtml(p.status || 'Pending')}</td>
      <td>${escapeHtml(p.created_at ? new Date(p.created_at).toLocaleString() : '')}</td>
      ${ROLE === 'admin' ? `<td>${statusSelect('problem', p.id, p.status || 'Pending')}</td>` : ''}
    </tr>`).join('');
}

async function loadAdminInbox() {
  try {
    const [incidents, problems] = await Promise.all([api('/api/incidents'), api('/api/problems')]);
    const allReports = [
      ...incidents.map(i => ({ ...i, reportType: 'Incident', subject: i.type })),
      ...problems.map(p => ({ ...p, reportType: 'Problem', subject: p.category }))
    ].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    document.querySelector('#inboxTable tbody').innerHTML = allReports.map(r => {
      const badgeColor = r.status === 'Resolved' ? '#2ecc71' : r.status === 'In Progress' ? '#2f80ed' : '#f39c12';
      return `
        <tr>
          <td><b>${escapeHtml(r.ref)}</b></td>
          <td><span style="color:${r.reportType === 'Incident' ? '#ff5c7a' : '#f39c12'}">${escapeHtml(r.reportType)}</span><br>${escapeHtml(r.subject)}</td>
          <td>${escapeHtml(r.fullname || 'Officer')}</td>
          <td style="max-width: 250px;">${escapeHtml(r.description || r.details)}</td>
          <td>${escapeHtml(r.created_at ? new Date(r.created_at).toLocaleString() : '')}</td>
          <td><span style="background:${badgeColor}; padding: 4px 8px; border-radius: 4px; color: white; font-size: 11px; font-weight: bold;">${escapeHtml(r.status || 'Pending')}</span></td>
          <td>${statusSelect(r.reportType === 'Incident' ? 'incident' : 'problem', r.id, r.status || 'Pending')}</td>
        </tr>`;
    }).join('');
  } catch (e) {
    alert('Failed to load inbox: ' + e.message);
  }
}

// Emergency Priority (Police)
function selectEmergencyDir(dir) {
  const sel = document.getElementById('emDirection');
  if (sel) sel.value = dir;

  const mov = document.getElementById('emMovement');
  if (mov) {
    if (dir === 'ALL_RED') mov.value = 'Stop All';
    else if (mov.value === 'Stop All') mov.value = 'Straight';
  }

  updateEmergencyPreview();
}

function setEmergencyDuration(seconds) {
  const input = document.getElementById('emDuration');
  if (!input) return;
  const clamped = Math.min(Math.max(5, Number(seconds) || 30), emMaxEmergency);
  input.value = clamped;
}

function updateEmergencyPreview() {
  const dir = document.getElementById('emDirection')?.value || 'W';
  document.querySelectorAll('#emQuickDirs .em-dir-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.dir === dir);
  });

  const badge = document.getElementById('emStatusBadge');
  if (badge && badge.textContent.startsWith('🚨 ACTIVE:')) return;

  const rule = resolveEmergencyRule(dir);
  renderPreviewBoxes(rule.lights);
}

async function loadEmergencyConfig(intersectionId) {
  try {
    const cfg = await api('/api/config/' + intersectionId);
    const maxSec = Number(cfg.maxEmergency ?? cfg.maxemergency ?? 60);
    emMaxEmergency = maxSec >= 5 ? maxSec : 60;
  } catch {
    emMaxEmergency = 60;
  }
  const durInput = document.getElementById('emDuration');
  const maxHint = document.getElementById('emMaxHint');
  if (durInput) {
    durInput.max = emMaxEmergency;
    if (!durInput.value || Number(durInput.value) > emMaxEmergency) {
      durInput.value = emMaxEmergency;
    }
  }
  if (maxHint) maxHint.textContent = `(5–${emMaxEmergency}s)`;
}

async function startEmergency() {
  try {
    const intersection_id = Number(document.getElementById('emIntersection')?.value || INTER || 1);
    const direction = document.getElementById('emDirection').value;
    const movement = document.getElementById('emMovement').value;
    const durationRaw = Number(document.getElementById('emDuration')?.value || emMaxEmergency);

    if (!Number.isFinite(durationRaw) || durationRaw < 5) {
      document.getElementById('emMsg').textContent = '❌ Emergency time must be at least 5 seconds.';
      return;
    }

    const r = await api('/api/emergency/start', {
      method: 'POST',
      body: JSON.stringify({ intersection_id, direction, movement, duration: durationRaw })
    });

    const rule = resolveEmergencyRule(r.direction || direction);
    const suffix = r.warning ? ` (${r.warning})` : '';
    document.getElementById('emMsg').textContent = `🚨 Emergency ACTIVE (${r.duration}s): ${rule.summary}${suffix}`;
    await pollMonitor();
    await loadSummary();
  } catch (e) {
    document.getElementById('emMsg').textContent = '❌ ' + e.message;
  }
}

async function endEmergency() {
  try {
    const intersection_id = Number(document.getElementById('emIntersection')?.value || INTER || 1);
    const r = await api('/api/emergency/end', {
      method: 'POST',
      body: JSON.stringify({ intersection_id })
    });
    document.getElementById('emMsg').textContent = r.warning
      ? `✅ Emergency ended (${r.warning})`
      : '✅ Emergency ended — returned to Fixed cycle';
    await pollMonitor();
    await loadSummary();
  } catch (e) {
    document.getElementById('emMsg').textContent = '❌ ' + e.message;
  }
}

async function loadEmergencyOptions() {
  try {
    const intersections = await api('/api/intersections');
    const selector = document.getElementById('emIntersection');
    if (!selector) return;
    const available = ROLE === 'police'
      ? intersections.filter(i => !INTER || i.id === Number(INTER))
      : intersections;
    selector.innerHTML = available
      .map(i => `<option value="${escapeHtml(i.id)}"${i.id === Number(INTER) ? ' selected' : ''}>${escapeHtml(i.name)}</option>`)
      .join('');
    selector.onchange = async () => {
      await loadEmergencyConfig(Number(selector.value || INTER || 1));
      await pollMonitor();
    };
    await loadEmergencyConfig(Number(selector.value || INTER || 1));
    updateEmergencyPreview();
    await pollMonitor();
  } catch (e) {
    document.getElementById('emMsg').textContent = '❌ Could not load intersections';
  }
}

async function loadEmergencyLogs() {
  try {
    const rows = await api('/api/emergency/logs');
    const tbody = document.querySelector('#emergencyLogTable tbody');
    if (!tbody) return;
    tbody.innerHTML = rows.map(row => `
      <tr>
        <td>${escapeHtml(row.id)}</td>
        <td>${escapeHtml(row.fullname || '')}</td>
        <td>${escapeHtml(row.intersection_name || row.intersection_id || '')}</td>
        <td>${escapeHtml(row.direction || '')}</td>
        <td>${escapeHtml(row.movement || '')}</td>
        <td>${escapeHtml(row.status || '')}</td>
        <td>${escapeHtml(row.start_at ? new Date(row.start_at).toLocaleString() : '')}</td>
        <td>${escapeHtml(row.end_at ? new Date(row.end_at).toLocaleString() : '–')}</td>
      </tr>`).join('');
  } catch (e) {
    console.log('Failed to load emergency logs:', e.message);
  }
}

// Signal Configuration (Admin)
async function saveConfig() {
  const id = Number(document.getElementById('cfgInter').value);
  const red = Number(document.getElementById('cfgRed').value);
  const yellow = Number(document.getElementById('cfgYellow').value);
  const green = Number(document.getElementById('cfgGreen').value);
  const maxEmergency = Number(document.getElementById('cfgMax').value);

  try {
    const r = await api('/api/config/' + id, {
      method: 'POST',
      body: JSON.stringify({ red, yellow, green, maxEmergency })
    });
    document.getElementById('cfgMsg').textContent = r.applied ? '✅ Saved & applied' : '⚠️ Saved, ESP32 unreachable';
    setTimeout(pollMonitor, 1000);
  } catch (e) {
    alert('Unsafe config: ' + e.message);
  }
}

async function loadConfigOptions() {
  const data = await api('/api/intersections');
  const sel = document.getElementById('cfgInter');
  if (!data.length) return;
  sel.innerHTML = data.map(i => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name)}</option>`).join('');
  sel.onchange = () => loadCurrentConfig(Number(sel.value));
  await loadCurrentConfig(Number(sel.value));
}

async function loadCurrentConfig(id) {
  const c = await api('/api/config/' + id);
  document.getElementById('cfgRed').value = c.red ?? 30;
  document.getElementById('cfgYellow').value = c.yellow ?? 5;
  document.getElementById('cfgGreen').value = c.green ?? 30;
  document.getElementById('cfgMax').value = c.maxEmergency ?? c.maxemergency ?? 60;
}

// Export CSV or Printable PDF Summary
async function generateReport(format) {
  try {
    const [summary, recent, logs] = await Promise.all([
      api('/api/reports/summary'),
      api('/api/reports/recent'),
      api('/api/emergency/logs')
    ]);

    if (format === 'excel') {
      const lines = [
        ['Ref', 'Type', 'Subject', 'Officer', 'Level', 'Status', 'Date'],
        ...recent.map(r => [r.ref, r.report_type, r.subject, r.officer_name, r.level, r.status, r.created_at])
      ];
      const csv = lines.map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `traffic-report-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    const win = window.open('', '_blank');
    if (!win) return alert('Allow pop-ups to print/save PDF report.');
    win.document.write(`
      <html><head><title>Traffic Report</title>
      <style>body{font-family:sans-serif;padding:24px}table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #ccc;padding:8px;text-align:left}</style>
      </head><body>
      <h2>Traffic Management Summary (${escapeHtml(NAME)})</h2>
      <p>Incidents: <b>${summary.incidents}</b> | Problems: <b>${summary.problems}</b> | Emergencies: <b>${summary.emergency}</b> | Pending: <b>${summary.pending}</b> | In Progress: <b>${summary.in_progress}</b> | Resolved: <b>${summary.resolved}</b></p>
      <h3>Recent Reports</h3>
      <table><thead><tr><th>Ref</th><th>Type</th><th>Subject</th><th>Officer</th><th>Level</th><th>Status</th></tr></thead>
      <tbody>${recent.map(r => `<tr><td>${escapeHtml(r.ref)}</td><td>${escapeHtml(r.report_type)}</td><td>${escapeHtml(r.subject)}</td><td>${escapeHtml(r.officer_name)}</td><td>${escapeHtml(r.level)}</td><td>${escapeHtml(r.status)}</td></tr>`).join('')}</tbody></table>
      <h3>Emergency Activations (${logs.length})</h3>
      </body></html>`);
    win.document.close();
    win.print();
  } catch (e) {
    alert('Report export failed: ' + e.message);
  }
}

window.addEventListener('load', () => {
  if (TOKEN && ROLE) showApp();
  else showLanding();
});