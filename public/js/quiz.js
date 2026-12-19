/**
 * Quiz Module - Quiz rendering, assessment & scoring engine (NTMK Rebuild Phase 02)
 * Supports MCQ, MOET True/False Group (Decision 764/QĐ-BGDĐT partial scoring),
 * Short Answer normalization, Formula KaTeX rendering, session persistence & reload recovery.
 */

let formulaRendererModule = (typeof FormulaRenderer !== 'undefined') ? FormulaRenderer : null;
if (!formulaRendererModule && typeof require !== 'undefined') {
  try {
    formulaRendererModule = require('./formula-renderer.js');
  } catch (e) {}
}

let scoringEngineModule = (typeof ScoringEngine !== 'undefined') ? ScoringEngine : null;
if (!scoringEngineModule && typeof require !== 'undefined') {
  try {
    scoringEngineModule = require('./scoring-engine.js');
  } catch (e) {}
}

const Quiz = {
  currentQuestionIndex: 0,
  questions: [],
  answers: {},     // MCQ: { index: selectedOption }, TF-Group: { index: {0: bool, 1: bool, ...} }, SA: { index: text }
  subject: null,
  isSubmitting: false,
  isSubmitted: false,
  flaggedQuestions: new Set(),
  sidebarFilter: 'all',
  fontSizeLevel: 0,
  STORAGE_KEY: 'ntmk_active_exam_session_v2',

  /**
   * Initialize quiz
   */
  init(data) {
    this.sessionId = data.serverSessionId || crypto.randomUUID();
    this.serverSessionId = data.serverSessionId || null;
    this.serverSessionToken = data.serverSessionToken || null;
    this.subject = data.subject;
    if (typeof document !== 'undefined' && document.body && this.subject) {
      document.body.dataset.subject = this.subject;
    }
    this.answers = {};
    this.currentQuestionIndex = 0;
    this.questions = data.questions || [];
    this.isSubmitting = false;
    this.isSubmitted = false;
    this.flaggedQuestions = new Set();
    this.lastMistakeQuestions = [];

    this.saveSession();
    this.render();
  },

  /**
   * Restore quiz from existing session (F5 Reload Recovery)
   */
  restoreSession(session) {
    if (!session || !session.questions || session.questions.length === 0) return false;
    this.untimed = Boolean(session.untimed);
    this.sessionId = session.id || crypto.randomUUID();
    this.subject = session.subjectId || session.subject;
    if (typeof document !== 'undefined' && document.body && this.subject) {
      document.body.dataset.subject = this.subject;
    }
    this.questions = session.questions;
    this.answers = session.answers || {};
    this.currentQuestionIndex = session.currentQuestionIndex || 0;
    this.isSubmitting = false;
    this.isSubmitted = false;
    this.flaggedQuestions = new Set(session.flags || []);

    this.render();
    return true;
  },

  /**
   * Persist session state to storage for reload recovery
   */
  saveSession() {
    try {
      if (this.isSubmitted) return;
      const session = {
        id: this.sessionId,
        untimed: Boolean(this.untimed),
        subjectId: this.subject,
        questions: this.questions,
        answers: this.answers,
        flags: Array.from(this.flaggedQuestions),
        currentQuestionIndex: this.currentQuestionIndex,
        status: 'in_progress',
        updatedAt: Date.now()
      };
      sessionStorage.setItem(this.STORAGE_KEY, JSON.stringify(session));
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(session));
    } catch (e) {
      console.warn('Failed to save quiz session:', e);
    }
  },

  /**
   * Clear active session upon submission
   */
  clearSession() {
    try {
      sessionStorage.removeItem(this.STORAGE_KEY);
      localStorage.removeItem(this.STORAGE_KEY);
    } catch (e) {}
  },

  /**
   * Helper: Render math/formula or escape HTML safely
   */
  renderContent(text) {
    const fr = (typeof FormulaRenderer !== 'undefined' ? FormulaRenderer : formulaRendererModule);
    if (fr && fr.render) {
      return fr.render(text);
    }
    return this.escapeHtml(text);
  },

  renderQuestion() {
    return this.render();
  },

  /**
   * Convert shorthand math notation into KaTeX-compatible LaTeX
   */
  convertMathShorthand(val) {
    if (typeof val !== 'string') return '';
    let s = val.trim();
    if (!s) return '';

    // Convert sqrt(...) and sqrtN
    s = s.replace(/sqrt\(([^)]+)\)/g, '\\sqrt{$1}');
    s = s.replace(/sqrt([0-9a-zA-Z]+)/g, '\\sqrt{$1}');
    s = s.replace(/√\(([^)]+)\)/g, '\\sqrt{$1}');
    s = s.replace(/√([0-9a-zA-Z]+)/g, '\\sqrt{$1}');
    s = s.replace(/√/g, '\\sqrt{}');

    // Convert * to \times
    s = s.replace(/\*/g, ' \\times ');

    // Convert pi to \pi
    s = s.replace(/(?<![a-zA-Z\\])pi(?![a-zA-Z])/g, '\\pi');

    // Convert powers like ^2
    s = s.replace(/^\^/g, '{}^');

    // Convert decimal comma in numbers (e.g. 1,5 -> 1{,}5)
    s = s.replace(/(\d+),(\d+)/g, '$1{,}$2');

    // Convert fraction shorthand: a/b, (a)/(b), (a)/b, a/(b)
    s = s.replace(/\(([^)]+)\)\s*\/\s*\(([^)]+)\)/g, '\\frac{$1}{$2}');
    s = s.replace(/\(([^)]+)\)\s*\/\s*([a-zA-Z0-9_]+)/g, '\\frac{$1}{$2}');
    s = s.replace(/([a-zA-Z0-9_]+)\s*\/\s*\(([^)]+)\)/g, '\\frac{$1}{$2}');
    s = s.replace(/([a-zA-Z0-9_]+)\s*\/\s*([a-zA-Z0-9_]+)/g, '\\frac{$1}{$2}');

    return s;
  },

  /**
   * Update real-time KaTeX preview for Short Answer questions
   */
  updateMathPreview(val) {
    const raw = (val !== undefined && val !== null) ? String(val).trim() : '';
    const latex = this.convertMathShorthand ? this.convertMathShorthand(raw) : raw;
    let html = '';

    if (raw) {
      if (typeof window !== 'undefined' && typeof window.renderKatex === 'function') {
        try {
          const res = window.renderKatex(latex);
          if (typeof res === 'string') html = res;
        } catch (e) {
          html = '';
        }
      }

      if (!html) {
        const kx = (typeof window !== 'undefined' && window.katex) || (typeof katex !== 'undefined' && katex ? katex : null);
        if (kx && typeof kx.renderToString === 'function') {
          try {
            html = kx.renderToString(latex, { displayMode: false, throwOnError: false });
          } catch (e) {
            html = '';
          }
        }
      }

      if (!html) {
        const fr = (typeof FormulaRenderer !== 'undefined' ? FormulaRenderer : formulaRendererModule);
        if (fr && typeof fr.renderMath === 'function') {
          try {
            html = fr.renderMath(latex, false);
          } catch (e) {
            html = '';
          }
        }
      }

      if (!html) {
        html = `<span class="formula-inline fallback">${this.escapeHtml(latex)}</span>`;
      }
    }

    if (typeof document !== 'undefined') {
      const previewEl = document.querySelector('.sa-math-live-preview') || document.getElementById('sa-math-preview');
      if (previewEl) {
        previewEl.innerHTML = html || '<span class="sa-math-placeholder">Xem trước công thức (KaTeX live preview)</span>';
      }
    }

    return html;
  },

  setSidebarFilter(filter) {
    this.sidebarFilter = filter;
    ['all', 'unanswered', 'flagged'].forEach(f => {
      const btn = document.getElementById(`tab-filter-${f}`);
      if (btn) btn.classList.toggle('active', f === filter);
    });
    this.renderDots();
  },

  insertMathSymbol(sym) {
    const el = document.getElementById('sa-input-field');
    if (!el) return;
    if (sym === 'BACKSPACE') {
      el.value = el.value.slice(0, -1);
    } else if (sym === 'FRACTION') {
      el.value += '\\frac{}{}';
    } else if (sym === 'POW2') {
      el.value += '^2';
    } else if (sym === 'SQRT' || sym === '√') {
      el.value += '\\sqrt{}';
    } else {
      el.value += sym;
    }
    if (typeof el.focus === 'function') el.focus();
    this.inputShortAnswer(el.value);
    this.updateMathPreview(el.value);
  },

  toggleFlag(idx = this.currentQuestionIndex) {
    if (!this.flaggedQuestions) this.flaggedQuestions = new Set();
    if (this.flaggedQuestions.has(idx)) {
      this.flaggedQuestions.delete(idx);
    } else {
      this.flaggedQuestions.add(idx);
      if (typeof SoundFX !== 'undefined' && SoundFX.playClick) SoundFX.playClick();
    }
    this.saveSession();
    this.render();
  },

  changeFontSize(delta) {
    this.fontSizeLevel = Math.max(-2, Math.min(3, this.fontSizeLevel + delta));
    if (typeof document === 'undefined') return;
    const mainEl = document.querySelector('.quiz-main');
    if (mainEl) {
      const ptSizes = ['0.85rem', '0.92rem', '1.05rem', '1.18rem', '1.3rem', '1.45rem'];
      const targetSize = ptSizes[this.fontSizeLevel + 2];
      mainEl.style.fontSize = targetSize;
      const qText = document.getElementById('q-text');
      if (qText) qText.style.fontSize = targetSize;
    }
  },

  toggleZenMode() {
    if (typeof document !== 'undefined') {
      document.body.classList.toggle('zen-mode');
    }
  },

  render() {
    if (typeof document === 'undefined') return;
    const q = this.questions[this.currentQuestionIndex];
    if (!q) return;

    const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
    const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';

    // Update type badge
    const typeBadge = document.getElementById('q-type-badge');
    if (typeBadge) {
      if (isGroup) {
        typeBadge.textContent = 'Đúng/Sai (Phần II)';
        typeBadge.className = 'question-type-badge tf';
      } else if (isShortAnswer) {
        typeBadge.textContent = 'Trả lời ngắn (Phần III)';
        typeBadge.className = 'question-type-badge sa';
      } else {
        typeBadge.textContent = 'Trắc nghiệm (Phần I)';
        typeBadge.className = 'question-type-badge';
      }
    }

    // Update progress
    const progressEl = document.getElementById('quiz-progress');
    if (progressEl) {
      progressEl.textContent = `${this.currentQuestionIndex + 1}/${this.questions.length}`;
      if (!progressEl.dataset.scrollBound) {
        progressEl.dataset.scrollBound = 'true';
        progressEl.style.cursor = 'pointer';
        progressEl.setAttribute('role', 'button');
        progressEl.setAttribute('tabindex', '0');
        progressEl.setAttribute('title', 'Bấm để cuộn nhanh tới bảng danh sách câu hỏi');
        const jumpToPalette = () => {
          const target = document.getElementById('question-dots') || document.querySelector('.quiz-sidebar');
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            target.classList.add('highlight-pulse');
            setTimeout(() => target.classList.remove('highlight-pulse'), 1200);
          }
        };
        progressEl.addEventListener('click', jumpToPalette);
        progressEl.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            jumpToPalette();
          }
        });
      }
    }

    const qNumEl = document.getElementById('q-num');
    if (qNumEl) {
      qNumEl.textContent = this.currentQuestionIndex + 1;
    }

    const flagBtn = document.getElementById('q-flag-btn');
    if (flagBtn) {
      const isFlagged = this.flaggedQuestions && this.flaggedQuestions.has(this.currentQuestionIndex);
      flagBtn.className = `btn-flag-toggle ${isFlagged ? 'active' : ''}`;
      const flagSvg = isFlagged
        ? '<svg class="ui-icon ui-icon-sm" viewBox="0 0 24 24" width="16" height="16" fill="currentColor" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>'
        : '<svg class="ui-icon ui-icon-sm" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z"/><line x1="4" x2="4" y1="22" y2="15"/></svg>';
      flagBtn.innerHTML = `${flagSvg} <span>${isFlagged ? 'Đã cắm cờ' : 'Cắm cờ'}</span>`;
    }

    const qTextEl = document.getElementById('q-text');
    const container = document.getElementById('options-container');

    if (isGroup) {
      // === TF GROUP: Split-Pane (passage on left, statements on right) ===
      const imgHtml = q.image ? `<div class="question-image"><img src="${q.image}" alt="Hình minh họa" loading="lazy"></div>` : '';
      const passageHtml = this.renderContent(q.passage || q.prompt || '');
      const groupAnswers = this.answers[this.currentQuestionIndex] || {};
      const statements = (q.tfPayload && q.tfPayload.statements) || q.statements || [];

      qTextEl.innerHTML = '';
      container.innerHTML = `
        <div class="tf-split-layout">
          <div class="tf-split-passage-pane">
            <span class="passage-badge"><svg class="ui-icon ui-icon-xs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg> NGỮ LIỆU / ĐOẠN TƯ LIỆU ĐỌC HIỂU</span>
            <div class="question-passage" data-subject="${this.subject || (q.id && q.id.split('_')[0]) || ''}">${passageHtml}</div>
            ${imgHtml}
          </div>
          <div class="tf-split-statements-pane">
            <div class="statements-header-hint">
              Thí sinh chọn Đúng [Đ] hoặc Sai [S] cho từng mệnh đề sau:
            </div>
            ${statements.map((stmt, si) => {
              const userAnswer = groupAnswers[si];
              const isDung = userAnswer === true;
              const isSai = userAnswer === false;
              const rawText = stmt.statement || stmt.question || '';
              const stmtText = rawText.replace(/^[a-dA-D][\)\.\:\-]\s*/, '');

              return `
                <div class="tf-statement">
                  <div class="tf-statement-text">
                    <strong>${String.fromCharCode(97 + si)})</strong> ${this.renderContent(stmtText)}
                  </div>
                  <div class="tf-buttons">
                    <button class="tf-btn${isDung ? ' selected' : ''}" onclick="Quiz.selectTF(${si}, true)" aria-label="Chọn Đúng">Đúng</button>
                    <button class="tf-btn${isSai ? ' selected' : ''}" onclick="Quiz.selectTF(${si}, false)" aria-label="Chọn Sai">Sai</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;

    } else if (isShortAnswer) {
      // === SHORT ANSWER ===
      const promptText = q.question || q.prompt || '';
      qTextEl.innerHTML = this.renderContent(promptText);

      const userText = this.answers[this.currentQuestionIndex] || '';

      container.innerHTML = `
        <div class="sa-container">
          <label for="sa-input-field" class="sr-only">Nhập câu trả lời</label>
          <div class="sa-math-keypad" role="toolbar" aria-label="Bàn phím ký hiệu toán học nhanh">
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('-')">-</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('/')">/</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol(',')">,</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('.')">.</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('FRACTION')" title="Phân số [a/b]">a/b</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('POW2')" title="Bình phương [x²]">x²</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('√')" title="Căn bậc hai [√]">√</button>
            <button type="button" class="math-key-btn" onclick="Quiz.insertMathSymbol('π')">π</button>
            <button type="button" class="math-key-btn clear" onclick="Quiz.insertMathSymbol('BACKSPACE')" title="Xóa ký tự cuối">⌫ Xóa</button>
          </div>
          <input type="text"
                 id="sa-input-field"
                 class="sa-input"
                 placeholder="Nhập kết quả hoặc số cần điền..."
                 value="${this.escapeHtml(userText)}"
                 oninput="Quiz.inputShortAnswer(this.value); Quiz.updateMathPreview(this.value)">
          <div class="sa-math-live-preview" id="sa-math-preview" aria-live="polite"></div>
          <div style="font-size: 0.85rem; color: var(--text-dim); margin-top: 8px; display: flex; align-items: center; gap: 6px;">
            <svg class="ui-icon ui-icon-xs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/></svg>
            <span>Hỗ trợ cả số thập phân dấu phẩy (vd: 1,5) và dấu chấm (vd: 1.5).</span>
          </div>
        </div>
      `;

      if (userText) {
        this.updateMathPreview(userText);
      } else {
        this.updateMathPreview('');
      }
    } else {
      // === MCQ: single question with options ===
      const mcqImgHtml = q.image ? `<div class="question-image"><img src="${q.image}" alt="Hình minh họa" loading="lazy"></div>` : '';
      const promptText = q.question || q.prompt || '';
      qTextEl.innerHTML = `${this.renderContent(promptText)}${mcqImgHtml}`;

      const letters = 'ABCD';
      const selected = this.answers[this.currentQuestionIndex];
      const options = (q.mcqPayload && q.mcqPayload.options) || q.options || [];

      container.innerHTML = options.map((opt, i) => {
        const isSelected = selected === i;
        return `
          <button class="option${isSelected ? ' selected' : ''}"
                  onclick="Quiz.selectOption(${i})">
            <span class="option-letter">${letters[i] || (i + 1)}</span>
            <span class="option-text">${this.renderContent(opt)}</span>
            <span class="option-shortcut-hint">[${letters[i]}]</span>
          </button>
        `;
      }).join('');
    }

    this.renderDots();

    // Nav buttons
    const btnPrev = document.getElementById('btn-prev');
    if (btnPrev) btnPrev.disabled = this.currentQuestionIndex === 0;

    const isLast = this.currentQuestionIndex === this.questions.length - 1;
    const btnNext = document.getElementById('btn-next');
    const btnSubmit = document.getElementById('btn-submit');
    if (btnNext) btnNext.classList.toggle('hidden', isLast);
    if (btnSubmit) btnSubmit.classList.toggle('hidden', !isLast);

    // Micro-kinetic entrance animation on question transition
    const qCard = document.querySelector('.question-card');
    if (qCard) {
      qCard.classList.remove('question-entering');
      if (typeof qCard.offsetWidth === 'number') {
        void qCard.offsetWidth;
      }
      qCard.classList.add('question-entering');
    }
  },

  /**
   * Render question navigation dots
   */
  renderDots() {
    if (typeof document === 'undefined') return;
    const container = document.getElementById('question-dots');
    if (!container) return;

    ['all', 'unanswered', 'flagged'].forEach(f => {
      const btn = document.getElementById(`tab-filter-${f}`);
      if (btn) btn.classList.toggle('active', f === (this.sidebarFilter || 'all'));
    });

    container.innerHTML = this.questions.map((q, i) => {
      const isCurrent = i === this.currentQuestionIndex;
      const isFlagged = Boolean(this.flaggedQuestions && this.flaggedQuestions.has(i));
      let isAnswered = false;

      const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
      const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';
      const statements = (q.tfPayload && q.tfPayload.statements) || q.statements || [];

      if (isGroup) {
        const ga = this.answers[i];
        isAnswered = Boolean(ga && Object.keys(ga).length === statements.length);
      } else if (isShortAnswer) {
        isAnswered = this.answers[i] !== undefined && String(this.answers[i]).trim() !== '';
      } else {
        isAnswered = this.answers[i] !== undefined;
      }

      let matchesFilter = true;
      if (this.sidebarFilter === 'unanswered') matchesFilter = !isAnswered;
      else if (this.sidebarFilter === 'flagged') matchesFilter = isFlagged;

      let typeClass = '';
      if (isGroup) typeClass = ' tf-dot';
      if (isShortAnswer) typeClass = ' sa-dot';
      const filterStyle = matchesFilter ? '' : 'opacity: 0.22; transform: scale(0.88);';

      return `
        <div class="q-dot ${isCurrent ? 'current' : ''} ${isAnswered ? 'answered' : ''} ${isFlagged ? 'flagged' : ''}${typeClass}"
             style="${filterStyle}"
             title="Câu ${i + 1}${isFlagged ? ' (Đã cắm cờ)' : ''}${isAnswered ? ' (Đã làm)' : ' (Chưa làm)'}"
             onclick="Quiz.goTo(${i})">
          ${i + 1}
        </div>
      `;
    }).join('');
  },

  /**
   * Select MCQ answer
   */
  selectOption(index) {
    if (window.SoundFX) SoundFX.playClick();
    this.answers[this.currentQuestionIndex] = index;
    this.saveSession();
    this.render();
  },

  /**
   * Select TF statement answer
   */
  selectTF(statementIndex, value) {
    if (window.SoundFX) SoundFX.playClick();
    if (!this.answers[this.currentQuestionIndex]) {
      this.answers[this.currentQuestionIndex] = {};
    }
    this.answers[this.currentQuestionIndex][statementIndex] = value;
    this.saveSession();
    this.render();
  },

  /**
   * Input short answer text
   */
  inputShortAnswer(value) {
    this.answers[this.currentQuestionIndex] = value;
    this.saveSession();
    this.renderDots();
    this.updateMathPreview(value);
  },

  prev() {
    if (this.currentQuestionIndex > 0) {
      this.currentQuestionIndex--;
      this.saveSession();
      this.render();
    }
  },

  next() {
    if (this.currentQuestionIndex < this.questions.length - 1) {
      this.currentQuestionIndex++;
      this.saveSession();
      this.render();
    }
  },

  goTo(index) {
    if (index >= 0 && index < this.questions.length) {
      this.currentQuestionIndex = index;
      this.saveSession();
      this.render();
    }
  },

  /**
   * Submit quiz with MOET Partial Scoring and Duplicate Submission Prevention
   */
  submit(force = false) {
    if (this.isSubmitting || this.isSubmitted) {
      console.warn('Submission already in progress or completed.');
      return;
    }

    // Count unanswered questions
    let unanswered = 0;
    this.questions.forEach((q, i) => {
      const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
      const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';
      const statements = (q.tfPayload && q.tfPayload.statements) || q.statements || [];

      if (isGroup) {
        const ga = this.answers[i] || {};
        if (Object.keys(ga).length < statements.length) unanswered++;
      } else if (isShortAnswer) {
        if (!this.answers[i] || String(this.answers[i]).trim() === '') unanswered++;
      } else {
        if (this.answers[i] === undefined) unanswered++;
      }
    });

    if (unanswered > 0 && !force) {
      if (!confirm(`Còn ${unanswered} câu chưa hoàn thành đầy đủ. Bạn có chắc chắn muốn nộp bài?`)) {
        return;
      }
    }

    // Set lock
    this.isSubmitting = true;
    this.lastMistakeQuestions = [];

    if (this.serverSessionId && this.serverSessionToken && typeof fetch === 'function') {
      const userAnswers = {};
      this.questions.forEach((q, idx) => {
        const ans = this.answers[idx];
        if (ans === undefined || ans === null) return;
        const key = q.id || String(idx);
        const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
        const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';
        if (isGroup && typeof ans === 'object') {
          const cleanGroup = {};
          Object.keys(ans).forEach(k => {
            if (typeof ans[k] === 'boolean') cleanGroup[k] = ans[k];
          });
          if (Object.keys(cleanGroup).length > 0) userAnswers[key] = cleanGroup;
        } else if (isShortAnswer) {
          const strVal = String(ans).trim();
          if (strVal) userAnswers[key] = strVal;
        } else if (Number.isInteger(Number(ans))) {
          userAnswers[key] = Number(ans);
        }
      });

      fetch('/api/v2/exam/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: this.serverSessionId,
          token: this.serverSessionToken,
          userAnswers
        })
      })
        .then(r => (r.ok ? r.json() : Promise.reject(new Error('Submit failed'))))
        .then(resData => {
          this.isSubmitted = true;
          this.isSubmitting = false;
          this.clearSession();
          if (window.SoundFX) SoundFX.playVictory();
          if (typeof app !== 'undefined' && app.showResults) {
            app.showResults(
              Number(resData.rawScore || 0),
              Number(resData.maxScore || 10),
              this.sessionId,
              null
            );
          }
        })
        .catch(() => {
          this.isSubmitting = false;
          alert('Khong the cham diem de thi tu sinh luc nay. Vui long thu lai!');
        });
      return;
    }

    // Use Subject Scoring Engine if available, or robust built-in MOET scoring
    let earnedPoints = 0;
    let totalPoints = 0;

    const breakdown = {
      p1: { earned: 0, total: 0, count: 0, correct: 0 },
      p2: { earned: 0, total: 0, count: 0, correctFull: 0 },
      p3: { earned: 0, total: 0, count: 0, correct: 0 }
    };

    const TF_MOET_MAP = { 0: 0.0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 };

    this.questions.forEach((q, i) => {
      const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
      const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';

      if (isGroup) {
        // True/False group: Max 1.0 point under MOET QĐ 764
        breakdown.p2.count++;
        breakdown.p2.total += 1.0;
        totalPoints += 1.0;

        const ga = this.answers[i] || {};
        const statements = (q.tfPayload && q.tfPayload.statements) || q.statements || [];
        let correctCount = 0;

        statements.forEach((stmt, si) => {
          if (ga[si] !== undefined && ga[si] === stmt.correct) {
            correctCount++;
          }
        });

        const partial = TF_MOET_MAP[correctCount] || 0.0;
        earnedPoints += partial;
        breakdown.p2.earned += partial;
        if (correctCount === statements.length) breakdown.p2.correctFull++;

        if (correctCount < statements.length) {
          this.lastMistakeQuestions.push(q);
          if (window.MistakeStore) {
            MistakeStore.recordMistake({
              subjectId: this.subject,
              lessonName: q.lessonTitle || 'Bài thi trắc nghiệm',
              question: q,
              userAnswer: ga
            });
          }
          if (window.WrongTracker && this.subject) {
            WrongTracker.addWrong(this.subject, q);
          }
        }

      } else if (isShortAnswer) {
        // Short Answer: 1.0 point (or subject weighted)
        breakdown.p3.count++;
        breakdown.p3.total += 1.0;
        totalPoints += 1.0;

        const se = (typeof ScoringEngine !== 'undefined' ? ScoringEngine : scoringEngineModule);
        const isCorrect = Boolean(se && se.evaluateShortAnswer(this.answers[i], q).isCorrect);

        if (isCorrect) {
          earnedPoints += 1.0;
          breakdown.p3.earned += 1.0;
          breakdown.p3.correct++;
        } else {
          this.lastMistakeQuestions.push(q);
          if (window.MistakeStore) {
            MistakeStore.recordMistake({
              subjectId: this.subject,
              lessonName: q.lessonTitle || 'Bài thi trắc nghiệm',
              question: q,
              userAnswer: this.answers[i]
            });
          }
          if (window.WrongTracker && this.subject) {
            WrongTracker.addWrong(this.subject, q);
          }
        }

      } else {
        // MCQ: 1.0 point (or subject weighted)
        breakdown.p1.count++;
        breakdown.p1.total += 1.0;
        totalPoints += 1.0;

        const correctOpt = q.mcqPayload !== undefined
          ? q.mcqPayload.correctOptionIndex
          : (q.correctAnswer !== undefined ? q.correctAnswer : q.correct);

        const isMcqCorrect = (this.answers[i] !== undefined && Number(this.answers[i]) === Number(correctOpt));
        if (isMcqCorrect) {
          earnedPoints += 1.0;
          breakdown.p1.earned += 1.0;
          breakdown.p1.correct++;
        } else {
          this.lastMistakeQuestions.push(q);
          if (window.MistakeStore) {
            MistakeStore.recordMistake({
              subjectId: this.subject,
              lessonName: q.lessonTitle || 'Bài thi trắc nghiệm',
              question: q,
              userAnswer: this.answers[i]
            });
          }
          if (window.WrongTracker && this.subject) {
            WrongTracker.addWrong(this.subject, q);
          }
        }
      }
    });

    // Round cleanly
    breakdown.p1.earned = Math.round(breakdown.p1.earned * 100) / 100;
    breakdown.p2.earned = Math.round(breakdown.p2.earned * 100) / 100;
    breakdown.p3.earned = Math.round(breakdown.p3.earned * 100) / 100;

    earnedPoints = Math.round(earnedPoints * 100) / 100;
    totalPoints = Math.round(totalPoints * 100) / 100;

    this.isSubmitted = true;
    this.clearSession();

    if (window.SoundFX) SoundFX.playVictory();
    if (typeof app !== 'undefined' && app.showResults) {
      app.showResults(earnedPoints, totalPoints, this.sessionId, breakdown);
    }
  },

  /**
   * Detailed answer review screen
   */
  review() {
    const section = document.getElementById('review-section');
    const container = document.getElementById('review-list');
    if (!section || !container) return;

    const TF_MOET_MAP = { 0: 0.0, 1: 0.1, 2: 0.25, 3: 0.5, 4: 1.0 };

    container.innerHTML = this.questions.map((q, i) => {
      const isGroup = q.type === 'tf-group' || q.format === 'true_false_group';
      const isShortAnswer = q.type === 'shortanswer' || q.format === 'short_answer';

      if (isGroup) {
        const ga = this.answers[i] || {};
        const statements = (q.tfPayload && q.tfPayload.statements) || q.statements || [];
        let correctCount = 0;

        const statementsHtml = statements.map((stmt, si) => {
          const userVal = ga[si];
          const isCorrect = userVal !== undefined && userVal === stmt.correct;
          if (isCorrect) correctCount++;

          const userText = userVal === true ? 'Đúng' : userVal === false ? 'Sai' : 'Chưa trả lời';
          const correctText = stmt.correct ? 'Đúng' : 'Sai';
          const rawText = stmt.statement || stmt.question || '';
          const stmtText = rawText.replace(/^[a-dA-D][\)\.\:\-]\s*/, '');

          return `
            <div class="review-tf-statement ${isCorrect ? 'correct' : 'wrong'}">
              <span class="review-tf-label">${String.fromCharCode(97 + si)})</span>
              ${this.renderContent(stmtText)}
              <span class="review-tf-answer">
                <span class="review-status-tag ${isCorrect ? 'correct' : 'wrong'}">${isCorrect ? 'Đúng' : 'Sai'}</span>
                Bạn chọn: ${userText} ${!isCorrect ? `→ Đáp án: ${correctText}` : ''}
              </span>
              ${(!isCorrect && stmt.explanation) ? `<div class="review-tf-stmt-expl" style="width:100%; font-size:0.86rem; color:var(--text-sub); margin-top:4px;">${this.renderContent(stmt.explanation)}</div>` : ''}
            </div>
          `;
        }).join('');

        const scoreEarned = TF_MOET_MAP[correctCount] || 0.0;

        return `
          <div class="review-item tf-review">
            <div class="review-question" style="display:flex; justify-content:space-between; align-items:center;">
              <div>
                <span class="review-type">Đ/S (Phần II)</span>
                Câu ${i + 1}: Bài tập Đúng/Sai (${correctCount}/${statements.length} ý đúng)
              </div>
              <div style="font-weight:600; color: ${scoreEarned > 0 ? 'var(--color-success, #10b981)' : 'var(--color-danger, #ef4444)'}">
                Điểm: +${scoreEarned} / 1.0 đ
              </div>
            </div>
            <div class="review-passage-short">${this.renderContent(q.passage || q.prompt || '')}</div>
            ${statementsHtml}
            ${this.renderStructuredSolution(q)}
          </div>
        `;
      } else if (isShortAnswer) {
        const userText = String(this.answers[i] ?? '').trim();
        const normUser = userText.replace(/,/g, '.').toLowerCase();

        let accepted = [];
        if (q.shortAnswerPayload && Array.isArray(q.shortAnswerPayload.correctAnswers)) {
          accepted = q.shortAnswerPayload.correctAnswers.map(a => String(a).trim());
        } else {
          const ans = q.correctAnswer !== undefined ? q.correctAnswer : (q.correct !== undefined ? q.correct : '');
          accepted = [String(ans).trim()];
        }

        const se = (typeof ScoringEngine !== 'undefined' ? ScoringEngine : scoringEngineModule);
        const isCorrect = se
          ? se.evaluateShortAnswer(this.answers[i], q).isCorrect
          : (normUser !== '' && accepted.some(a => a.replace(/,/g, '.').toLowerCase() === normUser));
        const promptText = q.question || q.prompt || '';

        return `
          <div class="review-item ${isCorrect ? 'correct' : 'wrong'}">
            <div class="review-question">
              <span class="review-type">TLN (Phần III)</span>
              Câu ${i + 1}: ${this.renderContent(promptText)}
            </div>
            <div class="review-answer ${isCorrect ? 'correct' : 'wrong'}">
              <span class="review-status-tag ${isCorrect ? 'correct' : 'wrong'}">${isCorrect ? 'Đúng' : 'Sai'}</span>
              Bạn điền: ${userText ? this.escapeHtml(userText) : '<em>Chưa trả lời</em>'}
            </div>
            ${!isCorrect ? `
              <div class="review-answer correct">
                <span class="review-status-tag correct">Đáp án</span>
                ${accepted.map(a => this.escapeHtml(a)).join(' hoặc ')}
              </div>
            ` : ''}
            ${this.renderStructuredSolution(q)}
          </div>
        `;
      } else {
        const userAnswer = this.answers[i];
        const correctOpt = q.mcqPayload !== undefined
          ? q.mcqPayload.correctOptionIndex
          : (q.correctAnswer !== undefined ? q.correctAnswer : q.correct);

        const options = (q.mcqPayload && q.mcqPayload.options) || q.options || [];
        const isCorrect = userAnswer !== undefined && Number(userAnswer) === Number(correctOpt);
        const userText = userAnswer !== undefined && options[userAnswer] ? options[userAnswer] : 'Chưa trả lời';
        const correctText = options[correctOpt] || '';
        const promptText = q.question || q.prompt || '';

        return `
          <div class="review-item ${isCorrect ? 'correct' : 'wrong'}">
            <div class="review-question">
              <span class="review-type">TN (Phần I)</span>
              Câu ${i + 1}: ${this.renderContent(promptText)}
            </div>
            <div class="review-answer ${isCorrect ? 'correct' : 'wrong'}">
              <span class="review-status-tag ${isCorrect ? 'correct' : 'wrong'}">${isCorrect ? 'Đúng' : 'Sai'}</span>
              Bạn chọn: ${this.renderContent(userText)}
            </div>
            ${!isCorrect ? `
              <div class="review-answer correct">
                <span class="review-status-tag correct">Đáp án đúng</span>
                ${this.renderContent(correctText)}
              </div>
            ` : ''}
            ${this.renderStructuredSolution(q)}
          </div>
        `;
      }
    }).join('');

    section.classList.remove('hidden');
  },

  retry() {
    const revEl = document.getElementById('review-section');
    if (revEl) revEl.classList.add('hidden');
    this.clearSession();
    if (typeof app !== 'undefined' && app.startLearning) {
      app.startLearning();
    }
  },

  /**
   * Render Interactive Pedagogical Solution Accordion
   * Step-by-step breakdown, core method, and common pitfalls
   */
  renderStructuredSolution(q) {
    if (!q) return '';

    let method = '';
    let steps = [];
    let pitfall = '';

    // 1. Direct structured fields
    const obj = (typeof q.solution === 'object' && q.solution !== null) ? q.solution :
                (typeof q.pedagogicalSolution === 'object' && q.pedagogicalSolution !== null) ? q.pedagogicalSolution : q;

    if (obj.method || obj.solutionMethod || obj.coreMethod) {
      method = String(obj.method || obj.solutionMethod || obj.coreMethod).trim();
    }
    if (obj.steps || obj.solutionSteps) {
      const rawSteps = obj.steps || obj.solutionSteps;
      if (Array.isArray(rawSteps)) {
        steps = rawSteps.map(s => typeof s === 'string' ? s.trim() : (s.text || s.content || s.title || '')).filter(Boolean);
      } else if (typeof rawSteps === 'string') {
        steps = rawSteps.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      }
    }
    if (obj.pitfall || obj.pitfalls || obj.solutionPitfall || obj.commonPitfalls || obj.warning) {
      const rawPitfall = obj.pitfall || obj.pitfalls || obj.solutionPitfall || obj.commonPitfalls || obj.warning;
      if (Array.isArray(rawPitfall)) {
        pitfall = rawPitfall.join('; ');
      } else {
        pitfall = String(rawPitfall).trim();
      }
    }

    // 2. Text / markdown parsing from explanation or solution string
    const rawText = typeof q.explanation === 'string' ? q.explanation :
                    (typeof q.solution === 'string' ? q.solution :
                    (typeof q.loi_giai === 'string' ? q.loi_giai : ''));

    if (rawText && (!method || steps.length === 0 || !pitfall)) {
      const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      let currentSec = null;
      const parsedMethod = [];
      const parsedSteps = [];
      const parsedPitfall = [];

      const isMethodHeader = (line) => /^(?:[-*#>\s]*)(?:phương pháp(?: giải)?|kiến thức trọng tâm|lý thuyết cốt lõi|core method|trọng tâm)[\s:*_–-]*(.*)$/i.exec(line);
      const isPitfallHeader = (line) => /^(?:[-*#>\s]*)(?:lưu ý(?: bẫy(?: đề thi)?)?|bẫy đề thi|sai lầm thường gặp|chú ý|cạm bẫy|pitfalls?|warning)[\s:*_–-]*(.*)$/i.exec(line);
      const isStepsHeader = (line) => /^(?:[-*#>\s]*)(?:các bước(?: giải| thực hiện)?|hướng dẫn giải|trình tự giải)[\s:*_–-]*(.*)$/i.exec(line);
      const isStepItem = (line) => /^(?:[-*#>\s]*)(?:bước\s*\d+|step\s*\d+|\d+\.)[\s:*_–-]*(.*)$/i.exec(line);

      let hasExplicitHeaders = false;

      for (const line of lines) {
        const mMatch = isMethodHeader(line);
        const pMatch = isPitfallHeader(line);
        const sHeader = isStepsHeader(line);
        const sItem = isStepItem(line);

        if (mMatch) {
          hasExplicitHeaders = true;
          currentSec = 'method';
          if (mMatch[1] && mMatch[1].trim()) parsedMethod.push(mMatch[1].trim());
        } else if (pMatch) {
          hasExplicitHeaders = true;
          currentSec = 'pitfall';
          if (pMatch[1] && pMatch[1].trim()) parsedPitfall.push(pMatch[1].trim());
        } else if (sHeader) {
          hasExplicitHeaders = true;
          currentSec = 'steps';
          if (sHeader[1] && sHeader[1].trim()) parsedSteps.push(sHeader[1].trim());
        } else if (sItem) {
          hasExplicitHeaders = true;
          currentSec = 'steps';
          parsedSteps.push(line.replace(/^[-*#>\s]+/, ''));
        } else {
          if (currentSec === 'method') {
            parsedMethod.push(line);
          } else if (currentSec === 'steps') {
            parsedSteps.push(line);
          } else if (currentSec === 'pitfall') {
            parsedPitfall.push(line);
          }
        }
      }

      if (hasExplicitHeaders) {
        if (!method && parsedMethod.length > 0) method = parsedMethod.join(' ');
        if (steps.length === 0 && parsedSteps.length > 0) steps = parsedSteps;
        if (!pitfall && parsedPitfall.length > 0) pitfall = parsedPitfall.join(' ');
      }

      // 3. Fallback for unstructured text
      if (!method && steps.length === 0 && !pitfall && rawText.trim()) {
        const sentences = rawText.split(/(?<=[.?!;])\s+/).map(s => s.trim()).filter(Boolean);
        if (sentences.length >= 3) {
          method = sentences[0];
          steps = sentences.slice(1, -1);
          pitfall = sentences[sentences.length - 1];
        } else if (sentences.length === 2) {
          method = sentences[0];
          steps = [sentences[1]];
          pitfall = 'Đọc kỹ câu hỏi, đối chiếu điều kiện bài toán và kiểm tra kỹ đơn vị trước khi chọn/điền đáp án.';
        } else {
          method = rawText.trim();
          steps = [
            'Bước 1: Phân tích kỹ dữ kiện câu hỏi và áp dụng trực tiếp kiến thức trọng tâm.',
            'Bước 2: Đối chiếu với các phương án để chọn hoặc điền kết quả chính xác.'
          ];
          pitfall = 'Lưu ý bẫy đề thi: Tránh đọc lướt câu hỏi dẫn tới nhầm lẫn các khái niệm tương đồng hoặc bỏ sót điều kiện biên.';
        }
      }
    }

    // Default fallbacks if partially missing
    if (!method && (steps.length > 0 || pitfall)) {
      method = 'Vận dụng định lý và quy tắc trọng tâm của bài học để giải quyết yêu cầu.';
    }
    if (steps.length === 0 && (method || pitfall)) {
      steps = [
        'Bước 1: Xác định rõ giả thiết và công thức / kiến thức liên quan.',
        'Bước 2: Tiến hành biến đổi logic hoặc tính toán để xác định đáp án chính xác.'
      ];
    }
    if (!pitfall && (method || steps.length > 0)) {
      pitfall = 'Lưu ý bẫy đề thi: Cần kiểm tra kỹ các phương án nhiễu, đơn vị đo lường và điều kiện bài toán trước khi hoàn thành.';
    }

    if (!method && steps.length === 0 && !pitfall) {
      if (q.question || q.passage || q.prompt) {
        method = 'Vận dụng kiến thức trọng tâm và định nghĩa cốt lõi của chủ đề.';
        steps = [
          'Bước 1: Phân tích kỹ yêu cầu của đề bài và các giả thiết cho trước.',
          'Bước 2: Áp dụng phương pháp giải đặc trưng để tìm ra kết quả chính xác.'
        ];
        pitfall = 'Lưu ý bẫy đề thi: Tránh nhầm lẫn giữa các câu hỏi phủ định (không đúng/sai) và kiểm tra lại đơn vị.';
      } else {
        return '';
      }
    }

    const renderText = (str) => {
      if (typeof this.renderContent === 'function') {
        return this.renderContent(str);
      }
      if (typeof this.escapeHtml === 'function') {
        return this.escapeHtml(str);
      }
      return String(str || '');
    };

    const stepsHtml = steps.map((s, idx) => `
      <li class="solution-step-item">
        <span class="solution-step-badge">${idx + 1}</span>
        <div class="solution-step-body">${renderText(s)}</div>
      </li>
    `).join('');

    return `
      <details class="solution-accordion pedagogical-solution" open>
        <summary class="solution-summary">
          <div class="solution-summary-title">
            <svg class="ui-icon ui-icon-sm" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>
            <span>Phương pháp giải & Hướng dẫn sư phạm chi tiết</span>
          </div>
          <div class="solution-toggle-indicator">
            <span class="solution-toggle-text">Thu gọn / Mở rộng</span>
            <svg class="ui-icon ui-icon-xs chevron-icon" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
          </div>
        </summary>
        <div class="solution-details-content">
          <div class="solution-method">
            <div class="solution-section-header">
              <svg class="ui-icon ui-icon-xs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/></svg>
              <span class="solution-section-title">Phương pháp giải / Kiến thức trọng tâm</span>
            </div>
            <div class="solution-method-text">${renderText(method)}</div>
          </div>
          <div class="solution-steps">
            <div class="solution-section-header">
              <svg class="ui-icon ui-icon-xs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 12.5-8.58 3.91a2 2 0 0 1-1.66 0L2 12.5"/><path d="m22 17.5-8.58 3.91a2 2 0 0 1-1.66 0L2 17.5"/></svg>
              <span class="solution-section-title">Trình tự các bước thực hiện</span>
            </div>
            <ol class="solution-steps-list">
              ${stepsHtml}
            </ol>
          </div>
          <div class="solution-pitfall pitfall-alert">
            <div class="solution-section-header">
              <svg class="ui-icon ui-icon-xs" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><line x1="12" x2="12" y1="9" y2="13"/><line x1="12" x2="12.01" y1="17" y2="17"/></svg>
              <span class="solution-section-title">Lưu ý bẫy đề thi & Sai lầm thường gặp</span>
            </div>
            <div class="solution-pitfall-text">${renderText(pitfall)}</div>
          </div>
        </div>
      </details>
    `;
  },

  escapeHtml(text) {
    if (typeof text !== 'string') return '';
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }
};

if (typeof window !== 'undefined') {
  window.Quiz = Quiz;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = Quiz;
}
