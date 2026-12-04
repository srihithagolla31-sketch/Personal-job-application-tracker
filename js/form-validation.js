/*
 * ===== File overview (for walkthroughs) =====
 * Purpose: this file holds the validation rules for one job application. It checks
 * required fields, dates, status, URL, email and phone, and produces friendly messages.
 *
 * Where it fits in the app:
 *   - Called by applications.js (assertValid inside createApplication/updateApplication),
 *     so bad data can never be saved no matter where it comes from (form or import).
 *   - Also used by the form UI to show inline error messages next to each field.
 *   - Calls helper functions in utils.js (date, URL, email, phone checks) and reads
 *     JT.STATUSES from applications.js.
 *
 * Key concepts:
 *   - The whole file is an IIFE (Immediately Invoked Function Expression): a function
 *     that runs as soon as it is defined, so its variables stay private and only what
 *     we explicitly attach to the shared JT namespace is visible to other files.
 *   - Validation returns a plain object { fieldName: message }. An empty object means
 *     "valid", which keeps the function pure and easy to unit test.
 */
/**
 * form-validation.js: field-level validation shared by the form UI,
 * createApplication/updateApplication and CSV/JSON import.
 * Returns a map of { fieldName: friendlyMessage }; empty map = valid.
 */
// The IIFE starts here: 'function (JT) { ... }' is defined and called straight away at the
// bottom of the file, receiving the shared JT namespace object as its parameter.
(function (JT) {
  // 'use strict' switches on strict mode for this function: silent mistakes (like using an
  // undeclared variable) become real errors, which catches bugs early.
  'use strict';

  // Shortcut alias to the utility helpers (dates, URL/email/phone checks) from utils.js.
  const U = JT.utils;
  // Tiny helper: if the value is a string, trim spaces from both ends; otherwise return ''.
  // It is an arrow function with an implicit return and a ternary (condition ? a : b), and it
  // makes sure we never call .trim() on null, undefined or a number.
  const str = (v) => (typeof v === 'string' ? v.trim() : '');

  // All user-facing error texts live in one object so wording is consistent and easy to change.
  // Other files can reuse them through JT.validation.MESSAGES (exported at the bottom).
  const MESSAGES = {
    summary: 'Please enter the company name, job title, and application date before saving.',
    company: 'Please enter the company name.',
    jobTitle: 'Please enter the job title.',
    applicationDate: 'Please choose the application date.',
    badDate: 'Use a valid date.',
    farFuture: 'That date is more than a year away. Please double-check it.',
    status: 'Choose one of the listed statuses.',
    jobUrl: 'Enter a full link starting with http:// or https://',
    recruiterEmail: 'Enter a valid email, like name@company.com',
    recruiterPhone: 'Use digits, spaces, +, - or brackets (at least 6 digits).',
    followBeforeApplied: 'The follow-up date can’t be before the application date.',
  };

  /**
   * Validates the editable fields of one application.
   * @param {Object} data - raw form or import values (company, jobTitle, applicationDate, ...).
   * @param {string} [today] - today's date as 'YYYY-MM-DD'; defaults to the real today.
   *   It is a parameter (not hard-coded) so tests can pass a fixed date.
   * @returns {Object} map of { fieldName: message }; an empty object means the data is valid.
   * Why it exists: one shared rule set so the form, manual edits and imports all agree.
   */
  function validateApplication(data, today = U.todayISO()) {
    // Use the given data, or an empty object if data is null/undefined, so later property reads never crash.
    const d = data || {};
    // Start with no errors; each failed rule adds a key to this object.
    const errors = {};

    // Company is required: after trimming, an empty string is falsy, so we record the message.
    if (!str(d.company)) errors.company = MESSAGES.company;
    // Job title is required in the same way.
    if (!str(d.jobTitle)) errors.jobTitle = MESSAGES.jobTitle;

    // Trim the application date once and reuse it in the checks below (also used for the follow-up comparison).
    const applied = str(d.applicationDate);
    // Missing date: ask the user to choose one. The chain below is if / else if, so only one date message is set.
    if (!applied) errors.applicationDate = MESSAGES.applicationDate;
    // Present but not a real calendar date (for example 2025-02-31): show the 'valid date' message.
    else if (!U.isValidISODate(applied)) errors.applicationDate = MESSAGES.badDate;
    // A real date but more than 365 days after today is probably a typo, so warn the user.
    else if (U.diffDays(today, applied) > 365) errors.applicationDate = MESSAGES.farFuture;

    // Status must be one of the allowed values from JT.STATUSES; includes() checks list membership.
    if (!JT.STATUSES.includes(d.status)) errors.status = MESSAGES.status;
    // Job URL is optional: only validate it if something was typed (str(...) is truthy).
    if (str(d.jobUrl) && !U.isValidUrl(d.jobUrl)) errors.jobUrl = MESSAGES.jobUrl;
    // Recruiter email is optional too: only check the format when the field is not blank.
    if (str(d.recruiterEmail) && !U.isValidEmail(d.recruiterEmail)) errors.recruiterEmail = MESSAGES.recruiterEmail;
    // Recruiter phone is optional: only check it when the field is not blank.
    if (str(d.recruiterPhone) && !U.isValidPhone(d.recruiterPhone)) errors.recruiterPhone = MESSAGES.recruiterPhone;

    // The three optional date fields share the same rule, so loop over their keys instead of repeating code.
    // forEach runs the arrow function once per key; 'key' is the field name, used to read d[key] and to store the error.
    ['deadline', 'interviewDate', 'followUpDate'].forEach((key) => {
      // If a value was entered but is not a valid ISO date, flag that field. errors[key] uses bracket notation to set a dynamic property name.
      if (str(d[key]) && !U.isValidISODate(str(d[key]))) errors[key] = MESSAGES.badDate;
    });

    // Cross-field rule: only compare dates when both are individually valid (no earlier date error) and a follow-up exists.
    // ISO date strings (YYYY-MM-DD) sort alphabetically in date order, so a plain string '<' comparison is safe.
    if (!errors.followUpDate && !errors.applicationDate && str(d.followUpDate) && str(d.followUpDate) < applied) {
      // A follow-up before the application date makes no sense, so report it.
      errors.followUpDate = MESSAGES.followBeforeApplied;
    }
    // Hand the collected errors back to the caller; the caller decides how to show them.
    return errors;
  }

  /**
   * Validates just a follow-up date (used when snoozing or scheduling a follow-up from the UI).
   * @param {string} date - candidate date as 'YYYY-MM-DD'.
   * @returns {string} an error message, or '' (empty string) when the date is fine.
   * Why it exists: the schedule-follow-up dialog only has one field, so it does not need the full application check.
   */
  function validateFollowUpDate(date) {
    // Blank date: return a message straight away (early return keeps the function flat and readable).
    if (!str(date)) return 'Choose a follow-up date.';
    // Not a real date: return the shared 'valid date' message.
    if (!U.isValidISODate(str(date))) return MESSAGES.badDate;
    // Passed all checks: an empty string means 'no error'.
    return '';
  }

  // Publish the public API on the shared JT namespace so other files can call JT.validation.validateApplication(...).
  // Object shorthand { a, b } is the same as { a: a, b: b }.
  JT.validation = { validateApplication, validateFollowUpDate, MESSAGES };
// End of the IIFE and the immediate call. globalThis.JT = globalThis.JT || {} reuses the existing JT object if an earlier
// script created it, otherwise creates an empty one, and passes it in as the 'JT' parameter.
})(globalThis.JT = globalThis.JT || {});
