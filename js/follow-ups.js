/**
 * follow-ups.js: follow-up state rules (PRD §10.6).
 *  upcoming  : date >= today and not completed
 *  overdue   : date <  today and not completed
 *  completed : explicitly marked complete by the student
 *  inactive  : application is Rejected/Withdrawn (hidden from active lists by default)
 *
 * How it fits into the app:
 *  - Called by views.js (follow-ups page, calendar, badges), analytics.js
 *    (overdue/upcoming counts) and app.js (complete / schedule / clear buttons).
 *  - Calls JT.utils (today's date), JT.validation (date check) and the
 *    JT.CLOSED_STATUSES constant.
 *
 * Key concepts:
 *  - A follow-up's "state" is never stored; it is computed from the date, the
 *    completed flag and the application status each time.
 *  - The mutating functions (complete, schedule, clear) are immutable: they
 *    return a NEW array with changed copies of records, never editing the old
 *    ones. The caller then saves the new array.
 *  - Dates are 'YYYY-MM-DD' strings, so comparing them with < and === works.
 */
// IIFE: private scope; JT is the shared namespace object.
(function (JT) {
  // Strict mode for safer JavaScript.
  'use strict';

  // Short alias for utilities such as todayISO().
  const U = JT.utils;

  // Display metadata per state: the label shown to the user, a Bootstrap Icons class, and a tone used for CSS colouring.
  const STATE_META = {
    overdue: { label: 'Overdue', icon: 'bi-exclamation-triangle-fill', tone: 'overdue' },
    today: { label: 'Due today', icon: 'bi-alarm-fill', tone: 'today' },
    upcoming: { label: 'Upcoming', icon: 'bi-calendar-event', tone: 'upcoming' },
    completed: { label: 'Done', icon: 'bi-check2-circle', tone: 'completed' },
    inactive: { label: 'Inactive', icon: 'bi-pause-circle', tone: 'inactive' },
    none: { label: 'Not scheduled', icon: 'bi-dash-circle', tone: 'none' },
  };

  /**
   * Works out which state a follow-up is in.
   * @param {object} app the application record.
   * @param {string} [today] today as 'YYYY-MM-DD' (defaults to the real date; injectable for tests).
   * @param {{includeClosed?: boolean}} [options] includeClosed=true treats Rejected/Withdrawn apps like normal ones.
   * @returns {string} one of 'none' | 'inactive' | 'completed' | 'overdue' | 'today' | 'upcoming'.
   * Why: one function decides the rules so every screen agrees.
   */
  function getFollowUpState(app, today = U.todayISO(), { includeClosed = false } = {}) {
    // No date set means nothing is scheduled.
    if (!app.followUpDate) return 'none';
    // Closed applications are inactive unless the caller asks to include them.
    if (!includeClosed && JT.CLOSED_STATUSES.includes(app.status)) return 'inactive';
    // Explicitly finished follow-ups are done regardless of date.
    if (app.followUpCompleted) return 'completed';
    // Date earlier than today (string comparison works for ISO dates) means overdue.
    if (app.followUpDate < today) return 'overdue';
    // Exactly today.
    if (app.followUpDate === today) return 'today';
    // Anything else is in the future.
    return 'upcoming';
  }

  // Sort comparator: earliest follow-up date first; if the dates tie, the || falls through to compare company names alphabetically.
  const byDateAsc = (a, b) => a.followUpDate.localeCompare(b.followUpDate) || a.company.localeCompare(b.company);

  /**
   * Lists applications whose follow-up is overdue.
   * @param {object[]} apps all application records.
   * @param {string} [today] today as 'YYYY-MM-DD'.
   * @param {object} [opts] forwarded to getFollowUpState (includeClosed).
   * @returns {object[]} overdue applications, oldest date first.
   */
  function getOverdueFollowUps(apps, today = U.todayISO(), opts = {}) {
    // Keep only 'overdue' ones, then order by date.
    return apps.filter((a) => getFollowUpState(a, today, opts) === 'overdue').sort(byDateAsc);
  }

  /**
   * Lists applications whose follow-up is due today or later.
   * @param {object[]} apps all application records.
   * @param {string} [today] today as 'YYYY-MM-DD'.
   * @param {object} [opts] forwarded to getFollowUpState.
   * @returns {object[]} due-today and upcoming applications, soonest first.
   */
  function getUpcomingFollowUps(apps, today = U.todayISO(), opts = {}) {
    // Accept both 'today' and 'upcoming' states, then order by date.
    return apps.filter((a) => ['today', 'upcoming'].includes(getFollowUpState(a, today, opts))).sort(byDateAsc);
  }

  /**
   * Collects every completed follow-up across all applications (the history log).
   * @param {object[]} apps all application records.
   * @returns {object[]} entries { app, date, completedAt, note }, most recently completed first.
   */
  function getCompletedFollowUps(apps) {
    // Output list.
    const out = [];
    // For every application, push one entry per logged follow-up; spread copies the log entry's fields next to the app reference.
    apps.forEach((app) => app.followUpLog.forEach((entry) => out.push({ app, ...entry })));
    // Newest completion first.
    return out.sort((a, b) => b.completedAt.localeCompare(a.completedAt));
  }

  /**
   * Marks an application's follow-up as done and records it in the log.
   * @param {object[]} apps all application records.
   * @param {string} id id of the application to update.
   * @param {Date} [now] current time (injectable for tests).
   * @returns {object[]} a new array with the updated record.
   * @throws {Error} if the app is missing, has no follow-up, or is already complete.
   */
  function completeFollowUp(apps, id, now = new Date()) {
    // Find the target application.
    const app = apps.find((a) => a.id === id);
    // Guard: the record may have been deleted in another tab.
    if (!app) throw new Error('This application no longer exists.');
    // Guard: there is nothing to complete.
    if (!app.followUpDate) throw new Error('There is no follow-up scheduled for this application.');
    // Guard: avoid logging the same follow-up twice.
    if (app.followUpCompleted) throw new Error('This follow-up is already complete.');
    // One timestamp (ISO string in UTC) used for both the log entry and updatedAt.
    const ts = now.toISOString();
    // Build a new array: map returns a copy where only the matching record changes.
    return apps.map((a) =>
      a.id === id
        ? {
            // Copy all existing fields, then override the changed ones (immutable update).
            ...a,
            // Flag the follow-up as complete.
            followUpCompleted: true,
            // Append a log entry (new array, old entries kept) with the planned date, when it was done and the note.
            followUpLog: [...a.followUpLog, { date: a.followUpDate, completedAt: ts, note: a.followUpNote || '' }],
            // Bump the last-updated time so it sorts as recent.
            updatedAt: ts,
          }
        // Other applications are returned unchanged.
        : a,
    );
  }

  /**
   * Sets (or reschedules) a follow-up date and note on an application.
   * @param {object[]} apps all application records.
   * @param {string} id id of the application to update.
   * @param {string} date new date as 'YYYY-MM-DD'.
   * @param {string} [note] optional note; if not a string the old note is kept.
   * @param {Date} [now] current time (injectable for tests).
   * @returns {object[]} a new array with the updated record.
   * @throws {Error} with the validation message if the date is invalid.
   */
  function scheduleFollowUp(apps, id, date, note, now = new Date()) {
    // Ask the validator whether the date is acceptable; it returns an error message or a falsy value.
    const err = JT.validation.validateFollowUpDate(date);
    // Surface the message to the caller.
    if (err) throw new Error(err);
    // Timestamp for updatedAt.
    const ts = now.toISOString();
    // Copy the list, changing only the matching record.
    return apps.map((a) =>
      a.id === id
        ? {
            // Keep all other fields.
            ...a,
            // Store the new date.
            followUpDate: date,
            // Trim whitespace and cap at 1000 characters if a string was given; otherwise leave the existing note alone.
            followUpNote: typeof note === 'string' ? note.trim().slice(0, 1000) : a.followUpNote,
            // A newly scheduled follow-up starts as not done.
            followUpCompleted: false,
            // Mark the record as just updated.
            updatedAt: ts,
          }
        // Untouched records pass through.
        : a,
    );
  }

  /**
   * Removes the scheduled follow-up from an application.
   * @param {object[]} apps all application records.
   * @param {string} id id of the application to update.
   * @param {Date} [now] current time (injectable for tests).
   * @returns {object[]} a new array with the follow-up fields reset.
   */
  function clearFollowUp(apps, id, now = new Date()) {
    // Timestamp for updatedAt.
    const ts = now.toISOString();
    // Reset date, note and completed flag on the matching record only; the history log is kept.
    return apps.map((a) => (a.id === id ? { ...a, followUpDate: '', followUpNote: '', followUpCompleted: false, updatedAt: ts } : a));
  }

  /** Follow-ups grouped by date for the calendar view. */
  /**
   * Groups visible follow-ups by their date so the calendar can place them in day cells.
   * @param {object[]} apps all application records.
   * @param {string} [today] today as 'YYYY-MM-DD'.
   * @param {object} [opts] forwarded to getFollowUpState.
   * @returns {Object<string, {app: object, state: string}[]>} map from date string to the follow-ups on that day.
   */
  function getFollowUpsByDate(apps, today = U.todayISO(), opts = {}) {
    // Plain object used as a dictionary keyed by date.
    const map = {};
    // Look at every application.
    apps.forEach((app) => {
      // Work out its state.
      const state = getFollowUpState(app, today, opts);
      // Only these states belong on the calendar (skip 'none' and 'inactive').
      if (['overdue', 'today', 'upcoming', 'completed'].includes(state)) {
        // `x = x || []` creates the day's list on first use, then push adds this entry.
        (map[app.followUpDate] = map[app.followUpDate] || []).push({ app, state });
      }
    });
    // Return the grouped result.
    return map;
  }

  // Publish the public API on the shared JT namespace.
  JT.followUps = {
    STATE_META, getFollowUpState, getOverdueFollowUps, getUpcomingFollowUps, getCompletedFollowUps,
    completeFollowUp, scheduleFollowUp, clearFollowUp, getFollowUpsByDate,
  };
// Invoke the IIFE, creating JT if needed.
})(globalThis.JT = globalThis.JT || {});
