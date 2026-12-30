/*
 * GradeFlow — application controller.
 *
 * Responsibilities:
 *   - restore / persist the session with localStorage
 *   - render dashboard numbers, table rows and quote with DOM APIs
 *   - validate the add/edit form and surface inline errors
 *   - handle search, grade filters, sorting, edit, delete + undo, reset
 *   - fetch a random quote from DummyJSON and degrade gracefully offline
 */
(function () {
  'use strict';

  const modules = window.GradeFlow || {};
  const grades = modules.grades;
  const storage = modules.storage;
  const api = modules.api;

  if (!grades || !storage || !api) {
    // Without the helper scripts there is nothing meaningful to render.
    console.error('GradeFlow could not start because one or more scripts failed to load.');
    return;
  }

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */

  const DEFAULT_UI = Object.freeze({ search: '', filter: 'all', sort: 'added' });
  const FIELD_NAMES = Object.freeze(['name', 'score', 'maxMarks', 'credits']);
  const FILTER_KEYS = grades.FILTER_KEYS;
  const SORT_KEYS = grades.SORT_KEYS;

  const GRADE_MESSAGES = Object.freeze({
    'A+': 'Outstanding work — you are at the top of the scale.',
    A: 'Excellent work — keep this momentum going.',
    'B+': 'A solid result — a small push takes you higher.',
    B: 'Good progress — build on what is working.',
    C: 'Satisfactory — there is room to grow.',
    D: 'Just passing — let’s strengthen this.',
    F: 'Needs improvement — start with one small win.',
  });

  const TOAST_DURATION_MS = 3600;
  const TOAST_UNDO_MS = 6500;
  const FLASH_DURATION_MS = 1600;

  const numberFormatter = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

  /* ------------------------------------------------------------------ *
   * State + element cache
   * ------------------------------------------------------------------ */

  const state = {
    assessments: [],
    ui: Object.assign({}, DEFAULT_UI),
    quote: null,
    editingId: null,
    flashId: null,
    quoteLoading: false,
    restored: false,
  };

  const els = {};
  let toastTimer = null;
  let flashTimer = null;
  let quoteRequestToken = 0;
  let storageWarned = false;

  function cacheElements() {
    const ids = [
      'saveStatus', 'saveStatusText', 'resetDemoBtn', 'introAddBtn',
      'scoreRing', 'scoreRingProgress', 'overallPercentage', 'overallGrade',
      'overallGradeLabel', 'nextGradeHint', 'overallMessage', 'totalScore', 'totalMax',
      'assessmentCount', 'totalCredits', 'passingCount', 'passingTotal',
      'sgpaValue', 'sgpaCaption', 'gpaMeter', 'gpaMeterFill',
      'refreshQuoteBtn', 'quoteText', 'quoteAuthor', 'quoteStatus',
      'visibleCount', 'searchInput', 'sortSelect', 'tableWrap', 'assessmentRows',
      'emptyState', 'emptyTitle', 'emptyText', 'emptyActionBtn',
      'bestName', 'bestValue', 'lowestName', 'lowestValue', 'strongCount', 'strongPercent',
      'assessmentFormCard', 'formKicker', 'formTitle', 'formModePill',
      'assessmentForm', 'assessmentName', 'score', 'maxMarks', 'credits',
      'nameError', 'scoreError', 'maxMarksError', 'creditsError',
      'gradePreview', 'gradePreviewBadge', 'gradePreviewLetter', 'gradePreviewPoints',
      'gradePreviewText', 'submitBtn', 'submitBtnText', 'cancelEditBtn',
      'toast', 'toastMessage', 'toastAction',
      'resetDialog', 'cancelResetBtn', 'confirmResetBtn', 'rowTemplate',
    ];

    ids.forEach(function (id) {
      els[id] = document.getElementById(id);
    });

    els.filterChips = Array.from(document.querySelectorAll('.filter-chips [data-filter]'));
    els.fieldInputs = {
      name: els.assessmentName,
      score: els.score,
      maxMarks: els.maxMarks,
      credits: els.credits,
    };
    els.fieldErrors = {
      name: els.nameError,
      score: els.scoreError,
      maxMarks: els.maxMarksError,
      credits: els.creditsError,
    };
    els.fieldWrappers = {};
    FIELD_NAMES.forEach(function (field) {
      const wrapper = els.assessmentForm.querySelector('.field[data-field="' + field + '"]');
      if (wrapper) {
        els.fieldWrappers[field] = wrapper;
      }
    });
  }

  /* ------------------------------------------------------------------ *
   * Small formatting helpers
   * ------------------------------------------------------------------ */

  function formatNumber(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numberFormatter.format(numeric) : '0';
  }

  function formatPercent(value) {
    if (value === null || value === undefined) {
      return '—';
    }
    const numeric = Number(value);
    return Number.isFinite(numeric) ? numeric.toFixed(1) + '%' : '—';
  }

  function formatGradePoints(points) {
    return points + (points === 1 ? ' pt' : ' pts');
  }

  function pad2(value) {
    return String(value).padStart(2, '0');
  }

  function plural(count, singular, pluralForm) {
    return count === 1 ? singular : (pluralForm || singular + 's');
  }

  function prefersReducedMotion() {
    return typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function normalizeUi(input) {
    const raw = input && typeof input === 'object' ? input : {};
    return {
      search: typeof raw.search === 'string' ? raw.search.slice(0, 60) : '',
      filter: FILTER_KEYS.includes(raw.filter) ? raw.filter : 'all',
      sort: SORT_KEYS.includes(raw.sort) ? raw.sort : 'added',
    };
  }

  function normalizeQuote(input) {
    if (!input || typeof input !== 'object') {
      return null;
    }
    const quote = typeof input.quote === 'string' ? input.quote.trim() : '';
    const author = typeof input.author === 'string' ? input.author.trim() : '';
    if (!quote || !author) {
      return null;
    }
    return {
      id: input.id === undefined ? null : input.id,
      quote: quote,
      author: author,
    };
  }

  /* ------------------------------------------------------------------ *
   * Persistence + header status
   * ------------------------------------------------------------------ */

  function setSaveStatus(text, options) {
    const opts = options || {};
    els.saveStatusText.textContent = text;
    els.saveStatus.classList.toggle('is-error', Boolean(opts.error));
    els.saveStatus.title = opts.title || '';
    els.saveStatus.classList.remove('is-pulse');
    if (opts.pulse) {
      // Force a reflow so the pulse restarts even on rapid consecutive saves.
      void els.saveStatus.offsetWidth;
      els.saveStatus.classList.add('is-pulse');
    }
  }

  function persistState(options) {
    const opts = options || {};
    const saved = storage.saveState({
      assessments: state.assessments,
      ui: state.ui,
      quote: state.quote,
    });

    if (saved) {
      setSaveStatus('Saved locally', { pulse: Boolean(opts.pulse) });
    } else {
      setSaveStatus('Not saved', {
        error: true,
        title: 'This browser is blocking localStorage, so changes only last for this session.',
      });
      if (!storageWarned) {
        storageWarned = true;
        showToast('Local storage is blocked, so changes will only last for this session.');
      }
    }
    return saved;
  }

  function syncFilterChips() {
    els.filterChips.forEach(function (chip) {
      const active = chip.dataset.filter === state.ui.filter;
      chip.classList.toggle('is-active', active);
      chip.setAttribute('aria-pressed', String(active));
    });
  }

  function syncControlsFromState() {
    els.searchInput.value = state.ui.search;
    els.sortSelect.value = state.ui.sort;
    syncFilterChips();
  }

  /* ------------------------------------------------------------------ *
   * Dashboard rendering
   * ------------------------------------------------------------------ */

  function renderOverview(summary) {
    const percentage = summary.overallPercentage;
    const band = summary.overallBand;

    els.overallPercentage.textContent = percentage === null ? '—' : formatPercent(percentage);
    els.scoreRing.setAttribute(
      'aria-label',
      percentage === null
        ? 'Overall percentage: no assessments yet'
        : 'Overall percentage: ' + formatPercent(percentage)
    );
    els.scoreRingProgress.setAttribute('stroke-dashoffset', String(100 - (percentage === null ? 0 : percentage)));

    els.overallGrade.textContent = band ? band.letter : '—';
    els.overallGradeLabel.hidden = !band;
    els.overallGradeLabel.textContent = band ? band.label : '';
    els.overallMessage.textContent = band
      ? GRADE_MESSAGES[band.letter]
      : 'Add an assessment to see your standing.';

    if (!band) {
      els.nextGradeHint.textContent = 'Your next-grade target will appear here.';
    } else if (summary.nextBand) {
      const gap = grades.roundTo(summary.nextBand.min - percentage, 1);
      els.nextGradeHint.textContent =
        gap.toFixed(1) + ' percentage points to ' + summary.nextBand.letter + ' (' + summary.nextBand.min + '%).';
    } else {
      els.nextGradeHint.textContent = 'Top band unlocked — keep it steady.';
    }

    els.totalScore.textContent = formatNumber(summary.totalScore);
    els.totalMax.textContent = formatNumber(summary.totalMaxMarks);
    els.assessmentCount.textContent = pad2(summary.count);
    els.totalCredits.textContent = formatNumber(summary.totalCredits);
    els.passingCount.textContent = String(summary.passingCount);
    els.passingTotal.textContent = String(summary.count);
  }

  function renderGpa(summary) {
    if (summary.sgpa === null) {
      els.sgpaValue.textContent = '—';
      els.sgpaCaption.textContent = 'Add assessments with credits to calculate your SGPA.';
      els.gpaMeterFill.style.width = '0%';
      els.gpaMeter.setAttribute('aria-label', 'SGPA not available yet');
      return;
    }

    els.sgpaValue.textContent = summary.sgpa.toFixed(2);
    els.sgpaCaption.textContent =
      'Across ' + formatNumber(summary.totalCredits) + ' ' + plural(summary.totalCredits, 'credit') +
      ' · ' + formatNumber(summary.weightedPoints) + ' grade points';
    els.gpaMeterFill.style.width = Math.min(100, (summary.sgpa / 10) * 100) + '%';
    els.gpaMeter.setAttribute('aria-label', 'SGPA ' + summary.sgpa.toFixed(2) + ' out of 10');
  }

  function renderInsights(summary) {
    if (summary.count === 0) {
      els.bestName.textContent = '—';
      els.bestValue.textContent = '—';
      els.lowestName.textContent = '—';
      els.lowestValue.textContent = '—';
      els.strongCount.textContent = '—';
      els.strongPercent.textContent = 'No assessments yet';
      return;
    }

    els.bestName.textContent = summary.best.name;
    els.bestName.title = summary.best.name;
    els.bestValue.textContent = formatPercent(summary.best.percentage);
    els.lowestName.textContent = summary.lowest.name;
    els.lowestName.title = summary.lowest.name;
    els.lowestValue.textContent = formatPercent(summary.lowest.percentage);
    els.strongCount.textContent = summary.strongCount + ' of ' + summary.count;
    els.strongPercent.textContent = Math.round((summary.strongCount / summary.count) * 100) + '% of list';
  }

  /* ------------------------------------------------------------------ *
   * Assessments table
   * ------------------------------------------------------------------ */

  function getVisibleItems(items) {
    const source = Array.isArray(items) ? items : grades.computeGradeSummary(state.assessments).items;
    const query = state.ui.search.trim().toLowerCase();

    const filtered = source.filter(function (item) {
      const matchesSearch = query === '' || item.name.toLowerCase().includes(query);
      return matchesSearch && grades.matchesFilter(item, state.ui.filter);
    });

    const sorted = filtered.slice();

    switch (state.ui.sort) {
      case 'high':
        sorted.sort(function (a, b) {
          return b.percentage - a.percentage || a.order - b.order;
        });
        break;
      case 'low':
        sorted.sort(function (a, b) {
          return a.percentage - b.percentage || a.order - b.order;
        });
        break;
      case 'name':
        sorted.sort(function (a, b) {
          return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.order - b.order;
        });
        break;
      default:
        sorted.sort(function (a, b) {
          return a.order - b.order;
        });
    }

    return sorted;
  }

  function createRow(item, displayIndex) {
    const fragment = els.rowTemplate.content.cloneNode(true);
    const row = fragment.querySelector('.grade-row');

    row.dataset.id = item.id;
    row.dataset.tone = item.tone;
    if (state.flashId === item.id) {
      row.classList.add('is-new');
    }

    fragment.querySelector('.row-number').textContent = pad2(displayIndex);
    fragment.querySelector('.row-name').textContent = item.name;
    fragment.querySelector('.row-marks').textContent = formatNumber(item.score);
    fragment.querySelector('.row-marks-max').textContent = ' / ' + formatNumber(item.maxMarks);
    fragment.querySelector('.row-percent').textContent = formatPercent(item.percentage);
    fragment.querySelector('.percent-bar__fill').style.width = item.percentage + '%';

    const badge = fragment.querySelector('.cell-grade .grade-badge');
    badge.dataset.tone = item.tone;
    fragment.querySelector('.grade-badge__letter').textContent = item.grade;
    fragment.querySelector('.grade-badge__points').textContent = formatGradePoints(item.gradePoints);
    fragment.querySelector('.row-credits').textContent = formatNumber(item.credits);

    const editBtn = fragment.querySelector('[data-action="edit"]');
    editBtn.setAttribute('aria-label', 'Edit ' + item.name);
    editBtn.title = 'Edit ' + item.name;

    const deleteBtn = fragment.querySelector('[data-action="delete"]');
    deleteBtn.setAttribute('aria-label', 'Delete ' + item.name);
    deleteBtn.title = 'Delete ' + item.name;

    return fragment;
  }

  function renderTable(items) {
    const source = Array.isArray(items) ? items : grades.computeGradeSummary(state.assessments).items;
    const total = source.length;
    const visible = getVisibleItems(source);
    const hasFilters = state.ui.search.trim() !== '' || state.ui.filter !== 'all';

    if (total === 0) {
      els.visibleCount.textContent = 'No assessments';
    } else if (visible.length === total && !hasFilters) {
      els.visibleCount.textContent = total + ' ' + plural(total, 'assessment');
    } else {
      els.visibleCount.textContent = visible.length + ' of ' + total + ' shown';
    }

    // Array.map -> template clones -> one DOM update.
    const rows = visible.map(function (item, index) {
      return createRow(item, index + 1);
    });
    els.assessmentRows.replaceChildren.apply(els.assessmentRows, rows);

    const isEmpty = visible.length === 0;
    els.tableWrap.hidden = isEmpty;
    els.emptyState.hidden = !isEmpty;

    if (isEmpty) {
      if (total === 0) {
        els.emptyTitle.textContent = 'No assessments yet';
        els.emptyText.textContent = 'Add your first assessment using the form, or bring back the starter set.';
        els.emptyActionBtn.textContent = 'Load starter data';
        els.emptyActionBtn.dataset.action = 'starter';
      } else {
        els.emptyTitle.textContent = 'No matches found';
        els.emptyText.textContent = 'Try a different name, switch the grade filter, or clear everything to see all assessments again.';
        els.emptyActionBtn.textContent = 'Clear search & filters';
        els.emptyActionBtn.dataset.action = 'clear-filters';
      }
    }

    // Trigger the highlight animation once for the row that just changed.
    if (state.flashId) {
      const flashId = state.flashId;
      const flashRow = Array.from(els.assessmentRows.children).find(function (row) {
        return row.dataset.id === flashId;
      });
      state.flashId = null;

      if (flashRow) {
        clearTimeout(flashTimer);
        flashTimer = window.setTimeout(function () {
          flashRow.classList.remove('is-new');
        }, FLASH_DURATION_MS);
      }
    }
  }

  function renderAll() {
    const summary = grades.computeGradeSummary(state.assessments);
    renderOverview(summary);
    renderGpa(summary);
    renderInsights(summary);
    renderTable(summary.items);
  }

  /* ------------------------------------------------------------------ *
   * Form: validation, preview, add/edit
   * ------------------------------------------------------------------ */

  function readFormValues() {
    return {
      name: els.assessmentName.value,
      score: els.score.value,
      maxMarks: els.maxMarks.value,
      credits: els.credits.value,
    };
  }

  function validateForm() {
    return grades.validateAssessment(readFormValues(), state.assessments, state.editingId);
  }

  function setFieldError(field, message) {
    const wrapper = els.fieldWrappers[field];
    const errorEl = els.fieldErrors[field];
    const input = els.fieldInputs[field];
    if (!wrapper || !errorEl || !input) {
      return;
    }

    const hasError = Boolean(message);
    wrapper.classList.toggle('has-error', hasError);
    errorEl.textContent = message || '';
    errorEl.hidden = !hasError;

    if (hasError) {
      input.setAttribute('aria-invalid', 'true');
    } else {
      input.removeAttribute('aria-invalid');
    }
  }

  function applyErrors(errors) {
    FIELD_NAMES.forEach(function (field) {
      setFieldError(field, errors[field] || '');
    });
  }

  function clearErrors() {
    applyErrors({});
  }

  /** Re-validate only the fields already showing an error, so fixes feel instant. */
  function refreshLiveErrors() {
    const result = validateForm();
    FIELD_NAMES.forEach(function (field) {
      const wrapper = els.fieldWrappers[field];
      if (wrapper && wrapper.classList.contains('has-error')) {
        setFieldError(field, result.errors[field] || '');
      }
    });
  }

  function updateGradePreview() {
    const scoreText = els.score.value.trim();
    const maxText = els.maxMarks.value.trim();

    if (scoreText === '' || maxText === '') {
      els.gradePreview.hidden = true;
      return;
    }

    const score = Number(scoreText);
    const maxMarks = Number(maxText);
    const sensible = Number.isFinite(score) && Number.isFinite(maxMarks) &&
      maxMarks > 0 && score >= 0 && score <= maxMarks;

    if (!sensible) {
      els.gradePreview.hidden = true;
      return;
    }

    const percentage = grades.percentageOf(score, maxMarks);
    const band = grades.gradeFor(percentage);
    if (!band) {
      els.gradePreview.hidden = true;
      return;
    }

    els.gradePreview.hidden = false;
    els.gradePreviewBadge.dataset.tone = band.tone;
    els.gradePreviewLetter.textContent = band.letter;
    els.gradePreviewPoints.textContent = formatGradePoints(band.points);
    els.gradePreviewText.textContent = formatPercent(percentage) + ' · ' + band.label;
  }

  function updateFormMode() {
    const editingItem = state.editingId
      ? state.assessments.find(function (item) { return item.id === state.editingId; })
      : null;
    const editing = Boolean(editingItem);

    els.assessmentFormCard.classList.toggle('is-editing', editing);
    els.formKicker.textContent = editing ? 'Edit entry' : 'New entry';
    els.formTitle.textContent = editing ? 'Edit assessment' : 'Add an assessment';
    els.formModePill.textContent = editing ? 'Editing' : 'Add';
    els.formModePill.classList.toggle('is-editing', editing);
    els.submitBtnText.textContent = editing ? 'Save changes' : 'Add assessment';
    els.cancelEditBtn.hidden = !editing;
  }

  function resetViewFilters() {
    state.ui.search = '';
    state.ui.filter = 'all';
    syncControlsFromState();
  }

  function cancelEdit(options) {
    const opts = options || {};
    state.editingId = null;
    els.assessmentForm.reset();
    clearErrors();
    updateGradePreview();
    updateFormMode();
    if (opts.focusForm) {
      els.assessmentName.focus();
    }
  }

  function startEdit(id) {
    const item = state.assessments.find(function (entry) { return entry.id === id; });
    if (!item) {
      return;
    }

    state.editingId = id;
    els.assessmentName.value = item.name;
    els.score.value = String(item.score);
    els.maxMarks.value = String(item.maxMarks);
    els.credits.value = String(item.credits);

    clearErrors();
    updateGradePreview();
    updateFormMode();

    els.assessmentFormCard.scrollIntoView({
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      block: 'start',
    });

    window.setTimeout(function () {
      if (state.editingId !== id) {
        return;
      }
      els.assessmentName.focus({ preventScroll: true });
      const length = els.assessmentName.value.length;
      els.assessmentName.setSelectionRange(length, length);
    }, prefersReducedMotion() ? 0 : 320);
  }

  function focusRowButton(id, action) {
    const row = Array.from(els.assessmentRows.children).find(function (entry) {
      return entry.dataset.id === id;
    });
    if (!row) {
      return;
    }
    const button = row.querySelector('[data-action="' + action + '"]');
    if (button) {
      button.focus();
    }
  }

  function handleSubmit(event) {
    event.preventDefault();

    const result = validateForm();
    applyErrors(result.errors);

    if (!result.valid) {
      const firstInvalid = FIELD_NAMES.find(function (field) {
        return Boolean(result.errors[field]);
      });
      if (firstInvalid) {
        els.fieldInputs[firstInvalid].focus();
      }
      return;
    }

    if (state.editingId) {
      const editingId = state.editingId;
      const index = state.assessments.findIndex(function (item) {
        return item.id === editingId;
      });

      if (index === -1) {
        cancelEdit();
        showToast('That assessment no longer exists.');
        return;
      }

      state.assessments[index] = Object.assign({}, state.assessments[index], result.value);
      state.editingId = null;
      els.assessmentForm.reset();
      clearErrors();
      updateGradePreview();
      updateFormMode();
      resetViewFilters();
      state.flashId = editingId;

      persistState({ pulse: true });
      renderAll();
      focusRowButton(editingId, 'edit');
      showToast('Updated “' + result.value.name + '”.');
      return;
    }

    const newItem = Object.assign({ id: grades.createAssessmentId() }, result.value);
    state.assessments.push(newItem);
    els.assessmentForm.reset();
    clearErrors();
    updateGradePreview();
    resetViewFilters();
    state.flashId = newItem.id;

    persistState({ pulse: true });
    renderAll();
    els.assessmentName.focus();
    showToast('Added “' + newItem.name + '”.');
  }

  function handleFormInput() {
    refreshLiveErrors();
    updateGradePreview();
  }

  function handleFormBlur(event) {
    const wrapper = event.target.closest ? event.target.closest('.field[data-field]') : null;
    if (!wrapper || !els.assessmentForm.contains(wrapper)) {
      return;
    }

    const field = wrapper.dataset.field;
    if (!FIELD_NAMES.includes(field)) {
      return;
    }

    // Don't nag about untouched empty fields; do validate fields the user
    // already typed into or that are currently showing an error.
    if (event.target.value.trim() === '' && !wrapper.classList.contains('has-error')) {
      return;
    }

    const result = validateForm();
    setFieldError(field, result.errors[field] || '');
  }

  /* ------------------------------------------------------------------ *
   * Delete + undo
   * ------------------------------------------------------------------ */

  function handleDelete(id) {
    const index = state.assessments.findIndex(function (item) { return item.id === id; });
    if (index === -1) {
      return;
    }

    const removed = state.assessments.splice(index, 1)[0];

    if (state.editingId === id) {
      cancelEdit();
    }
    if (state.flashId === id) {
      state.flashId = null;
    }

    persistState({ pulse: true });
    renderAll();

    if (state.assessments.length === 0) {
      els.assessmentName.focus();
    } else {
      els.searchInput.focus();
    }

    showToast('Deleted “' + removed.name + '”.', {
      actionLabel: 'Undo',
      duration: TOAST_UNDO_MS,
      onAction: function () {
        if (state.assessments.some(function (item) { return item.id === removed.id; })) {
          return;
        }
        const insertAt = Math.min(index, state.assessments.length);
        state.assessments.splice(insertAt, 0, removed);
        resetViewFilters();
        state.flashId = removed.id;
        persistState({ pulse: true });
        renderAll();
        showToast('Restored “' + removed.name + '”.');
      },
    });
  }

  function handleRowClick(event) {
    const button = event.target.closest ? event.target.closest('button[data-action]') : null;
    if (!button || !els.assessmentRows.contains(button)) {
      return;
    }

    const row = button.closest('.grade-row');
    if (!row || !row.dataset.id) {
      return;
    }

    if (button.dataset.action === 'edit') {
      startEdit(row.dataset.id);
    } else if (button.dataset.action === 'delete') {
      handleDelete(row.dataset.id);
    }
  }

  /* ------------------------------------------------------------------ *
   * Reset dialog
   * ------------------------------------------------------------------ */

  function openResetDialog() {
    if (typeof els.resetDialog.showModal === 'function') {
      if (!els.resetDialog.open) {
        els.resetDialog.showModal();
      }
      return;
    }

    // Very old browser fallback.
    const confirmed = window.confirm(
      'Reset to starter data? This replaces your current assessments and filters.'
    );
    if (confirmed) {
      performReset();
    }
  }

  function closeResetDialog() {
    if (typeof els.resetDialog.close === 'function' && els.resetDialog.open) {
      els.resetDialog.close();
    }
  }

  function handleDialogClick(event) {
    if (event.target === els.resetDialog) {
      closeResetDialog();
    }
  }

  function performReset() {
    state.assessments = grades.createStarterAssessments();
    state.ui = Object.assign({}, DEFAULT_UI);
    state.editingId = null;
    state.flashId = null;

    els.assessmentForm.reset();
    clearErrors();
    updateGradePreview();
    updateFormMode();
    syncControlsFromState();

    persistState({ pulse: true });
    renderAll();
    closeResetDialog();
    showToast('Starter data restored — Mahek_47 is back at 755 marks.');
  }

  function handleEmptyAction() {
    if (els.emptyActionBtn.dataset.action === 'starter') {
      performReset();
      return;
    }

    resetViewFilters();
    persistState();
    renderTable();
    els.searchInput.focus();
    showToast('Search and filters cleared.');
  }

  /* ------------------------------------------------------------------ *
   * Toolbar handlers
   * ------------------------------------------------------------------ */

  function handleSearchInput() {
    state.ui.search = els.searchInput.value.slice(0, 60);
    persistState();
    renderTable();
  }

  function handleSortChange() {
    const value = els.sortSelect.value;
    state.ui.sort = SORT_KEYS.includes(value) ? value : 'added';
    persistState();
    renderTable();
  }

  function handleFilterClick(filter) {
    if (!FILTER_KEYS.includes(filter)) {
      return;
    }
    state.ui.filter = filter;
    syncFilterChips();
    persistState();
    renderTable();
  }

  /* ------------------------------------------------------------------ *
   * Toast
   * ------------------------------------------------------------------ */

  function hideToast() {
    window.clearTimeout(toastTimer);
    toastTimer = null;
    els.toast.hidden = true;
    els.toast.classList.remove('has-action');
    els.toastAction.onclick = null;
  }

  function showToast(message, options) {
    const settings = options || {};
    const hasAction = typeof settings.actionLabel === 'string' && typeof settings.onAction === 'function';

    window.clearTimeout(toastTimer);

    els.toastMessage.textContent = message;
    els.toast.classList.toggle('has-action', hasAction);
    els.toastAction.hidden = !hasAction;

    if (hasAction) {
      els.toastAction.textContent = settings.actionLabel;
      els.toastAction.onclick = function () {
        hideToast();
        settings.onAction();
      };
    } else {
      els.toastAction.onclick = null;
    }

    els.toast.hidden = false;

    // Restart the entrance animation for back-to-back toasts.
    els.toast.style.animation = 'none';
    void els.toast.offsetWidth;
    els.toast.style.animation = '';

    const duration = typeof settings.duration === 'number'
      ? settings.duration
      : (hasAction ? TOAST_UNDO_MS : TOAST_DURATION_MS);

    toastTimer = window.setTimeout(hideToast, duration);
  }

  /* ------------------------------------------------------------------ *
   * Quote (fetch + cache + graceful fallback)
   * ------------------------------------------------------------------ */

  function renderQuote(quote, statusText, isError) {
    els.quoteText.textContent = quote.quote;
    els.quoteAuthor.textContent = quote.author;
    els.quoteStatus.textContent = statusText;
    els.quoteStatus.classList.toggle('is-error', Boolean(isError));
  }

  function setQuoteLoading(isLoading) {
    state.quoteLoading = isLoading;
    els.refreshQuoteBtn.disabled = isLoading;
    els.refreshQuoteBtn.classList.toggle('is-spinning', isLoading);
    els.refreshQuoteBtn.setAttribute('aria-busy', String(isLoading));

    if (isLoading && !state.quote) {
      els.quoteText.textContent = 'Fetching a fresh spark…';
      els.quoteText.classList.add('is-swapping');
      els.quoteAuthor.textContent = '—';
      els.quoteStatus.textContent = 'Connecting to DummyJSON…';
      els.quoteStatus.classList.remove('is-error');
    }
  }

  async function loadQuote(options) {
    const settings = options || {};
    if (state.quoteLoading) {
      return;
    }

    const requestToken = ++quoteRequestToken;
    const hadQuote = Boolean(state.quote);
    setQuoteLoading(true);

    try {
      const quote = await api.fetchRandomQuote();
      if (requestToken !== quoteRequestToken) {
        return;
      }

      state.quote = quote;
      els.quoteText.classList.remove('is-swapping');
      renderQuote(quote, 'Live from DummyJSON Quotes API', false);
      persistState();

      if (settings.manual) {
        showToast('Fresh quote loaded.');
      }
    } catch (error) {
      if (requestToken !== quoteRequestToken) {
        return;
      }

      els.quoteText.classList.remove('is-swapping');

      if (hadQuote && state.quote) {
        renderQuote(state.quote, 'Saved quote · could not refresh', true);
        if (settings.manual) {
          showToast('Couldn’t reach the quotes API. Showing your saved quote.');
        }
      } else {
        renderQuote(api.FALLBACK_QUOTE, 'Offline fallback · API unavailable', true);
        if (settings.manual) {
          showToast('Couldn’t reach the quotes API. Showing an offline quote.');
        }
      }
    } finally {
      if (requestToken === quoteRequestToken) {
        setQuoteLoading(false);
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Events + boot
   * ------------------------------------------------------------------ */

  function bindEvents() {
    els.assessmentForm.addEventListener('submit', handleSubmit);
    els.assessmentForm.addEventListener('input', handleFormInput);
    els.assessmentForm.addEventListener('focusout', handleFormBlur);

    els.cancelEditBtn.addEventListener('click', function () {
      cancelEdit({ focusForm: true });
      showToast('Edit cancelled.');
    });

    els.assessmentRows.addEventListener('click', handleRowClick);
    els.searchInput.addEventListener('input', handleSearchInput);
    els.sortSelect.addEventListener('change', handleSortChange);

    els.filterChips.forEach(function (chip) {
      chip.addEventListener('click', function () {
        handleFilterClick(chip.dataset.filter);
      });
    });

    els.emptyActionBtn.addEventListener('click', handleEmptyAction);
    els.refreshQuoteBtn.addEventListener('click', function () {
      loadQuote({ manual: true });
    });

    els.resetDemoBtn.addEventListener('click', openResetDialog);
    els.cancelResetBtn.addEventListener('click', closeResetDialog);
    els.confirmResetBtn.addEventListener('click', performReset);
    els.resetDialog.addEventListener('click', handleDialogClick);
  }

  function init() {
    cacheElements();
    bindEvents();

    const saved = storage.loadState();

    if (saved) {
      state.assessments = grades.sanitizeStoredAssessments(saved.assessments);
      state.ui = normalizeUi(saved.ui);
      state.quote = normalizeQuote(saved.quote);
      state.restored = true;
    } else {
      state.assessments = grades.createStarterAssessments();
      state.ui = Object.assign({}, DEFAULT_UI);
      state.quote = null;
      state.restored = false;
    }

    syncControlsFromState();
    updateFormMode();
    renderAll();

    if (state.restored) {
      setSaveStatus('Session restored');
    } else {
      // Save the starter set immediately so even an untouched first visit is
      // remembered on the next reload.
      persistState();
    }

    if (state.quote) {
      renderQuote(state.quote, 'Saved from your last session', false);
    }

    loadQuote({ manual: false });
  }

  init();
})();
