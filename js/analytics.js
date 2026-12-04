/**
 * analytics.js: every dashboard number is derived from the records here.
 * Nothing in this file is ever written to storage (PRD §10.3).
 *
 * How it fits into the app:
 *  - Called by views.js / app.js to draw dashboard cards, the funnel, the
 *    activity heatmap, the recent activity feed and the contacts page, and by
 *    game.js (events feed XP, stats feed achievements).
 *  - Calls JT.utils (date maths), JT.applications (hasReached, hasContact),
 *    JT.followUps (overdue/upcoming counts) and the shared constants
 *    JT.STATUSES, JT.ACTIVE_STATUSES and JT.PIPELINE.
 *
 * Key concepts:
 *  - "Derived data": the numbers are recalculated from the application list
 *    each time, so they can never get out of sync with the real records.
 *  - Functions here are pure: they read the arrays passed in and return new
 *    values without changing the originals.
 *  - Dates are ISO strings such as '2026-12-04'; because they sort the same
 *    alphabetically and chronologically, plain string comparison works.
 */
// IIFE: private scope for this file's helpers; JT is the shared namespace.
(function (JT) {
  // Strict mode catches silent errors such as using an undeclared variable.
  'use strict';

  // Short alias for the date utility module.
  const U = JT.utils;
  // Lazy accessors (functions that return the module): JT.applications / JT.followUps may load after this file, so they are looked up at call time, not at load time.
  const A = () => JT.applications;
  // Same lazy lookup for the follow-ups module.
  const F = () => JT.followUps;

  /**
   * Computes the headline statistics shown on the dashboard.
   * @param {object[]} apps all application records.
   * @param {string} [today] today's date as 'YYYY-MM-DD'; injectable so tests can pin the date.
   * @returns {object} counts per status, response/interview rates, follow-up counts and activity counts.
   */
  function getApplicationStats(apps, today = U.todayISO()) {
    // Build { Interested: 0, Applied: 0, ... } by turning [status, 0] pairs into an object.
    const byStatus = Object.fromEntries(JT.STATUSES.map((s) => [s, 0]));
    // Count how many applications currently sit in each status.
    apps.forEach((a) => { byStatus[a.status] += 1; });

    // Helper: has this application ever reached ANY of the listed stages (uses its status history, not just the current status)?
    const reachedAny = (a, list) => list.some((s) => A().hasReached(a, s));
    // Applications actually sent: reached Applied or anything beyond it.
    const submitted = apps.filter((a) => reachedAny(a, ['Applied', 'Assessment', 'Interview', 'Offer', 'Rejected'])).length;
    // Applications that got any reply from the employer (assessment, interview, offer or a rejection).
    const responded = apps.filter((a) => reachedAny(a, ['Assessment', 'Interview', 'Offer', 'Rejected'])).length;
    // Applications that reached an interview or offer.
    const interviewed = apps.filter((a) => reachedAny(a, ['Interview', 'Offer'])).length;
    // Percentage helper rounded to a whole number; guards against dividing by zero by returning 0 when the denominator is 0.
    const pct = (n, d) => (d ? Math.round((n / d) * 100) : 0);

    // Assemble and return the stats object.
    return {
      // Total number of applications.
      total: apps.length,
      // Per-status counts.
      byStatus,
      // Sum the counts of statuses that are still in progress; reduce folds the list into one number starting at 0.
      active: JT.ACTIVE_STATUSES.reduce((sum, s) => sum + byStatus[s], 0),
      // The next lines expose individual status counts under friendlier names for the UI.
      interested: byStatus.Interested,
      applied: byStatus.Applied,
      assessments: byStatus.Assessment,
      interviews: byStatus.Interview,
      offers: byStatus.Offer,
      rejected: byStatus.Rejected,
      withdrawn: byStatus.Withdrawn,
      // How many were actually submitted.
      submitted,
      // Share of submitted applications that received a response.
      responseRate: pct(responded, submitted),
      // Share of submitted applications that reached interview or offer.
      interviewRate: pct(interviewed, submitted),
      // Number of follow-ups past their date and not completed.
      overdue: F().getOverdueFollowUps(apps, today).length,
      // Number of follow-ups due today or later.
      upcoming: F().getUpcomingFollowUps(apps, today).length,
      // Applications touched in the last 7 days: convert the updatedAt timestamp to a local date, then take the day difference to today.
      updatedThisWeek: apps.filter((a) => U.diffDays(U.localDateOf(a.updatedAt), today) <= 7).length,
      // Applications that have a saved recruiter contact (the function is passed directly as the filter callback).
      contacts: apps.filter(A().hasContact).length,
    };
  }

  /** How many applications have ever reached each pipeline stage (funnel). */
  /**
   * Builds the data for the pipeline funnel chart.
   * @param {object[]} apps all application records.
   * @returns {{stage: string, current: number, reached: number}[]} one entry per pipeline stage.
   */
  function getFunnel(apps) {
    // For each stage in order, count those currently in it and those that ever reached it.
    return JT.PIPELINE.map((stage) => ({
      // Stage name.
      stage,
      // Applications whose status is this stage right now.
      current: apps.filter((a) => a.status === stage).length,
      // Applications that passed through this stage at any point.
      reached: apps.filter((a) => A().hasReached(a, stage)).length,
    }));
  }

  /**
   * Returns the most recently changed applications.
   * @param {object[]} apps all application records.
   * @param {number} [limit] how many to return (default 5).
   * @returns {object[]} the newest-updated records first.
   */
  function getRecentlyUpdated(apps, limit = 5) {
    // Copy the array first ([...apps]) because sort() mutates; then sort newest first (ISO timestamps compare correctly as strings) and keep the first `limit`.
    return [...apps].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }

  /** Flattens every record into a timeline of activity events (newest first). */
  /**
   * Turns each record's created time, status history, follow-up log and notes into one flat event list.
   * @param {object[]} apps all application records.
   * @returns {object[]} events { type, at, app, date, ... } sorted newest first.
   * Why: the activity feed, heatmap, XP and streaks all read from this single timeline.
   */
  function getActivityEvents(apps) {
    // Collector array.
    const events = [];
    // Visit every application.
    apps.forEach((app) => {
      // One event for when the record was created.
      events.push({ type: 'created', at: app.createdAt, app });
      // One event per status change; `initial` marks the first entry, which is just the starting status, not a real move.
      app.statusHistory.forEach((h, i) => events.push({ type: 'status', status: h.status, at: h.at, app, initial: i === 0 }));
      // One event per completed follow-up.
      app.followUpLog.forEach((f) => events.push({ type: 'followup', at: f.completedAt, app, note: f.note }));
      // One event per timestamped note.
      app.notesLog.forEach((n) => events.push({ type: 'note', at: n.at, app, text: n.text }));
    });
    // Add a local calendar date (YYYY-MM-DD) to each event so they can be grouped by day.
    events.forEach((e) => { e.date = U.localDateOf(e.at); });
    // Newest first by comparing ISO timestamps as strings.
    return events.sort((a, b) => b.at.localeCompare(a.at));
  }

  /** GitHub-style activity grid ending with the current week. */
  /**
   * Builds the data for the contribution-style heatmap.
   * @param {object[]} events the list from getActivityEvents.
   * @param {string} [today] today's date as 'YYYY-MM-DD'.
   * @param {number} [weeks] number of week columns (default 18).
   * @returns {{cells: object[], weeks: number, months: string[], max: number, total: number}}
   *   cells run column by column (7 days per week, Monday first) with a 0 to 4 intensity level.
   */
  function getHeatmap(events, today = U.todayISO(), weeks = 18) {
    // Plain object used as a dictionary: date string to number of events that day.
    const counts = {};
    // Tally the events per day.
    events.forEach((e) => {
      // Skip the initial status entry because the matching "created" event already counts that moment.
      if (e.type === 'status' && e.initial) return; // counted by "created"
      // Increment the day's count, starting from 0 if unseen.
      counts[e.date] = (counts[e.date] || 0) + 1;
    });
    // Convert today's ISO string to a Date object.
    const t = U.parseISODate(today);
    // JS getDay() is 0 for Sunday; (day + 6) % 7 converts it so Monday = 0, giving how many days we are past Monday.
    const mondayOffset = (t.getDay() + 6) % 7; // Monday-first weeks
    // Start on the Monday that is (weeks - 1) whole weeks before the current week's Monday, so the grid ends with the current week.
    const start = U.addDays(today, -mondayOffset - (weeks - 1) * 7);
    // Will hold one entry per day in the grid.
    const cells = [];
    // Largest single-day count, used to scale the colour intensity.
    let max = 0;
    // One iteration per day: weeks * 7 days in total.
    for (let i = 0; i < weeks * 7; i += 1) {
      // The date i days after the grid start.
      const date = U.addDays(start, i);
      // Events on that day, or 0.
      const count = counts[date] || 0;
      // Track the busiest day so far.
      max = Math.max(max, count);
      // `future` lets the UI dim days after today (ISO strings compare chronologically).
      cells.push({ date, count, future: date > today });
    }
    // Second pass, now that max is known, to assign each cell an intensity level.
    cells.forEach((c) => {
      // 0 for empty days; otherwise scale count/max into 1..4 (ceil so any activity is at least 1; Math.max(max, 1) prevents dividing by zero).
      c.level = c.count === 0 ? 0 : Math.min(4, Math.ceil((c.count / Math.max(max, 1)) * 4));
    });
    // Month labels shown above the columns.
    const months = [];
    // One label per week column.
    for (let w = 0; w < weeks; w += 1) {
      // The first day (Monday) of this week column.
      const d = U.parseISODate(cells[w * 7].date);
      // The first day of the previous column, or null for the very first column.
      const prev = w > 0 ? U.parseISODate(cells[(w - 1) * 7].date) : null;
      // Only print a month name when the month changes (or for the first column); otherwise an empty string.
      months.push(!prev || prev.getMonth() !== d.getMonth() ? U.MONTHS[d.getMonth()] : '');
    }
    // Sum every cell's count to get the total number of events in the window.
    const total = cells.reduce((s, c) => s + c.count, 0);
    // Return everything the heatmap view needs.
    return { cells, weeks, months, max, total };
  }

  /** Unique recruiter contacts, each linked to the applications they belong to. */
  /**
   * Groups applications by recruiter so each person appears once.
   * @param {object[]} apps all application records.
   * @returns {{key: string, name: string, email: string, phone: string, apps: object[]}[]} contacts sorted by name.
   */
  function getContacts(apps) {
    // Map from contact key to contact object (a Map keeps insertion order and allows any key).
    const map = new Map();
    // Only consider applications that actually have recruiter details.
    apps.filter(A().hasContact).forEach((app) => {
      // The recruiter sub-object for brevity.
      const r = app.recruiter;
      // Identify a person by email first, then name, then phone, lower-cased so 'Ann@x.com' and 'ann@x.com' match.
      const key = (r.email || r.name || r.phone).toLowerCase();
      // First time we see this person, create their entry with an empty applications list.
      if (!map.has(key)) map.set(key, { key, name: r.name, email: r.email, phone: r.phone, apps: [] });
      // Fetch that entry (new or existing).
      const c = map.get(key);
      // Fill in any missing detail from this application (keep the existing value when present).
      c.name = c.name || r.name;
      c.email = c.email || r.email;
      c.phone = c.phone || r.phone;
      // Link this application to the contact.
      c.apps.push(app);
    });
    // Return the contacts as an array, sorted alphabetically by name (falling back to email); localeCompare handles accents and case sensibly.
    return [...map.values()].sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
  }

  // Publish the public API on the shared JT namespace.
  JT.analytics = { getApplicationStats, getFunnel, getRecentlyUpdated, getActivityEvents, getHeatmap, getContacts };
// Invoke the IIFE, creating JT if it does not exist yet.
})(globalThis.JT = globalThis.JT || {});
