/*
 * GradeFlow — localStorage adapter.
 *
 * Everything the app remembers between visits lives under one versioned key:
 *   gradeflow:v1 -> { version, savedAt, assessments, ui, quote }
 *
 * All access is wrapped in try/catch because localStorage can be unavailable
 * (private browsing, disabled storage, quota exceeded). When that happens the
 * app keeps working for the current session and simply reports "not saved".
 */
(function (root, factory) {
  'use strict';

  const api = factory();

  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.GradeFlow = Object.assign(root.GradeFlow || {}, { storage: api });
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const STORAGE_KEY = 'gradeflow:v1';
  const SCHEMA_VERSION = 1;

  function defaultStorage() {
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null;
    } catch (error) {
      return null;
    }
  }

  function resolveStorage(storage) {
    return storage === undefined ? defaultStorage() : storage;
  }

  /**
   * Reads + parses the saved session. Returns null when nothing is stored,
   * JSON is corrupt, or the shape/version is not one this app understands.
   */
  function loadState(storage) {
    const target = resolveStorage(storage);
    if (!target) {
      return null;
    }

    try {
      const raw = target.getItem(STORAGE_KEY);
      if (!raw) {
        return null;
      }

      const data = JSON.parse(raw);
      const validShape = data &&
        typeof data === 'object' &&
        data.version === SCHEMA_VERSION &&
        Array.isArray(data.assessments);

      return validShape ? data : null;
    } catch (error) {
      return null;
    }
  }

  /** Persists the session. Returns false if the browser refuses the write. */
  function saveState(state, storage) {
    const target = resolveStorage(storage);
    if (!target) {
      return false;
    }

    try {
      const payload = {
        version: SCHEMA_VERSION,
        savedAt: new Date().toISOString(),
        assessments: state.assessments,
        ui: state.ui,
        quote: state.quote || null,
      };
      target.setItem(STORAGE_KEY, JSON.stringify(payload));
      return true;
    } catch (error) {
      return false;
    }
  }

  function clearState(storage) {
    const target = resolveStorage(storage);
    if (!target) {
      return false;
    }

    try {
      target.removeItem(STORAGE_KEY);
      return true;
    } catch (error) {
      return false;
    }
  }

  return {
    STORAGE_KEY: STORAGE_KEY,
    SCHEMA_VERSION: SCHEMA_VERSION,
    loadState: loadState,
    saveState: saveState,
    clearState: clearState,
  };
});
