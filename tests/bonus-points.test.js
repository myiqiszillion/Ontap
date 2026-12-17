process.env.NODE_ENV = 'test';
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { app } = require('../server.js');
const bonusHandler = require('../api/bonus-points.js');

describe('Hidden Bonus Points Site (/diem-cong)', () => {
  const filePath = path.join(__dirname, '..', 'public', 'diem-cong.html');

  test('public/diem-cong.html exists and is accessible', () => {
    assert.ok(fs.existsSync(filePath), 'diem-cong.html must exist');
  });

  test('inline JavaScript in diem-cong.html has valid syntax', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    const match = content.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(match, 'Must contain inline script');
    assert.doesNotThrow(() => new vm.Script(match[1]), 'Inline JS must parse cleanly');
  });

  test('contains all 45 students accurately transcribed', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.match(content, /2503892386/); // Nguyễn Ngọc Quỳnh An
    assert.match(content, /2503892506/); // Đặng Thế Doanh
    assert.match(content, /2503893006/); // Lê Viết Hồng Sơn
    assert.match(content, /2603481986/); // Vũ Thị Quỳnh Anh (STT 45)
    assert.match(content, /stat-total-students.*45/);
  });

  test('no raw emojis used in diem-cong.html', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    const EMOJI_REGEX = /(?:\p{Extended_Pictographic}|[\u{1F300}-\u{1FAFF}]|[\u{2600}-\u{27BF}]|[\u{1F1E6}-\u{1F1FF}])/u;
    assert.strictEqual(EMOJI_REGEX.test(content), false, 'Must not contain raw emojis');
  });

  test('express serves /diem-cong route correctly', async () => {
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const res = await fetch(`http://127.0.0.1:${port}/diem-cong`);
      assert.strictEqual(res.status, 200);
      const text = await res.text();
      assert.match(text, /Sổ Điểm Cộng Học Sinh/);
    } finally {
      server.close();
    }
  });

  test('vercel.json rewrites /diem-cong to /diem-cong.html', () => {
    const vercelConfig = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
    const rewrite = vercelConfig.rewrites.find(r => r.source === '/diem-cong');
    assert.ok(rewrite, 'rewrite for /diem-cong must exist');
    assert.strictEqual(rewrite.destination, '/diem-cong.html');
  });

  test('api/bonus-points GET and legacy POST sync endpoints work correctly', async () => {
    bonusHandler.resetTestStore({ 1: 10, 2: 5 });
    const server = app.listen(0);
    const port = server.address().port;
    try {
      const postRes = await fetch(`http://127.0.0.1:${port}/api/bonus-points`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          students: [
            { stt: 1, id: '2503892386', fullName: 'Nguyễn Ngọc Quỳnh An', points: 13 }
          ]
        })
      });
      assert.strictEqual(postRes.status, 200);
      const postJson = await postRes.json();
      assert.strictEqual(postJson.success, true);
      assert.strictEqual(postJson.points['1'], 13);

      const getRes = await fetch(`http://127.0.0.1:${port}/api/bonus-points`);
      assert.strictEqual(getRes.status, 200);
      const getJson = await getRes.json();
      assert.ok(Array.isArray(getJson.data), 'data must be an array');
      assert.strictEqual(getJson.points['1'], 13);
      assert.strictEqual(getJson.points['2'], 5);
    } finally {
      server.close();
    }
  });

  test('multi-device concurrent atomic deltas merge without losing any updates', async () => {
    bonusHandler.resetTestStore({ 1: 10, 2: 20, 3: 5 });
    const server = app.listen(0);
    const port = server.address().port;
    const endpoint = `http://127.0.0.1:${port}/api/bonus-points`;
    try {
      // Simulate 3 devices acting simultaneously:
      // Device A: +1 STT 1, +2 STT 2
      // Device B: +1 STT 1, -2 STT 3
      // Device C: +3 STT 1, +1 STT 4
      const [resA, resB, resC] = await Promise.all([
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'apply_ops',
            ops: [
              { id: 'devA_1', type: 'delta', stt: 1, delta: 1 },
              { id: 'devA_2', type: 'delta', stt: 2, delta: 2 }
            ]
          })
        }).then(r => r.json()),
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'apply_ops',
            ops: [
              { id: 'devB_1', type: 'delta', stt: 1, delta: 1 },
              { id: 'devB_2', type: 'delta', stt: 3, delta: -2 }
            ]
          })
        }).then(r => r.json()),
        fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'apply_ops',
            ops: [
              { id: 'devC_1', type: 'delta', stt: 1, delta: 3 },
              { id: 'devC_2', type: 'delta', stt: 4, delta: 1 }
            ]
          })
        }).then(r => r.json())
      ]);

      assert.strictEqual(resA.success, true);
      assert.strictEqual(resB.success, true);
      assert.strictEqual(resC.success, true);

      const finalState = await fetch(endpoint).then(r => r.json());
      assert.strictEqual(finalState.points['1'], 15, 'STT 1 must be 10 + 1 + 1 + 3 = 15');
      assert.strictEqual(finalState.points['2'], 22, 'STT 2 must be 20 + 2 = 22');
      assert.strictEqual(finalState.points['3'], 3, 'STT 3 must be 5 - 2 = 3');
      assert.strictEqual(finalState.points['4'], 1, 'STT 4 must be 0 + 1 = 1');
      assert.strictEqual(finalState.version, 4, 'Version must increment once per batch');
    } finally {
      server.close();
    }
  });

  test('idempotency: retrying the same opId twice never double-counts points', async () => {
    bonusHandler.resetTestStore({ 7: 8 });
    const server = app.listen(0);
    const port = server.address().port;
    const endpoint = `http://127.0.0.1:${port}/api/bonus-points`;
    try {
      const payload = JSON.stringify({
        action: 'apply_ops',
        ops: [{ id: 'retry_op_001', type: 'delta', stt: 7, delta: 2 }]
      });

      const first = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).then(r => r.json());
      assert.strictEqual(first.points['7'], 10);
      assert.deepStrictEqual(first.appliedOpIds, ['retry_op_001']);

      // Simulate flaky network retrying identical opId
      const second = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      }).then(r => r.json());
      assert.strictEqual(second.points['7'], 10, 'Duplicate opId must NOT double-count');
      assert.deepStrictEqual(second.skippedOpIds, ['retry_op_001']);
    } finally {
      server.close();
    }
  });

  test('stress test: 20 simultaneous device requests converge with 100% accuracy', async () => {
    bonusHandler.resetTestStore({ 11: 0, 22: 10 });
    const server = app.listen(0);
    const port = server.address().port;
    const endpoint = `http://127.0.0.1:${port}/api/bonus-points`;
    try {
      const requests = [];
      for (let i = 1; i <= 20; i++) {
        requests.push(
          fetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'apply_ops',
              ops: [
                { id: `stress_add_${i}`, type: 'delta', stt: 11, delta: 1 },
                { id: `stress_sub_${i}`, type: 'delta', stt: 22, delta: -1 }
              ]
            })
          }).then(r => r.json())
        );
      }
      const results = await Promise.all(requests);
      assert.ok(results.every(r => r.success));

      const finalState = await fetch(endpoint).then(r => r.json());
      assert.strictEqual(finalState.points['11'], 20, '20 concurrent +1 ops must equal 20');
      assert.strictEqual(finalState.points['22'], 0, '20 concurrent -1 ops from 10 must clamp cleanly at 0');
    } finally {
      server.close();
    }
  });

  test('all_delta, set, reset_all and replace_all ops update version and resetAt cleanly', async () => {
    bonusHandler.resetTestStore({ 1: 5, 2: 10 });
    const server = app.listen(0);
    const port = server.address().port;
    const endpoint = `http://127.0.0.1:${port}/api/bonus-points`;
    try {
      // Whole-class +2
      const r1 = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_ops', ops: [{ id: 'all_1', type: 'all_delta', delta: 2 }] })
      }).then(r => r.json());
      assert.strictEqual(r1.points['1'], 7);
      assert.strictEqual(r1.points['2'], 12);
      assert.strictEqual(r1.points['45'], 2);

      // Direct set
      const r2 = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_ops', ops: [{ id: 'set_1', type: 'set', stt: 1, value: 99 }] })
      }).then(r => r.json());
      assert.strictEqual(r2.points['1'], 99);

      // Reset all
      const r3 = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_ops', ops: [{ id: 'rst_1', type: 'reset_all' }] })
      }).then(r => r.json());
      assert.strictEqual(r3.points['1'], 0);
      assert.strictEqual(r3.points['45'], 0);
      assert.ok(r3.resetAt, 'resetAt must be recorded on explicit reset_all');

      // Snapshot restore via replace_all
      const r4 = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'apply_ops',
          ops: [{ id: 'rep_1', type: 'replace_all', points: { 1: 15, 2: 24 } }]
        })
      }).then(r => r.json());
      assert.strictEqual(r4.points['1'], 15);
      assert.strictEqual(r4.points['2'], 24);
      assert.strictEqual(r4.points['3'], 0);
    } finally {
      server.close();
    }
  });

  test('contains whole-class point addition feature and live sync primitives', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    assert.match(content, /id="btn-add-all"/, 'Must contain Cộng Cả Lớp button');
    assert.match(content, /confirmAddAllStudents/, 'Must contain confirmAddAllStudents function');
    assert.match(content, /isAllStudentsQuery/, 'Must support all/tat ca keyword detection');
    assert.match(content, /BroadcastChannel/, 'Must support multi-tab BroadcastChannel sync');
    assert.match(content, /apply_ops/, 'Must use atomic apply_ops endpoint');
    assert.match(content, /ntmk_bonus_outbox_v1/, 'Must persist offline outbox in localStorage');
  });

  test('sw.js bypasses /api/bonus-points so live sync is never served from stale cache', () => {
    const swContent = fs.readFileSync(path.join(__dirname, '..', 'public', 'sw.js'), 'utf8');
    assert.match(swContent, /\/api\/bonus-points/, 'sw.js must explicitly bypass /api/bonus-points');
  });

  test('buildCompactCloudPayload keeps payload safely under 680 bytes for 45 students', () => {
    const points = {};
    for (let i = 1; i <= 45; i++) points[String(i)] = 35;
    const manyOps = Array.from({ length: 100 }, (_, i) => `c1a2b3_${i}`);
    const { body } = bonusHandler.buildCompactCloudPayload({
      version: 99,
      updatedAt: new Date().toISOString(),
      resetAt: null,
      points,
      recentOpIds: manyOps
    });
    assert.ok(body.length <= 680, `Payload must be <= 680 bytes, got ${body.length}`);
  });

  test('convertBonusToGrade matches all 7 conversion thresholds accurately', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    const fnMatch = content.match(/function convertBonusToGrade\(bonus\) \{[\s\S]*?\n\}/);
    assert.ok(fnMatch, 'convertBonusToGrade must exist');
    const fn = vm.runInNewContext(`(${fnMatch[0]})`);
    assert.strictEqual(fn(40), 1.5);
    assert.strictEqual(fn(36), 1.5);
    assert.strictEqual(fn(35.5), 1.25);
    assert.strictEqual(fn(25), 1.25);
    assert.strictEqual(fn(24.5), 1);
    assert.strictEqual(fn(18), 1);
    assert.strictEqual(fn(17.5), 0.75);
    assert.strictEqual(fn(13), 0.75);
    assert.strictEqual(fn(12.5), 0.5);
    assert.strictEqual(fn(10), 0.5);
    assert.strictEqual(fn(9.5), 0.25);
    assert.strictEqual(fn(5), 0.25);
    assert.strictEqual(fn(4.5), 0);
    assert.strictEqual(fn(0), 0);
  });

  test('expandMultiStudentToken splits space-separated student lists accurately', () => {
    const content = fs.readFileSync(filePath, 'utf8');
    const rawMatch = content.match(/const STUDENTS_RAW = (\[[\s\S]*?\]);/);
    const toneMatch = content.match(/function removeVietnameseTones\(str\) \{[\s\S]*?\n\}/);
    const findMatch = content.match(/function findStudents\(query\) \{[\s\S]*?\n\}/);
    const parseMatch = content.match(/function parseToken\(rawToken, defaultDelta = 1\) \{[\s\S]*?\n\}/);
    const strictMatch = content.match(/function findStrictSpanMatches\(phrase\) \{[\s\S]*?\n\}/);
    const expandMatch = content.match(/function expandMultiStudentToken\(rawToken, defaultDelta = 1\) \{[\s\S]*?\n\}/);
    const allMatch = content.match(/function isAllStudentsQuery\(q\) \{[\s\S]*?\n\}/);
    const ctx = vm.createContext({});
    vm.runInContext([
      rawMatch[0],
      'let students = STUDENTS_RAW.map(s => ({ ...s, points: 0 }));',
      toneMatch[0],
      allMatch[0],
      findMatch[0],
      parseMatch[0],
      strictMatch[0],
      expandMatch[0]
    ].join('\n'), ctx);

    const toArr = (arr) => Array.from(arr);

    // 1. Space-separated single names: "tuấn mi sơn nhật"
    const r1 = ctx.expandMultiStudentToken('tuấn mi sơn nhật', 1);
    assert.deepStrictEqual(toArr(r1.map(x => ctx.findStudents(x.query)[0].stt)), [39, 19, 32, 26]);
    assert.deepStrictEqual(toArr(r1.map(x => x.delta)), [1, 1, 1, 1]);

    // 2. Space-separated with trailing delta: "tuấn mi sơn nhật +2"
    const r2 = ctx.expandMultiStudentToken('tuấn mi sơn nhật +2', 1);
    assert.deepStrictEqual(toArr(r2.map(x => ctx.findStudents(x.query)[0].stt)), [39, 19, 32, 26]);
    assert.deepStrictEqual(toArr(r2.map(x => x.delta)), [2, 2, 2, 2]);

    // 3. Multi-word names mixed in: "gia bảo minh anh sơn"
    const r3 = ctx.expandMultiStudentToken('gia bảo minh anh sơn', 1);
    assert.deepStrictEqual(toArr(r3.map(x => ctx.findStudents(x.query)[0].stt)), [5, 3, 32]);

    // 4. Per-student signed deltas: "tuấn +2 mi -1 sơn nhật"
    const r4 = ctx.expandMultiStudentToken('tuấn +2 mi -1 sơn nhật', 1);
    assert.deepStrictEqual(toArr(r4.map(x => ctx.findStudents(x.query)[0].stt)), [39, 19, 32, 26]);
    assert.deepStrictEqual(toArr(r4.map(x => x.delta)), [2, -1, 1, 1]);

    // 5. Space-separated STTs: "7 11 19"
    const r5 = ctx.expandMultiStudentToken('7 11 19', 1);
    assert.deepStrictEqual(toArr(r5.map(x => ctx.findStudents(x.query)[0].stt)), [7, 11, 19]);

    // 6. Abbreviated forms: "m.anh k.vy"
    const r6 = ctx.expandMultiStudentToken('m.anh k.vy', 1);
    assert.deepStrictEqual(toArr(r6.map(x => ctx.findStudents(x.query)[0].stt)), [3, 43]);

    // 7. Single full name stays single
    const r7 = ctx.expandMultiStudentToken('Trương Minh Anh', 1);
    assert.strictEqual(r7.length, 1);
    assert.strictEqual(ctx.findStudents(r7[0].query)[0].stt, 3);
  });
});
