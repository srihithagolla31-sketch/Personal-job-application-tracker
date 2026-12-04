/*
 * ============================================================================
 * FILE OVERVIEW: js/filters.js  (JT.filters, search / filter / sort)
 * ============================================================================
 * Purpose:
 *   Everything needed to narrow and order the list of job applications:
 *   free-text search, dropdown filters (status, job type, priority), sorting,
 *   and validation of filter values that may have come from the URL or storage.
 *
 * How it fits into the app:
 *   - Called by: app.js and views.js (the Applications list screen reads the
 *     user's filter/sort choices, then runs filterApplications ->
 *     sortApplications -> render).
 *   - Calls: only constants defined elsewhere (JT.STATUSES, JT.JOB_TYPES,
 *     JT.PRIORITIES, JT.ACTIVE_STATUSES from utils.js). No DOM, no storage.
 *
 * Key concepts:
 *   - "Pure functions": same input gives same output and nothing outside is
 *     modified (sorting copies the array first). Easy to unit test.
 *   - Comparator functions: sort() calls fn(a, b); negative = a first,
 *     positive = b first, 0 = keep order.
 *   - Dates are ISO strings (YYYY-MM-DD / full ISO), so plain string comparison
 *     sorts chronologically.
 */
/**
 * filters.js: search, filter and sort (PRD §6.1-F). Pure functions.
 */
// IIFE: private scope; the shared JT namespace object is passed in as the argument at the bottom.
(function (JT) {
  // Strict mode catches silent errors.
  'use strict';

  // Sort options keyed by an id (the id is what the sort dropdown stores). Each has a human label
  // shown in the UI and a comparator function "fn" used by Array.prototype.sort.
  const SORTS = {
    // Most recently edited first: b compared to a gives descending order. localeCompare compares strings.
    updated: { label: 'Last updated', fn: (a, b) => b.updatedAt.localeCompare(a.updatedAt) },
    // Newest application date first; "||" means "if the dates tie (result 0, which is falsy), break the tie by last updated".
    'applied-desc': { label: 'Applied (newest)', fn: (a, b) => b.applicationDate.localeCompare(a.applicationDate) || b.updatedAt.localeCompare(a.updatedAt) },
    // Oldest application date first: a compared to b gives ascending order.
    'applied-asc': { label: 'Applied (oldest)', fn: (a, b) => a.applicationDate.localeCompare(b.applicationDate) },
    // Alphabetical by company. The options { sensitivity: 'base' } ignore case and accents (so "apple" equals "Apple").
    company: { label: 'Company (A–Z)', fn: (a, b) => a.company.localeCompare(b.company, undefined, { sensitivity: 'base' }) },
    // Soonest follow-up first, with applications that have no follow-up date pushed to the bottom.
    followup: {
      // Text shown in the dropdown.
      label: 'Follow-up date',
      // Comparator with explicit handling for missing dates (empty string is falsy).
      fn: (a, b) => {
        // Neither has a date: treat as equal.
        if (!a.followUpDate && !b.followUpDate) return 0;
        // Only "a" lacks a date: positive number sends "a" after "b".
        if (!a.followUpDate) return 1;
        // Only "b" lacks a date: negative number keeps "a" before "b".
        if (!b.followUpDate) return -1;
        // Both have dates: earlier date first (ISO strings sort correctly as text).
        return a.followUpDate.localeCompare(b.followUpDate);
      },
    },
    // Highest priority first, using each priority's position in the JT.PRIORITIES list as its rank.
    priority: {
      // Text shown in the dropdown.
      label: 'Priority',
      // Smaller index = higher priority (list order). Ties fall back to most recently updated.
      fn: (a, b) => JT.PRIORITIES.indexOf(a.priority) - JT.PRIORITIES.indexOf(b.priority) || b.updatedAt.localeCompare(a.updatedAt),
    },
  };

  // The "nothing filtered" state: empty search and every dropdown set to "all".
  const DEFAULT_FILTERS = { query: '', status: 'all', jobType: 'all', priority: 'all' };

  /** Drops invalid filter values but keeps the valid ones (PRD §11 "partial"). */
  /**
   * Drops invalid filter values but keeps the valid ones (PRD §11 "partial").
   * @param {Object} [input] - untrusted filter object (e.g. restored from storage or the URL).
   * @returns {{filters: Object, invalid: string[]}} cleaned filters plus the names of rejected keys.
   * Why: saved or shared data can be stale or tampered with; we never want a bad value to break the list.
   */
  // "input = {}" default parameter avoids a crash when called with no argument.
  function sanitizeFilters(input = {}) {
    // Start from the defaults; the spread "..." copies them so we don't mutate DEFAULT_FILTERS.
    const out = { ...DEFAULT_FILTERS };
    // Collects the names of filters that were rejected so the caller can warn the user.
    const invalid = [];
    // Accept the search text only if it is a string, and cap it at 100 characters.
    if (typeof input.query === 'string') out.query = input.query.slice(0, 100);
    // Small helper (closure over "input", "out" and "invalid") that validates one dropdown filter.
    const check = (key, allowed) => {
      // Missing or "all" means "no filter", which is already the default, so nothing to do.
      if (input[key] === undefined || input[key] === 'all') return;
      // Allowed value: keep it.
      if (allowed.includes(input[key])) out[key] = input[key];
      // Otherwise remember the key as invalid (the default "all" stays in place).
      else invalid.push(key);
    };
    // Status may be any real status or the special "active" group; spreading builds one combined array.
    check('status', [...JT.STATUSES, 'active']);
    // Job type must be one of the known job types.
    check('jobType', JT.JOB_TYPES);
    // Priority must be one of the known priorities.
    check('priority', JT.PRIORITIES);
    // Return the cleaned filters and the list of problems (object shorthand for filters: out is written explicitly).
    return { filters: out, invalid };
  }

  /**
   * Free-text search across company, job title, recruiter name and location.
   * @param {Object[]} apps - application records.
   * @param {string} query - text typed by the user; words are matched independently.
   * @returns {Object[]} matching applications (the same array if the query is empty).
   * Why: lets users type e.g. "google remote" and find rows containing both words anywhere.
   */
  function searchApplications(apps, query) {
    // Normalise: String() guards against null/undefined, lowercase for case-insensitive match,
    // trim removes outer spaces, split on whitespace runs makes a word list, filter(Boolean) drops empty strings.
    const terms = String(query || '').toLowerCase().trim().split(/\s+/).filter(Boolean);
    // No search words: return everything unchanged.
    if (!terms.length) return apps;
    // Keep only applications whose combined text contains every search word.
    return apps.filter((a) => {
      // One searchable lowercase string per application (template literal joins the fields with spaces).
      const haystack = `${a.company} ${a.jobTitle} ${a.recruiter.name} ${a.location}`.toLowerCase();
      // every(): true only if ALL words are found (AND logic); includes() is a substring test.
      return terms.every((t) => haystack.includes(t));
    });
  }

  /**
   * Applies the search text and the status / job type / priority dropdowns.
   * @param {Object[]} apps - application records.
   * @param {Object} [filters] - partial filter object; missing keys fall back to defaults.
   * @returns {Object[]} the applications that pass every filter.
   * Why: single entry point the list screen uses to get the rows to display.
   */
  function filterApplications(apps, filters = {}) {
    // Merge defaults with the provided filters (later spread wins), so absent keys mean "no filter".
    const f = { ...DEFAULT_FILTERS, ...filters };
    // First narrow by the text search.
    let list = searchApplications(apps, f.query);
    // "active" is a virtual status: keep any application whose status is in the ACTIVE_STATUSES group.
    if (f.status === 'active') list = list.filter((a) => JT.ACTIVE_STATUSES.includes(a.status));
    // Any other non-"all" status: exact match.
    else if (f.status !== 'all') list = list.filter((a) => a.status === f.status);
    // Job type filter (e.g. full-time), only when something other than "all" is chosen.
    if (f.jobType !== 'all') list = list.filter((a) => a.jobType === f.jobType);
    // Priority filter, same pattern.
    if (f.priority !== 'all') list = list.filter((a) => a.priority === f.priority);
    // Hand back the narrowed list.
    return list;
  }

  /**
   * Returns a sorted copy of the applications.
   * @param {Object[]} apps - application records.
   * @param {string} [key='updated'] - one of the SORTS ids.
   * @returns {Object[]} new sorted array; the input is left untouched.
   * Why: unknown keys fall back to "updated" so a bad value never breaks the list.
   */
  function sortApplications(apps, key = 'updated') {
    // Pick the comparator for the requested key, or the default sort if the key is unknown.
    const sorter = (SORTS[key] || SORTS.updated).fn;
    // Spread into a new array first: Array.sort mutates in place, and we want to keep this function pure.
    return [...apps].sort(sorter);
  }

  /**
   * Are any filters currently narrowing the list?
   * @param {Object} f - filter object.
   * @returns {boolean} true if the search box has text or any dropdown is not "all".
   * Why: the UI uses it to decide whether to show a "Clear filters" button or an "empty because of filters" message.
   */
  // Arrow function; Boolean() converts the query string to true/false (empty string is false).
  const hasActiveFilters = (f) => Boolean(f.query) || f.status !== 'all' || f.jobType !== 'all' || f.priority !== 'all';

  // Publish the public API on the shared namespace.
  JT.filters = { SORTS, DEFAULT_FILTERS, sanitizeFilters, searchApplications, filterApplications, sortApplications, hasActiveFilters };
  // Run the IIFE, passing the shared JT object (reused if it exists, created otherwise).
})(globalThis.JT = globalThis.JT || {});
