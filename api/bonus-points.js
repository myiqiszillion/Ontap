const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');
const path = require('path');

const CLOUD_OBJECT_ID = 'ff808181a09d98f701a1d05a1f2e17fa';
const CLOUD_FALLBACK_URL = `https://api.restful-api.dev/objects/${CLOUD_OBJECT_ID}`;
const MAX_RECENT_OP_IDS = 16;
const MAX_CLOUD_PAYLOAD_BYTES = 680;
const TOTAL_STUDENTS = 45;

// In-memory test store isolated from production
function createDefaultTestState() {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    resetAt: null,
    points: { 1: 3 },
    recentOpIds: []
  };
}
let testState = createDefaultTestState();

// In-process async write lock to serialize concurrent POST/PUT requests
let writeLockTail = Promise.resolve();
function withWriteLock(fn) {
  const run = writeLockTail.then(fn, fn);
  writeLockTail = run.catch(() => {});
  return run;
}

// Coalesce concurrent identical GET reads on the same server instance
let inflightCloudRead = null;

function sanitizePointsMap(raw) {
  const clean = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const [k, v] of Object.entries(raw)) {
    const stt = Number(k);
    const num = Number(v);
    if (Number.isInteger(stt) && stt >= 1 && stt <= 100 && Number.isFinite(num)) {
      clean[String(stt)] = Math.max(0, Math.round(num));
    }
  }
  return clean;
}

function pointsMapToList(pointsMap) {
  return Object.entries(pointsMap).map(([stt, points]) => ({
    stt: Number(stt),
    points: Number(points)
  }));
}

function normalizeCloudState(rawData) {
  const data = rawData && typeof rawData === 'object' ? rawData : {};
  const merged = sanitizePointsMap(data.points || {});
  if (Array.isArray(data.students)) {
    data.students.forEach(s => {
      if (s && s.stt != null) {
        const stt = Number(s.stt);
        const num = Number(s.points || 0);
        if (Number.isInteger(stt) && stt >= 1 && stt <= 100 && Number.isFinite(num)) {
          merged[String(stt)] = Math.max(0, Math.round(num));
        }
      }
    });
  }
  return {
    version: Number.isFinite(Number(data.version)) ? Number(data.version) : 0,
    updatedAt: data.updatedAt || null,
    resetAt: data.resetAt || null,
    points: merged,
    recentOpIds: Array.isArray(data.recentOpIds) ? data.recentOpIds.slice(-MAX_RECENT_OP_IDS) : []
  };
}

/**
 * Pure atomic operation applier with opId deduplication (exactly-once semantics).
 * Supports op types: 'delta', 'set', 'all_delta', 'replace_all', 'reset_all'.
 */
function applyOperations(currentState, ops, nowIso = new Date().toISOString()) {
  const nextPoints = { ...sanitizePointsMap(currentState.points) };
  const recentList = Array.isArray(currentState.recentOpIds) ? [...currentState.recentOpIds] : [];
  const recentSet = new Set(recentList);
  const appliedOpIds = [];
  const skippedOpIds = [];
  let resetAt = currentState.resetAt || null;
  let mutated = false;

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const opId = op.id ? String(op.id) : null;
    if (opId && recentSet.has(opId)) {
      skippedOpIds.push(opId);
      continue;
    }

    const type = String(op.type || '');
    if (type === 'delta') {
      const stt = Number(op.stt);
      const delta = Number(op.delta);
      if (Number.isInteger(stt) && stt >= 1 && stt <= 100 && Number.isFinite(delta) && delta !== 0) {
        const key = String(stt);
        nextPoints[key] = Math.max(0, (Number(nextPoints[key]) || 0) + Math.round(delta));
        mutated = true;
      }
    } else if (type === 'set') {
      const stt = Number(op.stt);
      const val = Number(op.value);
      if (Number.isInteger(stt) && stt >= 1 && stt <= 100 && Number.isFinite(val)) {
        nextPoints[String(stt)] = Math.max(0, Math.round(val));
        mutated = true;
      }
    } else if (type === 'all_delta') {
      const delta = Number(op.delta);
      if (Number.isFinite(delta) && delta !== 0) {
        for (let i = 1; i <= TOTAL_STUDENTS; i++) {
          const key = String(i);
          nextPoints[key] = Math.max(0, (Number(nextPoints[key]) || 0) + Math.round(delta));
        }
        mutated = true;
      }
    } else if (type === 'replace_all') {
      const incoming = sanitizePointsMap(op.points || {});
      for (let i = 1; i <= TOTAL_STUDENTS; i++) {
        const key = String(i);
        nextPoints[key] = incoming[key] || 0;
      }
      mutated = true;
    } else if (type === 'reset_all') {
      for (let i = 1; i <= TOTAL_STUDENTS; i++) {
        nextPoints[String(i)] = 0;
      }
      resetAt = nowIso;
      mutated = true;
    }

    if (opId) {
      recentSet.add(opId);
      recentList.push(opId);
      appliedOpIds.push(opId);
    }
  }

  const trimmedRecent = recentList.slice(-MAX_RECENT_OP_IDS);
  const nextVersion = mutated
    ? (Number(currentState.version) || 0) + 1
    : (Number(currentState.version) || 0);

  return {
    mutated,
    appliedOpIds,
    skippedOpIds,
    state: {
      version: nextVersion,
      updatedAt: mutated ? nowIso : (currentState.updatedAt || nowIso),
      resetAt,
      points: nextPoints,
      recentOpIds: trimmedRecent
    }
  };
}

async function readCloudState(bypassCoalesce = false) {
  const doFetch = async () => {
    const resp = await fetch(`${CLOUD_FALLBACK_URL}?t=${Date.now()}`, {
      headers: { 'Cache-Control': 'no-cache' },
      signal: AbortSignal.timeout(4000)
    });
    if (!resp.ok) throw new Error(`Cloud GET failed: ${resp.status}`);
    const json = await resp.json();
    return normalizeCloudState(json.data || {});
  };

  if (bypassCoalesce) return doFetch();
  if (!inflightCloudRead) {
    inflightCloudRead = doFetch().finally(() => {
      inflightCloudRead = null;
    });
  }
  return inflightCloudRead;
}

function buildCompactCloudPayload(state) {
  let ops = Array.isArray(state.recentOpIds) ? state.recentOpIds.slice(-MAX_RECENT_OP_IDS) : [];
  const makeBody = (opList) => {
    const data = {
      version: state.version,
      updatedAt: state.updatedAt,
      points: state.points
    };
    if (state.resetAt) data.resetAt = state.resetAt;
    if (opList.length > 0) data.recentOpIds = opList;
    return JSON.stringify({ name: 'ntmk_bonus_points', data });
  };
  let body = makeBody(ops);
  while (body.length > MAX_CLOUD_PAYLOAD_BYTES && ops.length > 0) {
    ops = ops.slice(1);
    body = makeBody(ops);
  }
  return { body, keptOpIds: ops };
}

async function writeCloudState(state) {
  const { body } = buildCompactCloudPayload(state);
  const cloudResp = await fetch(CLOUD_FALLBACK_URL, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body,
    signal: AbortSignal.timeout(4000)
  });
  return cloudResp.ok;
}

function readLocalFileState() {
  const localFile = path.join(process.cwd(), 'data', 'bonus-points.json');
  if (!fs.existsSync(localFile)) return null;
  const fileData = JSON.parse(fs.readFileSync(localFile, 'utf8'));
  if (Array.isArray(fileData)) {
    const pointsMap = {};
    fileData.forEach(r => { if (r && r.stt != null) pointsMap[r.stt] = r.points || 0; });
    return normalizeCloudState({ points: pointsMap });
  }
  if (fileData && typeof fileData === 'object') {
    if (fileData.points && typeof fileData.points === 'object') {
      return normalizeCloudState(fileData);
    }
    return normalizeCloudState({ points: fileData });
  }
  return null;
}

function writeLocalFileState(pointsMap) {
  try {
    const localFile = path.join(process.cwd(), 'data', 'bonus-points.json');
    fs.writeFileSync(localFile, JSON.stringify(pointsMap, null, 2), 'utf8');
  } catch (e) {}
}

function syncSupabaseBackground(pointsMap, isReset, updatedAt) {
  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return;
  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    if (isReset) {
      supabase.from('bonus_points').delete().neq('stt', 0).then(() => {}).catch(() => {});
    } else {
      const rows = Object.entries(pointsMap).map(([stt, points]) => ({
        stt: Number(stt),
        points: Number(points),
        updated_at: updatedAt
      }));
      supabase.from('bonus_points').upsert(rows, { onConflict: 'stt' }).then(() => {}).catch(() => {});
    }
  } catch (e) {}
}

async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const isTestEnv = process.env.NODE_ENV === 'test';

  // 1. GET — fetch latest bonus points + version metadata
  if (req.method === 'GET') {
    if (isTestEnv) {
      return res.status(200).json({
        source: 'test_memory',
        version: testState.version,
        updatedAt: testState.updatedAt,
        resetAt: testState.resetAt,
        points: testState.points,
        data: pointsMapToList(testState.points)
      });
    }

    // Durable Cloud Store (primary source)
    try {
      const state = await readCloudState(false);
      if (Object.keys(state.points).length > 0 || state.resetAt || state.version > 0) {
        return res.status(200).json({
          source: 'cloud_kv',
          version: state.version,
          updatedAt: state.updatedAt,
          resetAt: state.resetAt,
          points: state.points,
          data: pointsMapToList(state.points)
        });
      }
    } catch (e) {}

    // Supabase secondary fallback
    const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const supabaseKey = process.env.SUPABASE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (supabaseUrl && supabaseKey) {
      try {
        const supabase = createClient(supabaseUrl, supabaseKey);
        const { data, error } = await supabase.from('bonus_points').select('*').limit(100);
        if (!error && data && data.length > 0) {
          const pointsMap = {};
          data.forEach(r => { pointsMap[r.stt] = r.points || 0; });
          return res.status(200).json({
            source: 'supabase',
            version: 0,
            points: sanitizePointsMap(pointsMap),
            data
          });
        }
      } catch (e) {}
    }

    // Local file fallback
    try {
      const localState = readLocalFileState();
      if (localState) {
        return res.status(200).json({
          source: 'local_file',
          version: localState.version,
          updatedAt: localState.updatedAt,
          resetAt: localState.resetAt,
          points: localState.points,
          data: pointsMapToList(localState.points)
        });
      }
    } catch (e) {}

    return res.status(200).json({ source: 'empty', version: 0, points: {}, data: [] });
  }

  // 2. POST / PUT — apply atomic ops or save bonus points (serialized via mutex)
  if (req.method === 'POST' || req.method === 'PUT') {
    let body = req.body;
    if (typeof body === 'string') {
      try { body = JSON.parse(body); } catch (e) {}
    }

    const action = body?.action || '';

    // 2A. Atomic multi-device operation mode (preferred)
    if (action === 'apply_ops' || Array.isArray(body?.ops)) {
      const ops = Array.isArray(body?.ops) ? body.ops : [];
      if (ops.length === 0) {
        return res.status(400).json({ error: 'Payload must contain a non-empty ops array' });
      }

      return withWriteLock(async () => {
        const nowIso = new Date().toISOString();

        if (isTestEnv) {
          const applied = applyOperations(testState, ops, nowIso);
          testState = applied.state;
          return res.status(200).json({
            success: true,
            savedSource: 'test_memory',
            version: testState.version,
            updatedAt: testState.updatedAt,
            resetAt: testState.resetAt,
            points: testState.points,
            appliedOpIds: applied.appliedOpIds,
            skippedOpIds: applied.skippedOpIds,
            count: Object.keys(testState.points).length
          });
        }

        let savedSource = 'local';
        let finalState = null;
        let finalApplied = [];
        let finalSkipped = [];

        // Cross-container collision-safe read -> apply -> write -> verify loop (up to 3 attempts)
        for (let attempt = 0; attempt < 3; attempt++) {
          let curState;
          try {
            curState = await readCloudState(true);
          } catch (e) {
            curState = readLocalFileState() || normalizeCloudState({});
          }

          const result = applyOperations(curState, ops, nowIso);
          finalState = result.state;
          finalApplied = result.appliedOpIds;
          finalSkipped = result.skippedOpIds;

          if (!result.mutated) {
            savedSource = 'cloud_kv';
            break;
          }

          let wroteCloud = false;
          try {
            wroteCloud = await writeCloudState(finalState);
          } catch (e) {}

          if (!wroteCloud) {
            break;
          }

          savedSource = 'cloud_kv';

          // Verify our kept opIds survived (guards against simultaneous cross-container PUT on serverless)
          const { keptOpIds } = buildCompactCloudPayload(finalState);
          const keptSet = new Set(keptOpIds);
          const opIdsToVerify = result.appliedOpIds.filter(id => keptSet.has(id));
          if (opIdsToVerify.length === 0) break;

          try {
            const verifyState = await readCloudState(true);
            const verifySet = new Set(verifyState.recentOpIds);
            const allPresent = opIdsToVerify.every(id => verifySet.has(id));
            if (allPresent) {
              finalState = verifyState;
              break;
            }
            // Another serverless container overwrote simultaneously — brief jitter & retry cleanly
            await new Promise(r => setTimeout(r, 60 + Math.floor(Math.random() * 100)));
          } catch (e) {
            break;
          }
        }

        const hasReset = ops.some(o => o && o.type === 'reset_all');
        writeLocalFileState(finalState.points);
        syncSupabaseBackground(finalState.points, hasReset, finalState.updatedAt);

        return res.status(200).json({
          success: true,
          savedSource,
          version: finalState.version,
          updatedAt: finalState.updatedAt,
          resetAt: finalState.resetAt,
          points: finalState.points,
          appliedOpIds: finalApplied,
          skippedOpIds: finalSkipped,
          count: Object.keys(finalState.points).length
        });
      });
    }

    // 2B. Legacy full-map / reset_all / replace_all mode (backward-compatible)
    const pointsInput = body?.points || {};
    const studentsInput = Array.isArray(body?.students) ? body.students : (Array.isArray(body) ? body : []);

    const incomingMap = sanitizePointsMap(pointsInput);
    studentsInput.forEach(s => {
      if (s && s.stt != null) {
        const stt = Number(s.stt);
        const num = Number(s.points || 0);
        if (Number.isInteger(stt) && stt >= 1 && stt <= 100 && Number.isFinite(num)) {
          incomingMap[String(stt)] = Math.max(0, Math.round(num));
        }
      }
    });

    const isReset = action === 'reset_all';
    const isReplace = action === 'replace_all';
    if (!isReset && Object.keys(incomingMap).length === 0 && studentsInput.length === 0) {
      return res.status(400).json({ error: 'Payload must contain points, students, or ops' });
    }

    return withWriteLock(async () => {
      const updatedAt = new Date().toISOString();

      if (isTestEnv) {
        if (isReset) {
          const applied = applyOperations(testState, [{ type: 'reset_all' }], updatedAt);
          testState = applied.state;
        } else if (isReplace) {
          const applied = applyOperations(testState, [{ type: 'replace_all', points: incomingMap }], updatedAt);
          testState = applied.state;
        } else {
          testState = {
            ...testState,
            version: (testState.version || 0) + 1,
            updatedAt,
            points: { ...testState.points, ...incomingMap }
          };
        }
        return res.status(200).json({
          success: true,
          savedSource: 'test_memory',
          version: testState.version,
          updatedAt: testState.updatedAt,
          resetAt: testState.resetAt,
          points: testState.points,
          count: Object.keys(testState.points).length
        });
      }

      let curState;
      try {
        curState = await readCloudState(true);
      } catch (e) {
        curState = readLocalFileState() || normalizeCloudState({});
      }

      let nextState;
      if (isReset) {
        nextState = applyOperations(curState, [{ type: 'reset_all' }], updatedAt).state;
      } else if (isReplace) {
        nextState = applyOperations(curState, [{ type: 'replace_all', points: incomingMap }], updatedAt).state;
      } else {
        const existingTotal = Object.values(curState.points).reduce((a, b) => a + Number(b || 0), 0);
        const incomingTotal = Object.values(incomingMap).reduce((a, b) => a + Number(b || 0), 0);
        // Safeguard: never accidentally wipe cloud data to 0 via legacy payload
        const mergedPoints = (incomingTotal === 0 && existingTotal > 0)
          ? curState.points
          : { ...curState.points, ...incomingMap };
        nextState = {
          ...curState,
          version: (curState.version || 0) + 1,
          updatedAt,
          points: mergedPoints
        };
      }

      let savedSource = 'local';
      try {
        if (await writeCloudState(nextState)) savedSource = 'cloud_kv';
      } catch (e) {}

      writeLocalFileState(nextState.points);
      syncSupabaseBackground(nextState.points, isReset, nextState.updatedAt);

      return res.status(200).json({
        success: true,
        savedSource,
        version: nextState.version,
        updatedAt: nextState.updatedAt,
        resetAt: nextState.resetAt,
        points: nextState.points,
        count: Object.keys(nextState.points).length
      });
    });
  }

  return res.status(405).json({ error: 'Method not allowed' });
}

handler.applyOperations = applyOperations;
handler.buildCompactCloudPayload = buildCompactCloudPayload;
handler.resetTestStore = (initialPoints = { 1: 3 }) => {
  testState = {
    version: 1,
    updatedAt: new Date().toISOString(),
    resetAt: null,
    points: sanitizePointsMap(initialPoints),
    recentOpIds: []
  };
};

module.exports = handler;
