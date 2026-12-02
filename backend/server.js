const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const axios = require('axios');
const { Pool } = require('pg');
const cors = require('cors');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const SECRET = 'traffic-light-secret-key-2025';

// >>> REPLACE WITH YOUR ESP32 IP <<<
const ESP32 = process.env.ESP32_URL || 'http://192.168.137.13';
const ESP32_TIMEOUT_MS = 1500;

const EMERGENCY_DIRECTIONS = {
  N: { code: 'N', label: 'North', lights: { N: 'green', S: 'red', E: 'red', W: 'red' } },
  NORTH: { code: 'N', label: 'North', lights: { N: 'green', S: 'red', E: 'red', W: 'red' } },
  S: { code: 'S', label: 'South', lights: { N: 'red', S: 'green', E: 'red', W: 'red' } },
  SOUTH: { code: 'S', label: 'South', lights: { N: 'red', S: 'green', E: 'red', W: 'red' } },
  E: { code: 'E', label: 'East', lights: { N: 'red', S: 'red', E: 'green', W: 'red' } },
  EAST: { code: 'E', label: 'East', lights: { N: 'red', S: 'red', E: 'green', W: 'red' } },
  W: { code: 'W', label: 'West', lights: { N: 'red', S: 'red', E: 'red', W: 'green' } },
  WEST: { code: 'W', label: 'West', lights: { N: 'red', S: 'red', E: 'red', W: 'green' } },
  ALL_RED: { code: 'ALL_RED', label: 'All Red', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  ALL: { code: 'ALL_RED', label: 'All Red', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  ALLRED: { code: 'ALL_RED', label: 'All Red', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  'ALL RED': { code: 'ALL_RED', label: 'All Red', lights: { N: 'red', S: 'red', E: 'red', W: 'red' } },
  NS: { code: 'NS', label: 'North & South', lights: { N: 'green', S: 'green', E: 'red', W: 'red' } },
  'NORTH & SOUTH': { code: 'NS', label: 'North & South', lights: { N: 'green', S: 'green', E: 'red', W: 'red' } },
  EW: { code: 'EW', label: 'East & West', lights: { N: 'red', S: 'red', E: 'green', W: 'green' } },
  'EAST & WEST': { code: 'EW', label: 'East & West', lights: { N: 'red', S: 'red', E: 'green', W: 'green' } }
};

const FIXED_PHASE_LIGHTS = [
  { N: 'green', S: 'green', E: 'red', W: 'red' },
  { N: 'yellow', S: 'yellow', E: 'red', W: 'red' },
  { N: 'red', S: 'red', E: 'green', W: 'green' },
  { N: 'red', S: 'red', E: 'yellow', W: 'yellow' }
];

let db = new Pool({
  connectionString: 'postgresql://postgres.qblwhsebvrtpcdufmslf:TrafficLight2025!Secure@aws-0-eu-central-1.pooler.supabase.com:5432/postgres',
  ssl: { rejectUnauthorized: false }
});

function setDatabase(customDb) {
  db = customDb;
}

function query(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (err, results) => {
      if (err) return reject(err);
      resolve(results);
    });
  });
}

function initDatabase() {
  db.connect((err) => {
    if (err) {
      console.error('❌ Supabase connection failed:', err.message);
      return;
    }
    console.log('✅ Connected to Supabase PostgreSQL');
    db.query("SELECT * FROM users WHERE role='admin'", (errAdmin, results) => {
      if (errAdmin || !results || results.rows.length > 0) return;
      const hashAdmin = bcrypt.hashSync('admin123', 10);
      db.query(
        "INSERT INTO users (username, password, fullname, role, active) VALUES ($1, $2, $3, $4, 1)",
        ['admin', hashAdmin, 'System Administrator', 'admin']
      );
      db.query(
        "INSERT INTO intersections (name, location) VALUES ($1, $2) RETURNING id",
        ['Main Junction', 'Hosanna Town Center'],
        (errInter, res) => {
          if (errInter || !res || !res.rows.length) return;
          const interId = res.rows[0].id;
          db.query("INSERT INTO config (intersection_id) VALUES ($1)", [interId]);
          const hashPolice = bcrypt.hashSync('police123', 10);
          db.query(
            "INSERT INTO users (username, password, fullname, role, active, intersection_id) VALUES ($1, $2, $3, $4, 1, $5)",
            ['police1', hashPolice, 'Officer Dawit', 'police', interId]
          );
        }
      );
    });
  });
}

// ============ SIGNAL & EMERGENCY STATE TRACKING ============
const signalStates = new Map();

function getSignalState(intersectionId) {
  const id = Number(intersectionId) || 1;
  if (!signalStates.has(id)) {
    signalStates.set(id, {
      config: { red: 30, yellow: 5, green: 30, maxEmergency: 60 },
      mode: 'fixed',
      phase: 0,
      phaseStartedAt: Date.now(),
      emergencyDir: '',
      emergencyLabel: '',
      emergencyMovement: '',
      emergencyStartedAt: 0,
      emergencyDuration: 0,
      emergencyExpiresAt: 0,
      emergencyLogId: null,
      manualColor: 'red',
      timer: null
    });
  }
  return signalStates.get(id);
}

function normalizeEmergencyDirection(value) {
  const key = String(value ?? '').trim().toUpperCase();
  return EMERGENCY_DIRECTIONS[key] || null;
}

function clearEmergencyTimer(state) {
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
}

async function closeOpenEmergencyLogs({ intersectionId, userId, logId } = {}) {
  try {
    if (logId) {
      await query('UPDATE emergency_log SET end_at=NOW() WHERE id=$1 AND end_at IS NULL', [logId]);
      return;
    }
    if (intersectionId) {
      await query('UPDATE emergency_log SET end_at=NOW() WHERE intersection_id=$1 AND end_at IS NULL', [intersectionId]);
      return;
    }
    if (userId) {
      await query('UPDATE emergency_log SET end_at=NOW() WHERE user_id=$1 AND end_at IS NULL', [userId]);
    }
  } catch (err) {
    console.error('Failed to close emergency_log:', err.message);
  }
}

function resetToFixed(intersectionId) {
  const state = getSignalState(intersectionId);
  clearEmergencyTimer(state);
  state.mode = 'fixed';
  state.phase = 0;
  state.phaseStartedAt = Date.now();
  state.emergencyDir = '';
  state.emergencyLabel = '';
  state.emergencyMovement = '';
  state.emergencyStartedAt = 0;
  state.emergencyDuration = 0;
  state.emergencyExpiresAt = 0;
  state.emergencyLogId = null;
}

function startEmergencyState(intersectionId, { dir, movement, durationSec, logId }) {
  const state = getSignalState(intersectionId);
  clearEmergencyTimer(state);

  const now = Date.now();
  state.mode = 'emergency';
  state.emergencyDir = dir.code;
  state.emergencyLabel = dir.label;
  state.emergencyMovement = movement;
  state.emergencyStartedAt = now;
  state.emergencyDuration = durationSec;
  state.emergencyExpiresAt = now + durationSec * 1000;
  state.emergencyLogId = logId || null;

  const timer = setTimeout(() => {
    const current = getSignalState(intersectionId);
    if (current.mode === 'emergency' && current.emergencyExpiresAt <= Date.now() + 200) {
      const expiredLogId = current.emergencyLogId;
      resetToFixed(intersectionId);
      closeOpenEmergencyLogs({ logId: expiredLogId, intersectionId });
    }
  }, durationSec * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  state.timer = timer;

  return state;
}

function getFixedStatus(state) {
  const durations = [
    Math.max(1, Number(state.config.green) || 30),
    Math.max(1, Number(state.config.yellow) || 5),
    Math.max(1, Number(state.config.green) || 30),
    Math.max(1, Number(state.config.yellow) || 5)
  ];
  const cycleSec = durations.reduce((sum, d) => sum + d, 0);
  const elapsedSec = Math.max(0, Math.floor((Date.now() - state.phaseStartedAt) / 1000));
  let offset = elapsedSec % cycleSec;

  let phase = 0;
  while (phase < 3 && offset >= durations[phase]) {
    offset -= durations[phase];
    phase++;
  }
  const countdown = Math.max(1, durations[phase] - offset);
  return {
    mode: 'fixed',
    phase,
    countdown,
    direction: '',
    directionLabel: '',
    lights: { ...FIXED_PHASE_LIGHTS[phase] }
  };
}

function getSimulatedStatus(intersectionId) {
  const state = getSignalState(intersectionId);

  if (state.mode === 'emergency') {
    const remainingMs = state.emergencyExpiresAt - Date.now();
    if (remainingMs <= 0) {
      const expiredLogId = state.emergencyLogId;
      resetToFixed(intersectionId);
      closeOpenEmergencyLogs({ logId: expiredLogId, intersectionId });
    } else {
      const dirInfo = normalizeEmergencyDirection(state.emergencyDir) || EMERGENCY_DIRECTIONS.ALL_RED;
      return {
        mode: 'emergency',
        phase: state.phase,
        countdown: Math.max(1, Math.ceil(remainingMs / 1000)),
        duration: state.emergencyDuration,
        direction: dirInfo.code,
        directionLabel: dirInfo.label,
        movement: state.emergencyMovement,
        lights: { ...dirInfo.lights }
      };
    }
  }

  if (state.mode.startsWith('manual')) {
    const color = state.manualColor || 'red';
    return {
      mode: state.mode,
      phase: state.phase,
      countdown: 0,
      direction: '',
      directionLabel: '',
      lights: { N: color, S: color, E: color, W: color }
    };
  }

  return getFixedStatus(state);
}

async function sendEsp32(pathWithQuery) {
  try {
    const { data } = await axios.get(`${ESP32}${pathWithQuery}`, { timeout: ESP32_TIMEOUT_MS });
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

async function fetchIntersectionMaxEmergency(intersectionId) {
  const state = getSignalState(intersectionId);
  try {
    const results = await query('SELECT * FROM config WHERE intersection_id=$1', [intersectionId]);
    if (results.rows.length > 0) {
      const row = results.rows[0];
      const maxEmergency = Number(row.maxEmergency ?? row.maxemergency ?? 60);
      state.config = {
        red: Number(row.red ?? 30),
        yellow: Number(row.yellow ?? 5),
        green: Number(row.green ?? 30),
        maxEmergency: maxEmergency >= 5 ? maxEmergency : 60
      };
    }
  } catch {
    // Fallback to cached state config if DB config lookup fails
  }
  return state.config.maxEmergency || 60;
}

// ============ MIDDLEWARE ============
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

function auth(roles = []) {
  return (req, res, next) => {
    const h = req.headers.authorization || '';
    const token = h.replace('Bearer ', '');
    if (!token) return res.status(401).json({ error: 'no token' });
    try {
      const payload = jwt.verify(token, SECRET);
      req.user = payload;
      if (roles.length && !roles.includes(payload.role)) return res.status(403).json({ error: 'forbidden' });
      next();
    } catch {
      res.status(401).json({ error: 'bad token' });
    }
  };
}

// ============ AUTH & ACCOUNTS ============
app.post('/api/login', (req, res) => {
  const { username, password } = req.body;
  db.query('SELECT * FROM users WHERE username=$1', [username], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    const u = results.rows[0];
    if (!u || !u.active || !bcrypt.compareSync(password, u.password)) {
      return res.status(401).json({ error: 'invalid credentials' });
    }
    const token = jwt.sign(
      { id: u.id, username: u.username, role: u.role, intersection_id: u.intersection_id },
      SECRET,
      { expiresIn: '8h' }
    );
    res.json({ token, role: u.role, fullname: u.fullname, intersection_id: u.intersection_id });
  });
});

app.get('/api/police', auth(['admin']), (req, res) => {
  db.query("SELECT id,username,fullname,active,intersection_id FROM users WHERE role='police'", (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows);
  });
});

app.post('/api/police', auth(['admin']), (req, res) => {
  const { username, password, fullname, intersection_id } = req.body;
  db.query(
    'INSERT INTO users (username,password,fullname,role,active,intersection_id) VALUES ($1,$2,$3,$4,1,$5)',
    [username, bcrypt.hashSync(password, 10), fullname, 'police', intersection_id],
    (err) => {
      if (err) return res.status(400).json({ error: err.message });
      res.json({ success: true });
    }
  );
});

app.delete('/api/police/:id', auth(['admin']), (req, res) => {
  db.query(
    'SELECT 1 FROM incidents WHERE user_id=$1 UNION SELECT 1 FROM problems WHERE user_id=$1',
    [req.params.id],
    (err, results) => {
      if (err) return res.status(500).json({ error: err.message });
      if (results && results.rows.length > 0) {
        db.query('UPDATE users SET active=0 WHERE id=$1', [req.params.id], (errUpd) => {
          if (errUpd) return res.status(500).json({ error: errUpd.message });
          res.json({ success: true, deactivated: true });
        });
      } else {
        db.query("DELETE FROM users WHERE id=$1 AND role='police'", [req.params.id], (errDel) => {
          if (errDel) return res.status(500).json({ error: errDel.message });
          res.json({ success: true });
        });
      }
    }
  );
});

// ============ INTERSECTIONS & CONFIG ============
app.get('/api/intersections', auth(['admin', 'police']), (req, res) => {
  db.query('SELECT * FROM intersections ORDER BY id ASC', (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows);
  });
});

app.post('/api/intersections', auth(['admin']), async (req, res) => {
  const name = String(req.body.name || '').trim();
  const location = String(req.body.location || '').trim();
  if (!name || !location) return res.status(400).json({ error: 'Name and location are required' });

  try {
    const created = await query(
      'INSERT INTO intersections (name, location, active) VALUES ($1, $2, 1) RETURNING *',
      [name, location]
    );
    const intersection = created.rows[0];
    await query('INSERT INTO config (intersection_id) VALUES ($1) ON CONFLICT DO NOTHING', [intersection.id]);
    res.json({ success: true, intersection });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/config/:id', auth(['admin', 'police']), (req, res) => {
  db.query('SELECT * FROM config WHERE intersection_id=$1', [req.params.id], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    if (results.rows.length === 0) {
      db.query('INSERT INTO config (intersection_id) VALUES ($1)', [req.params.id], () => {});
      return res.json({ intersection_id: Number(req.params.id), red: 30, yellow: 5, green: 30, maxEmergency: 60 });
    }
    const row = results.rows[0];
    res.json({
      ...row,
      maxEmergency: Number(row.maxEmergency ?? row.maxemergency ?? 60)
    });
  });
});

app.post('/api/config/:id', auth(['admin']), async (req, res) => {
  const red = Number(req.body.red);
  const yellow = Number(req.body.yellow);
  const green = Number(req.body.green);
  const maxEmergency = Number(req.body.maxEmergency);

  if (red < 5 || yellow < 2 || green < 5 || maxEmergency < 5) {
    return res.status(400).json({ error: 'Unsafe durations (minimums: red 5s, yellow 2s, green 5s, maxEmergency 5s)' });
  }

  try {
    await query(
      'UPDATE config SET red=$1,yellow=$2,green=$3,maxEmergency=$4 WHERE intersection_id=$5',
      [red, yellow, green, maxEmergency, req.params.id]
    );
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }

  const state = getSignalState(req.params.id);
  state.config = { red, yellow, green, maxEmergency };

  const esp = await sendEsp32(`/config?red=${red}&yellow=${yellow}&green=${green}&maxEmergency=${maxEmergency}`);
  if (esp.ok) return res.json({ success: true, applied: true });
  res.json({ success: true, applied: false, warning: 'ESP32 unreachable' });
});

// ============ MONITOR, MODE & EMERGENCY ============
app.get('/api/monitor/:id', auth(['admin', 'police']), async (req, res) => {
  const intersectionId = Number(req.params.id) || 1;
  const esp = await sendEsp32('/status');

  if (esp.ok && esp.data && typeof esp.data === 'object') {
    const payload = { ...esp.data };
    const state = getSignalState(intersectionId);

    if (payload.mode === 'emergency') {
      const dirInfo = normalizeEmergencyDirection(payload.direction || state.emergencyDir || 'ALL_RED');
      if (dirInfo) {
        payload.direction = dirInfo.code;
        payload.directionLabel = dirInfo.label;
        if (!payload.lights) payload.lights = { ...dirInfo.lights };
      }
    } else if (state.mode === 'emergency') {
      const openLogId = state.emergencyLogId;
      resetToFixed(intersectionId);
      closeOpenEmergencyLogs({ logId: openLogId, intersectionId });
    }

    return res.json({ ...payload, online: true, ts: Date.now() });
  }

  const sim = getSimulatedStatus(intersectionId);
  res.json({ ...sim, online: false, simulated: true, ts: Date.now() });
});

app.post('/api/mode', auth(['admin', 'police']), async (req, res) => {
  const mode = String(req.body.mode || '').trim().toLowerCase();
  const intersectionId = Number(req.body.intersection_id || req.user.intersection_id || 1);
  const allowedModes = ['fixed', 'manual', 'manual_red', 'manual_yellow', 'manual_green'];

  if (!allowedModes.includes(mode)) {
    return res.status(400).json({ error: 'Invalid mode' });
  }

  const state = getSignalState(intersectionId);
  if (mode === 'fixed') {
    const openLogId = state.emergencyLogId;
    resetToFixed(intersectionId);
    await closeOpenEmergencyLogs({ logId: openLogId, intersectionId });
  } else {
    clearEmergencyTimer(state);
    state.mode = mode;
    state.manualColor = mode === 'manual_yellow' ? 'yellow' : mode === 'manual_green' ? 'green' : 'red';
  }

  const esp = await sendEsp32(`/mode?mode=${encodeURIComponent(mode)}`);
  res.json({
    success: true,
    applied: esp.ok,
    warning: esp.ok ? undefined : 'ESP32 unreachable (updated software preview)'
  });
});

app.post('/api/emergency/start', auth(['police']), async (req, res) => {
  const dir = normalizeEmergencyDirection(req.body.direction);
  if (!dir) {
    return res.status(400).json({ error: 'Invalid emergency direction. Choose North, South, East, West, or All Red.' });
  }

  const intersectionId = Number(req.body.intersection_id || req.user.intersection_id || 1);
  const movement = String(req.body.movement || (dir.code === 'ALL_RED' ? 'Stop All' : 'Straight')).trim().slice(0, 20);
  const maxEmergency = await fetchIntersectionMaxEmergency(intersectionId);

  let durationSec = maxEmergency;
  if (req.body.duration !== undefined && req.body.duration !== null && req.body.duration !== '') {
    const requested = Number(req.body.duration);
    if (!Number.isFinite(requested) || requested < 5) {
      return res.status(400).json({ error: 'Emergency time must be at least 5 seconds.' });
    }
    durationSec = Math.min(Math.round(requested), maxEmergency);
  }

  await closeOpenEmergencyLogs({ intersectionId });

  let logId = null;
  try {
    const inserted = await query(
      'INSERT INTO emergency_log (user_id,intersection_id,direction,movement,start_at) VALUES ($1,$2,$3,$4,NOW()) RETURNING id',
      [req.user.id, intersectionId, dir.label, movement]
    );
    logId = inserted.rows[0]?.id || null;
  } catch (err) {
    console.error('Failed to log emergency start:', err.message);
  }

  const state = startEmergencyState(intersectionId, { dir, movement, durationSec, logId });
  const esp = await sendEsp32(`/mode?mode=emergency&dir=${encodeURIComponent(dir.code)}&duration=${durationSec}`);

  res.json({
    success: true,
    applied: esp.ok,
    warning: esp.ok ? undefined : 'ESP32 unreachable (running software emergency timer)',
    direction: dir.code,
    directionLabel: dir.label,
    movement,
    duration: durationSec,
    maxEmergency,
    expiresAt: state.emergencyExpiresAt,
    lights: { ...dir.lights }
  });
});

app.post('/api/emergency/end', auth(['police']), async (req, res) => {
  const intersectionId = Number(req.body?.intersection_id || req.user.intersection_id || 1);
  const state = getSignalState(intersectionId);
  const openLogId = state.emergencyLogId;

  resetToFixed(intersectionId);
  await closeOpenEmergencyLogs({ logId: openLogId, intersectionId, userId: req.user.id });

  const esp = await sendEsp32('/mode?mode=fixed');
  res.json({
    success: true,
    applied: esp.ok,
    warning: esp.ok ? undefined : 'ESP32 unreachable (restored software fixed cycle)'
  });
});

// ============ INCIDENTS & PROBLEMS ============
app.post('/api/incidents', auth(['police']), (req, res) => {
  const { type, severity, description } = req.body;
  const ref = 'INC-' + Date.now();
  db.query(
    'INSERT INTO incidents (ref,type,severity,description,user_id,intersection_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [ref, type, severity, description, req.user.id, req.user.intersection_id],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, ref });
    }
  );
});

app.get('/api/incidents', auth(['admin', 'police']), (req, res) => {
  const sql = req.user.role === 'admin'
    ? 'SELECT i.*,u.fullname FROM incidents i LEFT JOIN users u ON u.id=i.user_id ORDER BY i.id DESC'
    : 'SELECT * FROM incidents WHERE user_id=$1 ORDER BY id DESC';
  db.query(sql, req.user.role === 'admin' ? [] : [req.user.id], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows);
  });
});

app.post('/api/problems', auth(['police']), (req, res) => {
  const { category, details, urgency } = req.body;
  const ref = 'PRB-' + Date.now();
  db.query(
    'INSERT INTO problems (ref,category,details,urgency,user_id,intersection_id) VALUES ($1,$2,$3,$4,$5,$6)',
    [ref, category, details, urgency, req.user.id, req.user.intersection_id],
    (err) => {
      if (err) return res.status(500).json({ error: err.message });
      res.json({ success: true, ref });
    }
  );
});

app.get('/api/problems', auth(['admin', 'police']), (req, res) => {
  const sql = req.user.role === 'admin'
    ? 'SELECT p.*,u.fullname FROM problems p LEFT JOIN users u ON u.id=p.user_id ORDER BY p.id DESC'
    : 'SELECT * FROM problems WHERE user_id=$1 ORDER BY id DESC';
  db.query(sql, req.user.role === 'admin' ? [] : [req.user.id], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows);
  });
});

// ============ SUMMARY, REPORTS & EMERGENCY LOGS ============
app.get('/api/reports/summary', auth(['admin', 'police']), (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const where = isAdmin ? '' : ' WHERE user_id = $1';
  const args = isAdmin ? [] : [req.user.id];

  Promise.all([
    query(`SELECT COUNT(*) AS c FROM incidents${where}`, args),
    query(`SELECT COUNT(*) AS c FROM problems${where}`, args),
    query(`SELECT COUNT(*) AS c FROM emergency_log${where}`, args),
    query(
      `SELECT SUM(CASE WHEN status='Pending' THEN 1 ELSE 0 END) AS pending,
              SUM(CASE WHEN status='In Progress' THEN 1 ELSE 0 END) AS in_progress,
              SUM(CASE WHEN status='Resolved' THEN 1 ELSE 0 END) AS resolved
       FROM (SELECT status,user_id FROM incidents UNION ALL SELECT status,user_id FROM problems) reports${where}`,
      args
    )
  ]).then(([r1, r2, r3, r4]) => {
    res.json({
      incidents: parseInt(r1.rows[0]?.c, 10) || 0,
      problems: parseInt(r2.rows[0]?.c, 10) || 0,
      emergency: parseInt(r3.rows[0]?.c, 10) || 0,
      pending: parseInt(r4.rows[0]?.pending, 10) || 0,
      in_progress: parseInt(r4.rows[0]?.in_progress, 10) || 0,
      resolved: parseInt(r4.rows[0]?.resolved, 10) || 0
    });
  }).catch((err) => res.status(500).json({ error: err.message }));
});

app.get('/api/reports/recent', auth(['admin', 'police']), (req, res) => {
  const ownOnly = req.user.role === 'admin' ? '' : 'WHERE reports.user_id = $1';
  const params = req.user.role === 'admin' ? [] : [req.user.id];
  const sql = `SELECT reports.*, users.fullname AS officer_name FROM (
      SELECT id, ref, 'Incident' AS report_type, type AS subject, severity AS level, description AS details, status, user_id, created_at FROM incidents
      UNION ALL
      SELECT id, ref, 'Problem' AS report_type, category AS subject, urgency AS level, details, status, user_id, created_at FROM problems
    ) reports LEFT JOIN users ON users.id = reports.user_id ${ownOnly} ORDER BY reports.created_at DESC LIMIT 15`;
  db.query(sql, params, (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows);
  });
});

app.patch('/api/reports/:kind/:id/status', auth(['admin']), (req, res) => {
  const table = req.params.kind === 'incident' ? 'incidents' : req.params.kind === 'problem' ? 'problems' : null;
  if (!table) return res.status(400).json({ error: 'Invalid report type' });
  db.query(`UPDATE ${table} SET status=$1 WHERE id=$2`, [req.body.status, req.params.id], (err) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true });
  });
});

app.get('/api/emergency/logs', auth(['admin', 'police']), (req, res) => {
  const sql = req.user.role === 'admin'
    ? `SELECT e.*, u.fullname, i.name AS intersection_name FROM emergency_log e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN intersections i ON i.id=e.intersection_id ORDER BY e.id DESC LIMIT 100`
    : `SELECT e.*, u.fullname, i.name AS intersection_name FROM emergency_log e LEFT JOIN users u ON u.id=e.user_id LEFT JOIN intersections i ON i.id=e.intersection_id WHERE e.user_id=$1 ORDER BY e.id DESC LIMIT 100`;
  db.query(sql, req.user.role === 'admin' ? [] : [req.user.id], (err, results) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(results.rows.map(row => ({ ...row, status: row.end_at ? 'Completed' : 'Active' })));
  });
});

if (require.main === module) {
  initDatabase();
  app.listen(PORT, () => console.log(`✅ Backend running on http://localhost:${PORT}`));
}

module.exports = {
  app,
  setDatabase,
  normalizeEmergencyDirection,
  getSimulatedStatus,
  resetToFixed
};
