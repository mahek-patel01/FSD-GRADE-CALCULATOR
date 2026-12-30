/*
 * GradeFlow — pure grade logic.
 *
 * No DOM, no storage, no network. Everything in this file is deterministic,
 * which keeps the maths easy to test (see tests/grades.test.js) and lets the
 * UI layer stay focused on rendering.
 */
(function (root, factory) {
  'use strict';

  const api = factory();

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.GradeFlow = Object.assign(root.GradeFlow || {}, { grades: api });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Personalisation + starter data
   * ------------------------------------------------------------------ */

  const STUDENT = Object.freeze({ name: 'Mahek', rollNo: 47 });

  const LIMITS = Object.freeze({
    nameMin: 2,
    nameMax: 40,
    scoreMax: 100000,
    maxMarksLimit: 100000,
    creditsMin: 1,
    creditsMax: 10,
  });

  const PASS_PERCENTAGE = 40;
  const STRONG_PERCENTAGE = 80;

  /**
   * 10-point grading scale used for both the overall grade and the SGPA.
   * `min` is inclusive, so 89.9% is an A while 90.0% is an A+.
   */
  const GRADE_BANDS = Object.freeze([
    Object.freeze({ min: 90, letter: 'A+', points: 10, label: 'Outstanding', tone: 'excellent' }),
    Object.freeze({ min: 80, letter: 'A', points: 9, label: 'Excellent', tone: 'excellent' }),
    Object.freeze({ min: 70, letter: 'B+', points: 8, label: 'Very good', tone: 'good' }),
    Object.freeze({ min: 60, letter: 'B', points: 7, label: 'Good', tone: 'good' }),
    Object.freeze({ min: 50, letter: 'C', points: 6, label: 'Satisfactory', tone: 'fair' }),
    Object.freeze({ min: 40, letter: 'D', points: 5, label: 'Just passing', tone: 'fair' }),
    Object.freeze({ min: 0, letter: 'F', points: 0, label: 'Needs improvement', tone: 'risk' }),
  ]);

  const LOWEST_BAND = GRADE_BANDS[GRADE_BANDS.length - 1];
  const FILTER_KEYS = Object.freeze(['all', 'a', 'b', 'c-below']);
  const SORT_KEYS = Object.freeze(['added', 'high', 'low', 'name']);

  /**
   * Starter set shown on a first visit (and after "Reset demo").
   *
   * Personalisation rule:
   *   first assessment name  = "<student name>_<roll no>"  -> "Mahek_47"
   *   first score ("price") = roll no * 15 + 50             -> 47 * 15 + 50 = 755
   * The 755 marks are entered out of 1,000 so the starter record is valid.
   */
  function createStarterAssessments() {
    return [
      {
        id: 'starter-mahek-47',
        name: `${STUDENT.name}_${STUDENT.rollNo}`,
        score: STUDENT.rollNo * 15 + 50,
        maxMarks: 1000,
        credits: 4,
      },
      {
        id: 'starter-data-structures',
        name: 'Data Structures',
        score: 86,
        maxMarks: 100,
        credits: 4,
      },
      {
        id: 'starter-web-technologies',
        name: 'Web Technologies',
        score: 91,
        maxMarks: 100,
        credits: 3,
      },
      {
        id: 'starter-discrete-maths',
        name: 'Discrete Mathematics',
        score: 78,
        maxMarks: 100,
        credits: 3,
      },
    ];
  }

  /* ------------------------------------------------------------------ *
   * Number + grade helpers
   * ------------------------------------------------------------------ */

  function roundTo(value, places) {
    const factor = 10 ** (places === undefined ? 1 : places);
    return Math.round((value + Number.EPSILON) * factor) / factor;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  /** Percentage rounded to one decimal place and clamped to 0–100. */
  function percentageOf(score, maxMarks) {
    const obtained = Number(score);
    const total = Number(maxMarks);

    if (!Number.isFinite(obtained) || !Number.isFinite(total) || total <= 0) {
      return 0;
    }

    return roundTo(clamp((obtained / total) * 100, 0, 100), 1);
  }

  /** Returns the grade band for a percentage, or null for missing input. */
  function gradeFor(percentage) {
    if (percentage === null || percentage === undefined || percentage === '') {
      return null;
    }

    const value = Number(percentage);
    if (!Number.isFinite(value)) {
      return null;
    }

    return GRADE_BANDS.find(function (band) {
      return value >= band.min;
    }) || LOWEST_BAND;
  }

  function matchesFilter(item, filterKey) {
    const letter = item.grade || (gradeFor(item.percentage) || LOWEST_BAND).letter;

    switch (filterKey) {
      case 'a':
        return letter === 'A+' || letter === 'A';
      case 'b':
        return letter === 'B+' || letter === 'B';
      case 'c-below':
        return letter !== 'A+' && letter !== 'A' && letter !== 'B+' && letter !== 'B';
      default:
        return true;
    }
  }

  /**
   * Computes every headline number from the raw assessment list.
   * Uses reduce for totals, map for per-item decoration and filter for counts.
   */
  function computeGradeSummary(assessments) {
    const list = Array.isArray(assessments) ? assessments : [];

    const items = list.map(function (assessment, index) {
      const percentage = percentageOf(assessment.score, assessment.maxMarks);
      const band = gradeFor(percentage);
      const credits = Number(assessment.credits) > 0 ? Number(assessment.credits) : 0;

      return Object.assign({}, assessment, {
        order: index,
        percentage: percentage,
        grade: band.letter,
        gradeLabel: band.label,
        gradePoints: band.points,
        tone: band.tone,
        passed: percentage >= PASS_PERCENTAGE,
      });
    });

    const totals = items.reduce(function (accumulator, item) {
      accumulator.score += Number(item.score) || 0;
      accumulator.maxMarks += Number(item.maxMarks) || 0;
      accumulator.credits += item.credits;
      accumulator.points += item.gradePoints * item.credits;
      accumulator.passing += item.passed ? 1 : 0;
      accumulator.strong += item.percentage >= STRONG_PERCENTAGE ? 1 : 0;
      return accumulator;
    }, { score: 0, maxMarks: 0, credits: 0, points: 0, passing: 0, strong: 0 });

    const count = items.length;
    const totalScore = roundTo(totals.score, 2);
    const totalMaxMarks = roundTo(totals.maxMarks, 2);
    const totalCredits = roundTo(totals.credits, 2);
    const overallPercentage = totals.maxMarks > 0
      ? percentageOf(totals.score, totals.maxMarks)
      : null;
    const overallBand = gradeFor(overallPercentage);
    const sgpa = totals.credits > 0 ? roundTo(totals.points / totals.credits, 2) : null;

    const best = items.reduce(function (top, item) {
      return top === null || item.percentage > top.percentage ? item : top;
    }, null);

    const lowest = items.reduce(function (bottom, item) {
      return bottom === null || item.percentage < bottom.percentage ? item : bottom;
    }, null);

    // GRADE_BANDS runs from highest to lowest. Walking it from the lowest
    // upwards, the first minimum above the current percentage is the next grade.
    const nextBand = overallPercentage === null
      ? null
      : GRADE_BANDS.slice().reverse().find(function (band) {
          return band.min > overallPercentage;
        }) || null;

    const distribution = GRADE_BANDS.map(function (band) {
      return {
        letter: band.letter,
        label: band.label,
        min: band.min,
        tone: band.tone,
        count: items.filter(function (item) {
          return item.grade === band.letter;
        }).length,
      };
    });

    return {
      count: count,
      items: items,
      totalScore: totalScore,
      totalMaxMarks: totalMaxMarks,
      totalCredits: totalCredits,
      overallPercentage: overallPercentage,
      overallBand: overallBand,
      weightedPoints: roundTo(totals.points, 2),
      sgpa: sgpa,
      passingCount: totals.passing,
      strongCount: totals.strong,
      isPassing: overallPercentage !== null && overallPercentage >= PASS_PERCENTAGE,
      best: best,
      lowest: lowest,
      nextBand: nextBand,
      distribution: distribution,
    };
  }

  /* ------------------------------------------------------------------ *
   * Form validation
   * ------------------------------------------------------------------ */

  function normalizeName(value) {
    return String(value === null || value === undefined ? '' : value)
      .trim()
      .replace(/\s+/g, ' ');
  }

  function readNumber(value) {
    if (typeof value === 'number') {
      return { empty: false, value: Number.isFinite(value) ? value : NaN };
    }

    const text = String(value === null || value === undefined ? '' : value).trim();
    if (text === '') {
      return { empty: true, value: NaN };
    }

    return { empty: false, value: Number(text) };
  }

  function formatWhole(value) {
    return Number(value).toLocaleString('en-US');
  }

  /**
   * Validates raw form values. Returns `{ valid, errors, value }` where
   * `errors` is keyed by field name so the UI can place messages inline.
   */
  function validateAssessment(input, existing, editingId) {
    const raw = input || {};
    const list = Array.isArray(existing) ? existing : [];
    const errors = {};

    const name = normalizeName(raw.name);
    if (!name) {
      errors.name = 'Assessment name is required.';
    } else if (name.length < LIMITS.nameMin) {
      errors.name = 'Use at least ' + LIMITS.nameMin + ' characters for the name.';
    } else if (name.length > LIMITS.nameMax) {
      errors.name = 'Keep the name to ' + LIMITS.nameMax + ' characters or fewer.';
    } else {
      const duplicate = list.some(function (item) {
        return item.id !== editingId &&
          normalizeName(item.name).toLowerCase() === name.toLowerCase();
      });
      if (duplicate) {
        errors.name = '“' + name + '” is already in your list. Try a different name.';
      }
    }

    const maxResult = readNumber(raw.maxMarks);
    const maxIsValid = !maxResult.empty &&
      Number.isFinite(maxResult.value) &&
      maxResult.value > 0 &&
      maxResult.value <= LIMITS.maxMarksLimit;

    if (maxResult.empty) {
      errors.maxMarks = 'Maximum marks is required.';
    } else if (!Number.isFinite(maxResult.value)) {
      errors.maxMarks = 'Enter maximum marks as a number.';
    } else if (maxResult.value <= 0) {
      errors.maxMarks = 'Maximum marks must be greater than 0.';
    } else if (maxResult.value > LIMITS.maxMarksLimit) {
      errors.maxMarks = 'Maximum marks cannot exceed ' + formatWhole(LIMITS.maxMarksLimit) + '.';
    }

    const scoreResult = readNumber(raw.score);
    if (scoreResult.empty) {
      errors.score = 'Marks obtained is required.';
    } else if (!Number.isFinite(scoreResult.value)) {
      errors.score = 'Enter marks obtained as a number.';
    } else if (scoreResult.value < 0) {
      errors.score = 'Marks cannot be negative.';
    } else if (scoreResult.value > LIMITS.scoreMax) {
      errors.score = 'Marks cannot exceed ' + formatWhole(LIMITS.scoreMax) + '.';
    } else if (maxIsValid && scoreResult.value > maxResult.value) {
      errors.score = 'Marks cannot be more than the maximum (' + formatWhole(maxResult.value) + ').';
    }

    const creditsResult = readNumber(raw.credits);
    if (creditsResult.empty) {
      errors.credits = 'Credits is required.';
    } else if (!Number.isFinite(creditsResult.value)) {
      errors.credits = 'Enter credits as a number.';
    } else if (creditsResult.value < LIMITS.creditsMin || creditsResult.value > LIMITS.creditsMax) {
      errors.credits = 'Credits must be between ' + LIMITS.creditsMin + ' and ' + LIMITS.creditsMax + '.';
    }

    return {
      valid: Object.keys(errors).length === 0,
      errors: errors,
      value: {
        name: name,
        score: scoreResult.value,
        maxMarks: maxResult.value,
        credits: creditsResult.value,
      },
    };
  }

  /** Defensive check for records loaded from localStorage. */
  function sanitizeStoredAssessments(value) {
    if (!Array.isArray(value)) {
      return [];
    }

    const seenIds = new Set();
    const result = [];

    value.forEach(function (item) {
      if (!item || typeof item !== 'object' || typeof item.id !== 'string') {
        return;
      }

      const id = item.id.trim();
      const name = normalizeName(item.name);
      const score = Number(item.score);
      const maxMarks = Number(item.maxMarks);
      const credits = Number(item.credits);

      const valid = id.length > 0 &&
        name.length >= 1 &&
        name.length <= LIMITS.nameMax &&
        Number.isFinite(score) &&
        Number.isFinite(maxMarks) &&
        Number.isFinite(credits) &&
        maxMarks > 0 &&
        maxMarks <= LIMITS.maxMarksLimit &&
        score >= 0 &&
        score <= maxMarks &&
        credits >= LIMITS.creditsMin &&
        credits <= LIMITS.creditsMax &&
        !seenIds.has(id);

      if (valid) {
        seenIds.add(id);
        result.push({ id: id, name: name, score: score, maxMarks: maxMarks, credits: credits });
      }
    });

    return result;
  }

  function createAssessmentId() {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      return 'a-' + crypto.randomUUID();
    }
    return 'a-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  }

  return {
    STUDENT: STUDENT,
    LIMITS: LIMITS,
    PASS_PERCENTAGE: PASS_PERCENTAGE,
    STRONG_PERCENTAGE: STRONG_PERCENTAGE,
    GRADE_BANDS: GRADE_BANDS,
    FILTER_KEYS: FILTER_KEYS,
    SORT_KEYS: SORT_KEYS,
    createStarterAssessments: createStarterAssessments,
    percentageOf: percentageOf,
    gradeFor: gradeFor,
    matchesFilter: matchesFilter,
    computeGradeSummary: computeGradeSummary,
    validateAssessment: validateAssessment,
    sanitizeStoredAssessments: sanitizeStoredAssessments,
    createAssessmentId: createAssessmentId,
    roundTo: roundTo,
  };
});
