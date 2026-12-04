/*
 * ===== File overview (for walkthroughs) =====
 * Purpose: the data model for a job application and the functions that create, update,
 * delete and repair application records. It also holds the lists of statuses, job types
 * and priorities, display metadata (icons, tones), and the demo/sample data.
 *
 * Where it fits in the app:
 *   - app.js (the controller) calls these functions when the user saves a form, changes a
 *     status, adds a note, imports a file, etc., then stores the returned array via storage.js.
 *   - views.js reads JT.STATUSES, JT.STATUS_META and friends to draw badges and menus.
 *   - This file calls form-validation.js (assertValid) and helpers in utils.js.
 *
 * Key concepts:
 *   - Pure functions: nothing here touches the DOM or localStorage. Every function takes the
 *     current array and returns a NEW array (never mutating the old one), which makes the
 *     logic predictable and easy to unit test.
 *   - Immutability uses the spread operator ({ ...obj } and [ ...arr ]) and Array.map/filter.
 *   - The file is an IIFE (Immediately Invoked Function Expression) in strict mode that
 *     publishes its public pieces on the shared JT namespace object.
 */
/**
 * applications.js: the application data model and pure CRUD functions.
 * Every function returns a NEW array; nothing here touches the DOM or storage.
 */
// IIFE: define a function and call it immediately (see the closing line), so every const below stays private unless we export it on JT.
(function (JT) {
  // Strict mode: turns silent JavaScript mistakes into real errors.
  'use strict';

  // Short alias for the shared utility helpers (ids, dates, validation helpers) from utils.js.
  const U = JT.utils;

  // All valid application statuses. This is the single source of truth used by forms, filters, validation and imports.
  const STATUSES = ['Interested', 'Applied', 'Assessment', 'Interview', 'Offer', 'Rejected', 'Withdrawn'];
  // The ordered stages of the hiring pipeline (closed outcomes are excluded); drives the stepper and funnel.
  const PIPELINE = ['Interested', 'Applied', 'Assessment', 'Interview', 'Offer'];
  // Statuses that mean the application is finished and no longer needs follow-ups.
  const CLOSED_STATUSES = ['Rejected', 'Withdrawn'];
  // Statuses that count as 'in progress' (the employer has responded or is processing the application).
  const ACTIVE_STATUSES = ['Applied', 'Assessment', 'Interview'];
  // Allowed values for the Job type dropdown.
  const JOB_TYPES = ['Internship', 'Full-time', 'Part-time', 'Other'];
  // Allowed values for the Priority dropdown.
  const PRIORITIES = ['High', 'Medium', 'Low'];

  // Display metadata per status: the CSS colour 'tone', a Bootstrap Icons class, and a short hint. views.js looks these up by status name.
  const STATUS_META = {
    Interested: { tone: 'interested', icon: 'bi-bookmark-star', hint: 'Saved, not applied yet' },
    Applied: { tone: 'applied', icon: 'bi-send', hint: 'Application submitted' },
    Assessment: { tone: 'assessment', icon: 'bi-code-square', hint: 'Test or assignment stage' },
    Interview: { tone: 'interview', icon: 'bi-people', hint: 'Interviewing' },
    Offer: { tone: 'offer', icon: 'bi-trophy', hint: 'Offer received' },
    Rejected: { tone: 'rejected', icon: 'bi-x-octagon', hint: 'Not moving forward' },
    Withdrawn: { tone: 'withdrawn', icon: 'bi-box-arrow-left', hint: 'You withdrew' },
  };

  // Display metadata per priority: an icon and a CSS tone class used by the priority tag.
  const PRIORITY_META = {
    High: { icon: 'bi-chevron-double-up', tone: 'high' },
    Medium: { icon: 'bi-chevron-up', tone: 'medium' },
    Low: { icon: 'bi-chevron-down', tone: 'low' },
  };

  // Maximum lengths for text fields. Used by clean() so oversized input (typed or imported) is cut down before saving.
  const LIMITS = { short: 120, url: 2048, notes: 4000, note: 1000, email: 160, phone: 30 };

  // Sanitising helper: if v is a string, trim whitespace and cut it to max characters; otherwise return ''.
  // Arrow function with implicit return and a ternary; protects us from null, numbers or objects in imported data.
  const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  /**
   * Normalises raw form/import input into the editable fields of a record.
   * @param {Object} input - flat values such as company, recruiterName, recruiterEmail.
   * @returns {Object} a clean fields object (recruiter fields are nested under 'recruiter').
   * Why it exists: forms and imports give messy flat data; this gives one consistent shape.
   */
  /** Normalises raw form/import input into the editable fields of a record. */
  function buildFields(input) {
    // Return a new object literal; every property is cleaned, trimmed, length-limited or defaulted.
    return {
      // Company name: trimmed and limited to 120 characters.
      company: clean(input.company, LIMITS.short),
      // Job title: same treatment as company.
      jobTitle: clean(input.jobTitle, LIMITS.short),
      // Job type must be an allowed value (includes() checks the list); otherwise fall back to 'Other'.
      jobType: JOB_TYPES.includes(input.jobType) ? input.jobType : 'Other',
      // Location is free text, so it is just cleaned and length-limited.
      location: clean(input.location, LIMITS.short),
      // Priority must be High/Medium/Low, otherwise default to 'Medium'.
      priority: PRIORITIES.includes(input.priority) ? input.priority : 'Medium',
      // Job posting link: cleaned and limited to 2048 characters (a common URL maximum).
      jobUrl: clean(input.jobUrl, LIMITS.url),
      // Salary is free text such as '8 LPA', so only cleaned.
      salary: clean(input.salary, LIMITS.short),
      // Dates are stored as 'YYYY-MM-DD' strings, so they are cut to 10 characters.
      applicationDate: clean(input.applicationDate, 10),
      // Deadline date, same 10 character rule.
      deadline: clean(input.deadline, 10),
      // Interview date, same 10 character rule.
      interviewDate: clean(input.interviewDate, 10),
      // Status must be a known status, otherwise default to 'Interested' (saved but not applied).
      status: STATUSES.includes(input.status) ? input.status : 'Interested',
      // Recruiter details are grouped into a nested object; the flat form names (recruiterName etc.) are mapped here.
      recruiter: {
        name: clean(input.recruiterName, LIMITS.short),
        email: clean(input.recruiterEmail, LIMITS.email),
        phone: clean(input.recruiterPhone, LIMITS.phone),
      },
      // Follow-up date (10 characters, 'YYYY-MM-DD').
      followUpDate: clean(input.followUpDate, 10),
      // Optional short note describing what the follow-up is for.
      followUpNote: clean(input.followUpNote, LIMITS.note),
      // Free-form main notes, allowed to be longer than other fields.
      notes: clean(input.notes, LIMITS.notes),
    };
  }

  /**
   * Throws an error if the input fails validation.
   * @param {Object} input - raw form/import data.
   * @returns {void} nothing when valid; throws an Error whose .fields holds every field message.
   * Why it exists: create/update call it first so invalid data is never stored. Callers use
   * try/catch to show the message to the user.
   */
  function assertValid(input) {
    // Ask form-validation.js for a { field: message } map; an empty map means valid.
    const errors = JT.validation.validateApplication(input);
    // Object.keys turns the error map into an array of field names so we can count and read them.
    const keys = Object.keys(errors);
    // If there is at least one error (array length is truthy)...
    if (keys.length) {
      // ...build an Error whose message is the first error, which is what simple UIs will show.
      const err = new Error(errors[keys[0]]);
      // Attach the full error map to the Error object so the form can highlight every bad field.
      err.fields = errors;
      // throw stops this function and sends the error up to the nearest try/catch in the caller.
      throw err;
    }
  }

  /**
   * Builds a brand-new application record from form data.
   * @param {Object} formData - flat values from the add form (or an import row).
   * @param {Date} [now] - current time; a parameter so tests can use a fixed time.
   * @returns {Object} a complete record with id, history arrays and timestamps.
   * Why it exists: the one place that defines what a brand-new record looks like.
   */
  function createApplication(formData, now = new Date()) {
    // Validate first; this throws if anything is wrong, so the code below only runs for good data.
    assertValid(formData);
    // Clean and normalise the data into the editable fields.
    const f = buildFields(formData);
    // Current time as an ISO string (for example 2025-01-31T10:15:00.000Z); used for all timestamps of this record.
    const ts = now.toISOString();
    // Return the new record object.
    return {
      // Generate a unique id such as 'APP-...' using the util helper.
      id: U.uid('APP'),
      // Spread the cleaned fields into the record (copies every key/value of f here).
      ...f,
      // No follow-up has been completed yet.
      followUpCompleted: false,
      // Start the status history with one entry: the initial status and when it was set. It powers the timeline.
      statusHistory: [{ status: f.status, at: ts }],
      // Empty log of completed follow-ups.
      followUpLog: [],
      // Empty list of timestamped notes.
      notesLog: [],
      // When the record was created.
      createdAt: ts,
      // When it was last changed (same as created for now).
      updatedAt: ts,
    };
  }

  /**
   * Returns a new array where one application is replaced by an edited copy.
   * @param {Object[]} apps - current list of applications.
   * @param {string} id - id of the application to edit.
   * @param {Object} formData - the edited flat form values.
   * @param {Date} [now] - current time (injectable for tests).
   * @returns {Object[]} new array; the others are untouched. Throws if the id is not found.
   * Why it exists: edits must keep history (status changes) and reset follow-up completion when needed.
   */
  function updateApplication(apps, id, formData, now = new Date()) {
    // Validate the edited data first; throws on error.
    assertValid(formData);
    // Normalise the edited values.
    const f = buildFields(formData);
    // Timestamp for 'updatedAt' and any new history entry.
    const ts = now.toISOString();
    // Flag that tracks whether we found the target id while looping.
    let found = false;
    // map() builds a new array by running the arrow function on each app; we do not mutate the original array.
    const next = apps.map((app) => {
      // Not the one being edited: return it unchanged (same object).
      if (app.id !== id) return app;
      // This is the one: remember that it exists.
      found = true;
      // Did the status change in this edit? If so we must record it in the history.
      const statusChanged = app.status !== f.status;
      // Did the follow-up date change? If so any 'completed' state no longer applies.
      const followUpChanged = app.followUpDate !== f.followUpDate;
      // Return a new object for this application (immutability).
      return {
        // Start from all the old fields...
        ...app,
        // ...then overwrite them with the edited fields (later spreads win).
        ...f,
        // Keep the 'completed' flag only if a follow-up date exists and was not changed; otherwise reset to false.
        followUpCompleted: f.followUpDate && !followUpChanged ? app.followUpCompleted : false,
        // If the status changed append a new history entry (spread copies the old array); otherwise keep the old history.
        statusHistory: statusChanged ? [...app.statusHistory, { status: f.status, at: ts }] : app.statusHistory,
        // Mark the record as updated now.
        updatedAt: ts,
      };
    });
    // If no record matched the id (for example it was deleted in another tab), tell the caller.
    if (!found) throw new Error('This application no longer exists.');
    // Return the new array.
    return next;
  }

  /**
   * Changes only the status of one application (used by the dropdown, drag-and-drop and stepper).
   * @param {Object[]} apps - current list.
   * @param {string} id - application id.
   * @param {string} status - the new status; must be in STATUSES.
   * @param {Date} [now] - current time.
   * @returns {Object[]} new array; unchanged apps are returned as-is.
   * Why it exists: a quick status change should not need the whole edit form.
   */
  function updateApplicationStatus(apps, id, status, now = new Date()) {
    // Reject unknown statuses early so the history never contains junk.
    if (!STATUSES.includes(status)) throw new Error('Invalid application status.');
    // Timestamp for the history entry.
    const ts = now.toISOString();
    // Return a new array via map().
    return apps.map((app) =>
      // Only change the matching app and only when the status really differs (no duplicate history entries).
      app.id === id && app.status !== status
        // Copy the app with the new status, append a history entry and bump updatedAt.
        ? { ...app, status, statusHistory: [...app.statusHistory, { status, at: ts }], updatedAt: ts }
        // All other apps stay exactly the same.
        : app,
    );
  }

  /**
   * Removes one application.
   * @param {Object[]} apps - current list.
   * @param {string} id - id to remove.
   * @returns {Object[]} a new array without that application (filter keeps items where the test is true).
   */
  function deleteApplication(apps, id) {
    // Keep every app whose id is NOT the one being deleted.
    return apps.filter((app) => app.id !== id);
  }

  /**
   * Adds a timestamped note to an application.
   * @param {Object[]} apps - current list.
   * @param {string} id - application id.
   * @param {string} text - note text (trimmed and capped at 1000 characters).
   * @param {Date} [now] - current time.
   * @returns {Object[]} new array. Throws if the note is empty.
   */
  function addNote(apps, id, text, now = new Date()) {
    // Clean the note text: trim and limit to the note maximum.
    const t = clean(text, LIMITS.note);
    // An empty note is not allowed; throw so the UI can show the message.
    if (!t) throw new Error('Write something before adding a note.');
    // Timestamp for the note and updatedAt.
    const ts = now.toISOString();
    // Rebuild the array via map().
    return apps.map((app) =>
      // For the matching app, append a new note object (unique id, text, time) to a copy of notesLog and update updatedAt; other apps unchanged.
      app.id === id ? { ...app, notesLog: [...app.notesLog, { id: U.uid('NOTE'), text: t, at: ts }], updatedAt: ts } : app,
    );
  }

  /**
   * Deletes one note from an application's notes log.
   * @param {Object[]} apps - current list.
   * @param {string} id - application id.
   * @param {string} noteId - id of the note to remove.
   * @param {Date} [now] - current time.
   * @returns {Object[]} new array.
   */
  function deleteNote(apps, id, noteId, now = new Date()) {
    // Timestamp for updatedAt.
    const ts = now.toISOString();
    // Rebuild the array via map().
    return apps.map((app) =>
      // For the matching app, filter out the note with that id and bump updatedAt; other apps unchanged.
      app.id === id ? { ...app, notesLog: app.notesLog.filter((n) => n.id !== noteId), updatedAt: ts } : app,
    );
  }

  /**
   * Blanks the recruiter contact details of an application.
   * @param {Object[]} apps - current list.
   * @param {string} id - application id.
   * @param {Date} [now] - current time.
   * @returns {Object[]} new array.
   */
  function clearContact(apps, id, now = new Date()) {
    // Timestamp for updatedAt.
    const ts = now.toISOString();
    // For the matching app, replace the recruiter with empty strings and bump updatedAt; others unchanged.
    return apps.map((app) => (app.id === id ? { ...app, recruiter: { name: '', email: '', phone: '' }, updatedAt: ts } : app));
  }

  /**
   * Converts a record back into flat form values.
   * @param {Object} app - a stored application record.
   * @returns {Object} flat values (recruiter.name becomes recruiterName, etc.).
   * Why it exists: it is the reverse of buildFields, used to fill the edit form and to write CSV rows.
   */
  /** Converts a record back into flat form values (for the edit form and CSV). */
  function toFormData(app) {
    // Return a flat object; several properties per line just to keep the code compact.
    return {
      company: app.company, jobTitle: app.jobTitle, jobType: app.jobType, location: app.location,
      priority: app.priority, jobUrl: app.jobUrl, salary: app.salary, applicationDate: app.applicationDate,
      deadline: app.deadline, interviewDate: app.interviewDate, status: app.status,
      recruiterName: app.recruiter.name, recruiterEmail: app.recruiter.email, recruiterPhone: app.recruiter.phone,
      followUpDate: app.followUpDate, followUpNote: app.followUpNote, notes: app.notes,
    };
  }

  // Does this app have any recruiter detail? Boolean() turns the OR-chain result into true/false.
  const hasContact = (app) => Boolean(app.recruiter.name || app.recruiter.email || app.recruiter.phone);
  // Is the application in a closed status (Rejected or Withdrawn)?
  const isClosed = (app) => CLOSED_STATUSES.includes(app.status);
  // Has the application ever been at this status, either now or earlier in its history? some() is true if any history item matches.
  const hasReached = (app, status) => app.status === status || app.statusHistory.some((h) => h.status === status);
  // Find an application by id; find() returns undefined if none, and '|| null' converts that to null.
  const getById = (apps, id) => apps.find((a) => a.id === id) || null;

  /**
   * Validates and repairs a record loaded from storage or an import.
   * @param {*} raw - any value read from JSON/CSV/localStorage (untrusted).
   * @returns {Object|null} a clean full record, or null when it is unusable (missing required fields).
   * Why it exists: stored or imported data may be old, hand-edited or corrupt, so we never trust it blindly.
   */
  /**
   * Validates and repairs a record loaded from storage or an import.
   * Returns null when the record is unusable (missing required fields).
   */
  // Normalise one record.
  function normalizeRecord(raw) {
    // Reject anything that is not a plain object (null, strings, arrays).
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    // Will hold the cleaned id.
    let id = null;
    // If the id is a non-empty string, trim it and cap it at 80 characters.
    if (typeof raw.id === 'string' && raw.id.trim()) id = raw.id.trim().slice(0, 80);
    // Old data might use numeric ids; convert finite numbers to strings.
    else if (typeof raw.id === 'number' && Number.isFinite(raw.id)) id = String(raw.id);
    // No usable id: drop the record.
    if (!id) return null;

    // Pick the recruiter details: use the nested recruiter object if present (ternary)...
    const rec = raw.recruiter && typeof raw.recruiter === 'object'
      ? raw.recruiter
      // ...otherwise read the flat recruiterName/Email/Phone fields (CSV imports use these).
      : { name: raw.recruiterName, email: raw.recruiterEmail, phone: raw.recruiterPhone };
    // Clean everything with buildFields; spread raw first, then override the recruiter fields with the values found above.
    const f = buildFields({ ...raw, recruiterName: rec.name, recruiterEmail: rec.email, recruiterPhone: rec.phone });

    // Required fields: company, title, a valid application date and a known status. If any is bad the record is rejected.
    if (!f.company || !f.jobTitle || !U.isValidISODate(f.applicationDate) || !STATUSES.includes(raw.status)) return null;
    // For the optional dates, loop over their names...
    ['deadline', 'interviewDate', 'followUpDate'].forEach((k) => {
      // ...and blank out any value that is not a valid date, repairing the record instead of rejecting it.
      if (f[k] && !U.isValidISODate(f[k])) f[k] = '';
    });

    // Use the stored createdAt if valid; otherwise build one from the application date at 09:00 local time (a template literal builds the string).
    const createdAt = U.validTimestamp(raw.createdAt) || new Date(`${f.applicationDate}T09:00:00`).toISOString();
    // Use the stored updatedAt if valid; otherwise fall back to createdAt.
    const updatedAt = U.validTimestamp(raw.updatedAt) || createdAt;

    // Rebuild the status history from the raw one, defaulting to an empty array if it is not an array...
    const statusHistory = (Array.isArray(raw.statusHistory) ? raw.statusHistory : [])
      // ...keep only entries that are objects with a known status and a valid timestamp...
      .filter((h) => h && STATUSES.includes(h.status) && U.validTimestamp(h.at))
      // ...copy them into clean { status, at } objects...
      .map((h) => ({ status: h.status, at: U.validTimestamp(h.at) }))
      // ...and sort oldest first. localeCompare compares strings, and ISO timestamps sort correctly as text.
      .sort((a, b) => a.at.localeCompare(b.at));
    // The history must end with the current status; if empty or the last entry disagrees...
    if (!statusHistory.length || statusHistory[statusHistory.length - 1].status !== f.status) {
      // ...add a closing entry for the current status (using updatedAt, or createdAt when there is no history).
      statusHistory.push({ status: f.status, at: statusHistory.length ? updatedAt : createdAt });
    }

    // Rebuild the follow-up log the same way: ensure an array...
    const followUpLog = (Array.isArray(raw.followUpLog) ? raw.followUpLog : [])
      // ...keep entries with a valid completion time...
      .filter((e) => e && U.validTimestamp(e.completedAt))
      // ...and build clean entries.
      .map((e) => ({
        // Use the stored date if valid, else derive the local date from the completion timestamp.
        date: U.isValidISODate(e.date) ? e.date : U.localDateOf(e.completedAt),
        // Normalised completion timestamp.
        completedAt: U.validTimestamp(e.completedAt),
        // Optional note, trimmed and length-limited.
        note: clean(e.note, LIMITS.note),
      }));

    // Rebuild the notes log: ensure an array...
    const notesLog = (Array.isArray(raw.notesLog) ? raw.notesLog : [])
      // ...keep only notes with non-empty text and a valid timestamp...
      .filter((n) => n && typeof n.text === 'string' && n.text.trim() && U.validTimestamp(n.at))
      // ...and rebuild each: keep an existing string id or make a new one, clean the text and normalise the time.
      .map((n) => ({ id: typeof n.id === 'string' && n.id ? n.id : U.uid('NOTE'), text: clean(n.text, LIMITS.note), at: U.validTimestamp(n.at) }));

    // Return the repaired record.
    return {
      // Cleaned id.
      id,
      // Spread in all the cleaned editable fields.
      ...f,
      // A follow-up can only be 'completed' if a follow-up date exists; Boolean() forces true/false.
      followUpCompleted: Boolean(raw.followUpCompleted) && Boolean(f.followUpDate),
      // Repaired status history.
      statusHistory,
      // Repaired follow-up log.
      followUpLog,
      // Repaired notes.
      notesLog,
      // Creation time.
      createdAt,
      // Last update time.
      updatedAt,
    };
  }

  /**
   * Normalises a whole list (from localStorage or an import file).
   * @param {*} list - expected to be an array of raw records.
   * @returns {{records: Object[], invalid: number}} cleaned records and a count of dropped ones.
   * Why it exists: the UI can tell the user how many rows were skipped. Duplicate ids are repaired.
   */
  /** Normalises a list, dropping invalid records and fixing duplicate ids. */
  function normalizeAll(list) {
    // A Set remembers ids already used so we can detect duplicates quickly.
    const seen = new Set();
    // Collects good records.
    const records = [];
    // Counter of rejected records.
    let invalid = 0;
    // If the input is not an array use an empty one; forEach then visits each raw item.
    (Array.isArray(list) ? list : []).forEach((raw) => {
      // Clean one item (null if unusable).
      const rec = normalizeRecord(raw);
      // Unusable: increase the counter and skip to the next item (return inside forEach acts like 'continue').
      if (!rec) { invalid += 1; return; }
      // Duplicate id: give this record a fresh unique id so two records never share one.
      if (seen.has(rec.id)) rec.id = U.uid('APP');
      // Remember this id.
      seen.add(rec.id);
      // Keep the record.
      records.push(rec);
    });
    // Return both results as one object (shorthand property names).
    return { records, invalid };
  }

  /**
   * Builds illustrative demo applications relative to today.
   * @param {Date} [now] - current time; sample dates are offsets from it so there are always overdue, due-today and upcoming follow-ups.
   * @returns {Object[]} a list of complete application records.
   * Why it exists: lets a new user or a mentor see the app with realistic data ('Load sample data' button). All names are fictional.
   */
  /**
   * Illustrative demo data, positioned relative to today so the demo always
   * shows overdue, due-today and upcoming follow-ups. Companies, people and
   * links are fictional.
   */
  function buildSampleApplications(now = new Date()) {
    // Today's date as 'YYYY-MM-DD'.
    const today = U.todayISO(now);
    // Helper: the date n days from today (negative = past).
    const day = (n) => U.addDays(today, n);
    // Helper: build an ISO timestamp for n days from today at a given hour and minute (defaults 10:15).
    const at = (n, hour = 10, min = 15) => {
      // Turn the date string into a Date object.
      const d = U.parseISODate(day(n));
      // Set the clock time on that date (hour, minute, seconds, ms).
      d.setHours(hour, min, 0, 0);
      // A cap of 5 minutes ago so no sample timestamp is in the future.
      const cap = now.getTime() - 5 * 60000;
      // Use whichever is earlier (Math.min) and convert to an ISO string.
      return new Date(Math.min(d.getTime(), cap)).toISOString();
    };

    // The sample records as compact 'seed' objects; they are expanded into full records by the map() near the end of this function.
    const seeds = [
      {
        id: 'APP-1001', company: 'Acme Technologies', jobTitle: 'Software Development Intern', jobType: 'Internship',
        location: 'Bengaluru', priority: 'High', salary: '₹40k / month stipend', applied: -12,
        history: [['Applied', -12, 11]], followUp: -2, followUpNote: 'Ask whether the coding round has been scheduled.',
        recruiter: { name: 'Recruiter Example', email: 'recruiter@example.com', phone: '' },
        notes: 'Applied through the company careers page.', notesLog: [['Referral requested from a senior on LinkedIn.', -1, 18]],
      },
      {
        id: 'APP-1002', company: 'Nova Systems', jobTitle: 'Frontend Developer Intern', jobType: 'Internship',
        location: 'Remote', priority: 'High', salary: '₹35k / month', applied: -18, interviewDate: 3,
        history: [['Applied', -18, 9], ['Assessment', -13, 15], ['Interview', -5, 12]], followUp: 1,
        followUpNote: 'Confirm the panel interview slot.',
        recruiter: { name: 'Meera Iyer', email: 'meera.iyer@example.com', phone: '+91 98450 00000' },
        notes: 'Take-home was a React dashboard. Interview is with the platform team.',
        followUpLog: [[-9, -9, 'Thanked them for the assessment link.']],
        notesLog: [['Revise React hooks + accessibility basics.', -5, 20]],
      },
      {
        id: 'APP-1003', company: 'Blue Harbor Labs', jobTitle: 'Data Analyst', jobType: 'Full-time',
        location: 'Hyderabad', priority: 'Medium', salary: '₹8 LPA', applied: -9,
        history: [['Applied', -9, 14]], followUp: 4,
        recruiter: { name: 'Daniel Brooks', email: 'd.brooks@example.com', phone: '' },
        notes: 'SQL + Power BI heavy role.',
      },
      {
        id: 'APP-1004', company: 'Pinecrest Software', jobTitle: 'Junior Backend Engineer', jobType: 'Full-time',
        location: 'Pune', priority: 'High', salary: '₹12 LPA', applied: -30,
        history: [['Applied', -30, 10], ['Assessment', -24, 16], ['Interview', -16, 11], ['Offer', -3, 17]],
        followUp: -4, followUpDone: true, deadline: 5,
        recruiter: { name: 'Arjun Rao', email: 'arjun.rao@example.com', phone: '+91 90000 11111' },
        notes: 'Offer letter received. Reply by the deadline.',
        followUpLog: [[-20, -20, 'Sent thank-you note after assessment.'], [-4, -4, 'Asked about joining date.']],
        notesLog: [['Compare offer with Nova before accepting.', -3, 19]],
      },
      {
        id: 'APP-1005', company: 'Orbit Analytics', jobTitle: 'ML Research Intern', jobType: 'Internship',
        location: 'Chennai', priority: 'Medium', applied: -25,
        history: [['Applied', -25, 10], ['Rejected', -10, 9]], followUp: -8,
        notes: 'Feedback: strengthen statistics fundamentals.',
      },
      {
        id: 'APP-1006', company: 'Ironclad Security', jobTitle: 'Security Analyst Intern', jobType: 'Internship',
        location: 'Remote', priority: 'Low', applied: -3, deadline: 6,
        history: [['Interested', -3, 21]],
        notes: 'Needs a short cover letter. Deadline coming up.',
      },
      {
        id: 'APP-1007', company: 'Lumen Health Tech', jobTitle: 'QA Automation Intern', jobType: 'Internship',
        location: 'Bengaluru', priority: 'Medium', applied: -15,
        history: [['Applied', -15, 12], ['Assessment', -8, 10]], followUp: -1,
        recruiter: { name: 'Sofia Lind', email: 'sofia.lind@example.com', phone: '' },
        notes: 'Selenium + Playwright assessment submitted.',
      },
      {
        id: 'APP-1008', company: 'Northwind Data', jobTitle: 'Business Analyst', jobType: 'Full-time',
        location: 'Mumbai', priority: 'Low', applied: -40,
        history: [['Applied', -40, 10], ['Withdrawn', -20, 13]],
        notes: 'Withdrew: role required relocation.',
      },
      {
        id: 'APP-1009', company: 'Cobalt Robotics', jobTitle: 'Embedded Systems Intern', jobType: 'Internship',
        location: 'Remote', priority: 'Medium', applied: -6,
        history: [['Applied', -6, 16]], followUp: 0, followUpNote: 'Check application portal status.',
      },
      {
        id: 'APP-1010', company: 'Quantum Leaf', jobTitle: 'UI Engineer', jobType: 'Part-time',
        location: 'Remote', priority: 'Medium', applied: -2,
        history: [['Interested', -4, 19], ['Applied', -2, 11]], followUp: 7,
        recruiter: { name: 'Kabir Shah', email: 'kabir@example.com', phone: '' },
      },
      {
        id: 'APP-1011', company: 'Atlas Fintech', jobTitle: 'Software Engineer Trainee', jobType: 'Full-time',
        location: 'Gurugram', priority: 'High', applied: -22,
        history: [['Applied', -22, 10], ['Assessment', -17, 14], ['Rejected', -11, 18]],
        notes: 'Cleared aptitude, missed the DSA cutoff. Practice graphs.',
      },
      {
        id: 'APP-1012', company: 'Maple Cloud', jobTitle: 'DevOps Intern', jobType: 'Internship',
        location: 'Remote', priority: 'Medium', applied: 0,
        history: [['Applied', 0, 9]], followUp: 5,
      },
    ];

    // Expand each seed into a complete record.
    return seeds.map((s) => {
      // Convert each [status, dayOffset, hour] triple into a history entry (array destructuring in the parameter).
      const statusHistory = s.history.map(([status, n, h]) => ({ status, at: at(n, h) }));
      // Creation time is the first history entry.
      const createdAt = statusHistory[0].at;
      // Last update time is the last history entry.
      const updatedAt = statusHistory[statusHistory.length - 1].at;
      // Build notes from the seed's note triples; the index i makes a stable id.
      const notesLog = (s.notesLog || []).map(([text, n, h], i) => ({ id: `NOTE-${s.id}-${i}`, text, at: at(n, h) }));
      // The latest note time, or updatedAt when there are no notes.
      const lastNote = notesLog.length ? notesLog[notesLog.length - 1].at : updatedAt;
      // Return the full record.
      return {
        // Copy the seed id.
        id: s.id,
        // Company.
        company: s.company,
        // Job title.
        jobTitle: s.jobTitle,
        // Job type.
        jobType: s.jobType,
        // Location, or '' if missing (|| gives a default).
        location: s.location || '',
        // Priority.
        priority: s.priority,
        // Fake example job link; split('-')[1] takes the number part of the id.
        jobUrl: `https://example.com/jobs/${s.id.split('-')[1]}`,
        // Salary or ''.
        salary: s.salary || '',
        // Application date from its day offset.
        applicationDate: day(s.applied),
        // Deadline only if the seed defines one (undefined check, so 0 still counts).
        deadline: s.deadline !== undefined ? day(s.deadline) : '',
        // Interview date, same rule.
        interviewDate: s.interviewDate !== undefined ? day(s.interviewDate) : '',
        // Current status is the last history entry's status ([0] picks the status from the triple).
        status: s.history[s.history.length - 1][0],
        // Recruiter object or empty details.
        recruiter: s.recruiter || { name: '', email: '', phone: '' },
        // Follow-up date if defined.
        followUpDate: s.followUp !== undefined ? day(s.followUp) : '',
        // Follow-up note or ''.
        followUpNote: s.followUpNote || '',
        // Whether the follow-up is already done (Boolean turns undefined into false).
        followUpCompleted: Boolean(s.followUpDone),
        // Notes text or ''.
        notes: s.notes || '',
        // The history built above.
        statusHistory,
        // Completed follow-up log entries built from the seed triples.
        followUpLog: (s.followUpLog || []).map(([d, c, note]) => ({ date: day(d), completedAt: at(c, 17, 30), note })),
        // Notes log built above.
        notesLog,
        // Created timestamp.
        createdAt,
        // updatedAt is the later of the last note and the last status change (ISO strings compare correctly).
        updatedAt: lastNote > updatedAt ? lastNote : updatedAt,
      };
    });
  }

  // Copy the constants onto the shared JT object so other files can read JT.STATUSES etc. Object.assign merges properties into an existing object.
  Object.assign(JT, {
    STATUSES, PIPELINE, CLOSED_STATUSES, ACTIVE_STATUSES, JOB_TYPES, PRIORITIES, STATUS_META, PRIORITY_META,
  });

  // Publish the CRUD API under JT.applications for app.js and other modules (shorthand object).
  JT.applications = {
    buildFields, createApplication, updateApplication, updateApplicationStatus, deleteApplication,
    addNote, deleteNote, clearContact, toFormData, hasContact, isClosed, hasReached, getById,
    normalizeRecord, normalizeAll, buildSampleApplications,
  };
// End of the IIFE: invoke it with the shared JT namespace, creating an empty one if no earlier script did.
})(globalThis.JT = globalThis.JT || {});
