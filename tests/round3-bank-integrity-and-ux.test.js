/**
 * Round 3 Comprehensive Verification Suite:
 * - Grade-11 Question Bank Sync, Option Balance, Unique IDs & Explanation Letter Accuracy
 * - Sinh học 11 MOET Decision 764 3-Part Completeness (MCQ + TF + Short Answer)
 * - Exam-Mode TF Group Explanation Leak Protection
 * - Runtime Shuffle Explanation Sync & Consistent Short-Answer Grading (Quiz Review + Study Practice)
 * - Service Worker Offline Pre-Cache Integrity
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { sanitizeLegacyLessonQuestions } = require('../engine/subject-loader.js');
const EngineScoring = require('../engine/scoring.js');
const ClientScoring = require('../public/js/scoring-engine.js');
const DataLoader = require('../public/js/data-loader.js');
const BlueprintGenerator = require('../engine/blueprint-generator.js');
const Quiz = require('../public/js/quiz.js');
const { Study } = require('../public/js/study.js');

const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const PUB_DATA_DIR = path.join(ROOT, 'public', 'data');
const SUBJECT_FILES = [
  'toan11.json',
  'vatli11.json',
  'hoahoc11.json',
  'tienganh11.json',
  'lichsu11.json',
  'sinhhoc11.json'
];
const LETTERS = ['A', 'B', 'C', 'D'];

describe('Round 3 — 1. Grade-11 Question Bank Integrity, Option Balance & Explanation Accuracy', () => {
  test('data/*11.json and public/data/*11.json (+ subjects.json) stay 100% synced, with zero *12.json or public V2 bank', () => {
    for (const file of ['subjects.json', ...SUBJECT_FILES]) {
      const rawData = fs.readFileSync(path.join(DATA_DIR, file), 'utf8');
      const rawPub = fs.readFileSync(path.join(PUB_DATA_DIR, file), 'utf8');
      assert.equal(rawData, rawPub, `data/${file} and public/data/${file} must match byte-for-byte`);
    }

    assert.equal(fs.existsSync(path.join(PUB_DATA_DIR, 'question-bank-v2.json')), false, 'question-bank-v2.json must NEVER exist in public/data/');
    const leaky12InData = fs.readdirSync(DATA_DIR).filter(f => f.endsWith('12.json'));
    const leaky12InPub = fs.readdirSync(PUB_DATA_DIR).filter(f => f.endsWith('12.json'));
    assert.deepEqual(leaky12InData, [], 'No *12.json allowed in data/');
    assert.deepEqual(leaky12InPub, [], 'No *12.json allowed in public/data/');
  });

  test('Every MCQ, Short Answer, and TF Group across all 6 Grade-11 banks has a unique ID and accurate explanation letter', () => {
    const globalIds = new Set();

    for (const file of SUBJECT_FILES) {
      const bank = JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8'));
      const dist = [0, 0, 0, 0];
      let mcqCount = 0;

      for (const lesson of bank.lessons) {
        for (const q of (lesson.questions || [])) {
          assert.ok(q.id && typeof q.id === 'string', `${file}: question must have non-empty string id`);
          assert.equal(globalIds.has(q.id), false, `${file}: duplicate question id ${q.id}`);
          globalIds.add(q.id);

          if (q.type === 'mcq') {
            mcqCount++;
            assert.ok([0, 1, 2, 3].includes(q.correct), `${q.id}: correct index must be 0..3`);
            dist[q.correct]++;

            for (const opt of q.options) {
              assert.equal(/^[A-D][\.\)\:]\s/.test(String(opt).trim()), false, `${q.id}: option "${opt}" must not bake A-D letter prefix`);
            }

            const expectedLetter = LETTERS[q.correct];
            const match = (q.explanation || '').match(/(?:Chọn|Correct|Answer|Đáp án(?:\s+đúng)?(?:\s+là)?|Phương án)\s*:?\s*\**([ABCD])(?=[^\p{L}\p{N}]|$)/iu);
            if (match) {
              assert.equal(
                match[1].toUpperCase(),
                expectedLetter,
                `${q.id}: explanation cites "${match[1]}" but correct index ${q.correct} is "${expectedLetter}"`
              );
            }
          } else if (q.type === 'shortanswer') {
            const ans = q.correctAnswer !== undefined ? q.correctAnswer : q.correct;
            assert.ok(ans !== undefined && String(ans).trim() !== '', `${q.id}: shortanswer must have non-empty answer`);
          }
        }

        for (const g of (lesson.questionGroups || [])) {
          assert.ok(g.id && typeof g.id === 'string', `${file}: TF group must have non-empty string id`);
          assert.equal(globalIds.has(g.id), false, `${file}: duplicate TF group id ${g.id}`);
          globalIds.add(g.id);
          assert.equal(g.type, 'tf-group', `${g.id}: TF group must have type "tf-group"`);
        }
      }

      // Check balanced MCQ option distribution (no single option starved or dominant)
      for (let idx = 0; idx < 4; idx++) {
        const share = dist[idx] / mcqCount;
        assert.ok(share >= 0.15 && share <= 0.35, `${file}: option ${LETTERS[idx]} share ${(share * 100).toFixed(1)}% out of balanced range`);
      }

      if (file === 'hoahoc11.json') {
        assert.deepEqual(dist, [5, 5, 5, 5], 'hoahoc11.json must have exact 5/5/5/5 A-D distribution');
      }
      if (file === 'lichsu11.json') {
        assert.deepEqual(dist, [20, 20, 20, 20], 'lichsu11.json must have exact 20/20/20/20 A-D distribution');
      }
    }
  });

  test('sinhhoc11.json satisfies full MOET Decision 764 3-part blueprint (18 MCQ + 4 TF + 6 Short Answer)', () => {
    const bio = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'sinhhoc11.json'), 'utf8'));
    const pool = [];
    for (const lesson of bio.lessons) {
      let lessonSa = 0;
      for (const q of (lesson.questions || [])) {
        pool.push(q);
        if (q.type === 'shortanswer') lessonSa++;
      }
      assert.ok(lessonSa >= 2, `Sinh học 11 "${lesson.name}" must contain at least 2 shortanswer questions`);
      for (const g of (lesson.questionGroups || [])) {
        pool.push(g);
      }
    }

    const assembled = BlueprintGenerator.assembleExam(pool, 'sinhhoc11');
    assert.equal(assembled.hasShortage, false, 'Sinh học 11 blueprint assembly must have zero shortages');
    assert.equal(assembled.totalQuestions, 28, 'Sinh học 11 assembled exam must have 28 items (18 MCQ + 4 TF + 6 SA)');
  });
});

describe('Round 3 — 2. Security Sanitization, Dynamic Shuffle Explanation Sync & Official Blueprints', () => {
  test('sanitizeLegacyLessonQuestions strips group-level and statement-level explanations in exam mode', () => {
    const hoa = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'hoahoc11.json'), 'utf8'));
    const sanitized = sanitizeLegacyLessonQuestions(hoa);

    for (const lesson of sanitized.lessons) {
      for (const q of lesson.questions) {
        assert.equal(q.correct, undefined);
        assert.equal(q.correctAnswer, undefined);
        assert.equal(q.explanation, undefined);
      }
      for (const g of lesson.questionGroups) {
        assert.equal(g.explanation, undefined, 'TF group-level explanation must be stripped in exam mode');
        assert.equal(g.solution, undefined);
        for (const s of g.statements) {
          assert.equal(s.correct, undefined);
          assert.equal(s.explanation, undefined);
        }
      }
    }
  });

  test('DataLoader._shuffleMcqOptions updates Vietnamese & English explanation letters when option index moves', () => {
    const origShuffle = DataLoader.shuffle;
    try {
      // Deterministic reverse order: index 0 moves to index 3 (A -> D)
      DataLoader.shuffle = (arr) => [...arr].reverse();

      const viShuffled = DataLoader._shuffleMcqOptions({
        id: 'test_vi',
        options: ['Đúng', 'Nhiễu 1', 'Nhiễu 2', 'Nhiễu 3'],
        correct: 0,
        explanation: 'Áp dụng định luật bảo toàn năng lượng. Chọn A.'
      });
      assert.equal(viShuffled.correct, 3);
      assert.equal(viShuffled.options[3], 'Đúng');
      assert.ok(viShuffled.explanation.endsWith('Chọn D.'), `Expected "Chọn D.", got "${viShuffled.explanation}"`);

      const enShuffled = DataLoader._shuffleMcqOptions({
        id: 'test_en',
        options: ['balanced', 'balance', 'balancing', 'imbalanced'],
        correct: 0,
        explanation: "'balanced diet' is a fixed collocation. Correct: A."
      });
      assert.equal(enShuffled.correct, 3);
      assert.ok(enShuffled.explanation.endsWith('Correct: D.'), `Expected "Correct: D.", got "${enShuffled.explanation}"`);

      const histShuffled = DataLoader._shuffleMcqOptions({
        id: 'test_hist',
        options: ['tư sản', 'nông dân', 'địa chủ', 'công nhân'],
        correct: 0,
        explanation: 'Đáp án đúng là A: tư sản.'
      });
      assert.equal(histShuffled.correct, 3);
      assert.ok(histShuffled.explanation.startsWith('Đáp án đúng là D:'), `Expected "Đáp án đúng là D:", got "${histShuffled.explanation}"`);
    } finally {
      DataLoader.shuffle = origShuffle;
    }
  });

  test('ScoringEngine recognizes full official Decision 764 blueprints for Sinh học and Lịch sử', () => {
    const bioExam = [
      ...Array.from({ length: 18 }, (_, i) => ({ id: `m${i}`, type: 'mcq', correct: 0 })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `t${i}`,
        type: 'tf-group',
        statements: [{ correct: true }, { correct: false }, { correct: true }, { correct: false }]
      })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, type: 'shortanswer', correctAnswer: '4' }))
    ];
    assert.equal(EngineScoring.scoreExam(bioExam, {}, 'sinhhoc11').isOfficialBlueprint, true);
    assert.equal(ClientScoring.scoreExam(bioExam, {}, 'sinhhoc11').isOfficialBlueprint, true);

    const histExam = [
      ...Array.from({ length: 20 }, (_, i) => ({ id: `hm${i}`, type: 'mcq', correct: 1 })),
      ...Array.from({ length: 4 }, (_, i) => ({
        id: `ht${i}`,
        type: 'tf-group',
        statements: [{ correct: true }, { correct: true }, { correct: false }, { correct: false }]
      }))
    ];
    assert.equal(EngineScoring.scoreExam(histExam, {}, 'lichsu11').isOfficialBlueprint, true);
    assert.equal(ClientScoring.scoreExam(histExam, {}, 'lichsu11').isOfficialBlueprint, true);
  });
});

describe('Round 3 — 3. Quiz Review, Study Practice SA Normalization & PWA Pre-Cache Verification', () => {
  test('Quiz.review() and Study.practiceSubmitSA() evaluate comma decimals and numeric equivalence consistently', () => {
    const elements = {};
    const makeEl = (id) => ({
      id,
      innerHTML: '',
      value: '',
      textContent: '',
      style: {},
      classList: {
        _set: new Set(['hidden']),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); }
      }
    });

    const prevDoc = global.document;
    try {
      elements['review-section'] = makeEl('review-section');
      elements['review-list'] = makeEl('review-list');
      Quiz.questions = [
        {
          id: 'sa_num_01',
          type: 'shortanswer',
          question: 'Tính giá trị $x$',
          correct: '1.5',
          explanation: 'Kết quả là 1,5.'
        }
      ];
      Quiz.answers = { 0: '1,50' };

      global.document = {
        getElementById: (id) => elements[id] || null
      };

      Quiz.review();
      assert.ok(elements['review-list'].innerHTML.includes('review-item correct'), 'Quiz.review() must mark "1,50" as correct for "1.5"');

      // Now test Study.practiceSubmitSA with Vietnamese comma decimal and explanation slot reveal
      elements['practice-next-btn'] = makeEl('practice-next-btn');
      elements['practice-sa-input'] = makeEl('practice-sa-input');
      elements['practice-sa-input'].value = '1,5';
      elements['practice-sa-container'] = makeEl('practice-sa-container');
      elements['practice-explanation-slot'] = makeEl('practice-explanation-slot');

      Study.mode = 'practice';
      Study.subject = '';
      Study.questions = [Quiz.questions[0]];
      Study.practiceQueue = [0];
      Study.practiceScore = { correct: 0, wrong: 0 };
      Study.practiceMastered = 0;
      Study.totalOriginalQuestions = 1;
      Study.currentPracticeQuestion = Quiz.questions[0];

      Study.practiceSubmitSA();
      assert.equal(Study.practiceScore.correct, 1, 'Study.practiceSubmitSA must accept "1,5" for "1.5"');
      assert.equal(Study.practiceQueue.length, 0, 'Mastered question must leave practiceQueue');
      assert.equal(elements['practice-explanation-slot'].classList.contains('hidden'), false, 'Practice mode must reveal pedagogical explanation after answer');
      assert.ok(elements['practice-explanation-slot'].innerHTML.includes('pedagogical-solution'), 'Explanation slot must render structured pedagogical accordion');
    } finally {
      global.document = prevDoc;
    }
  });

  test('Service Worker STATIC_SHELL pre-caches all 6 Grade-11 banks and every URL resolves to an existing asset', () => {
    const swContent = fs.readFileSync(path.join(ROOT, 'public', 'sw.js'), 'utf8');
    const match = swContent.match(/STATIC_SHELL\s*=\s*\[([\s\S]*?)\];/);
    assert.ok(match, 'STATIC_SHELL array must exist in public/sw.js');
    const urls = [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]);

    for (const file of SUBJECT_FILES) {
      assert.ok(urls.includes(`/data/${file}`), `STATIC_SHELL must pre-cache /data/${file} for offline study`);
    }
    assert.equal(urls.includes('/data/question-bank-v2.json'), false, 'STATIC_SHELL must NOT reference protected V2 bank');

    for (const u of urls) {
      if (u === '/') continue;
      const rel = u.replace(/^\//, '');
      const existsInPublic = fs.existsSync(path.join(ROOT, 'public', rel));
      const existsInData = u.startsWith('/data/') && fs.existsSync(path.join(ROOT, rel));
      assert.ok(existsInPublic || existsInData, `Pre-cached SW asset ${u} must exist on disk`);
    }
  });
});
