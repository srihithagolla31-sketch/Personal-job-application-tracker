/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: small shared helper functions with no DOM or storage access: date
 * maths, date formatting, ids, HTML escaping, debounce and basic validators.
 *
 * How it fits in the app: loaded first among the app scripts; nearly every other
 * module (applications.js, follow-ups.js, filters.js, views.js, auth-ui.js and so
 * on) calls JT.utils.*. It calls nothing else in the app. The unit tests load
 * it directly in Node.
 *
 * Key concepts:
 *   - JT namespace: all modules attach to one global object, JT, instead of using
 *     import/export, so the app works as plain script tags with no build step.
 *   - Local calendar dates as 'YYYY-MM-DD' strings: avoids timezone drift that
 *     happens when dates are stored as UTC timestamps.
 *   - Escaping HTML (escapeHtml) prevents XSS: user text can never be run as
 *     markup or script when inserted into the page.
 */
/**
 * utils.js: date helpers, formatting, validation primitives, ids.
 * All dates for applications/follow-ups are local calendar dates stored as
 * "YYYY-MM-DD" strings, so overdue checks never drift across timezones.
 */
// IIFE (Immediately Invoked Function Expression): this function is defined and called at once, so the
// constants and helpers inside stay private to this file. The shared JT namespace arrives as the parameter JT.
(function (JT) {
  // 'use strict' enables strict mode: silent mistakes become thrown errors, which catches bugs early.
  'use strict';

  // Milliseconds in one day (24 * 60 * 60 * 1000), used to convert a time difference into days.
  const DAY_MS = 86400000;
  // Short month names, indexed 0 to 11 to match JavaScript's Date.getMonth().
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // Pads a number to two digits with a leading zero ('5' becomes '05'). String() converts it, padStart(2, '0') pads.
  const pad = (n) => String(n).padStart(2, '0');

  /**
   * Converts a Date to a local 'YYYY-MM-DD' string.
   *
   * @param {Date} date The date to convert.
   * @returns {string} Text such as '2026-11-16'.
   *
   * Why: the app stores dates as plain strings in local time to avoid timezone problems. Month is +1 because getMonth() starts at 0.
   */
  function toISODate(date) {
    // Template literal joining year, zero-padded month and zero-padded day with hyphens.
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /**
   * Returns today's date as 'YYYY-MM-DD'.
   *
   * @param {Date} [now] Defaults to the current moment; tests pass a fixed date.
   * @returns {string} Today's ISO date.
   *
   * Why: one place to ask 'what day is it' that is easy to fake in tests.
   */
  function todayISO(now = new Date()) {
    // Delegate to toISODate.
    return toISODate(now);
  }

  /**
   * Checks that a value is a real calendar date in 'YYYY-MM-DD' form.
   *
   * @param {*} value Anything, usually a string from a form or storage.
   * @returns {boolean} True only for existing dates.
   *
   * Why: it rejects impossible dates like 2026-02-30 that a pattern check alone would accept.
   */
  function isValidISODate(value) {
    // Must be a string AND match the regex: ^ start, \d{4} four digits (year), - hyphen, \d{2} two digits (month), - hyphen, \d{2} two digits (day), $ end.
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
    // Split on '-' and convert each piece to a number with array destructuring: y (year), m (month), d (day).
    const [y, m, d] = value.split('-').map(Number);
    // Build a Date from those parts (month is 0-based, so m - 1). JavaScript silently rolls over impossible dates, e.g. Feb 30 becomes Mar 2.
    const dt = new Date(y, m - 1, d);
    // If year, month and day come back unchanged, the date was real; any rollover makes them differ.
    return dt.getFullYear() === y && dt.getMonth() === m - 1 && dt.getDate() === d;
  }

  /**
   * Parses 'YYYY-MM-DD' into a local-time Date.
   *
   * @param {string} value ISO date string.
   * @returns {Date|null} The Date, or null when invalid.
   *
   * Why: creating a Date from the numbers (not from the string) keeps it in local time instead of UTC.
   */
  function parseISODate(value) {
    // Reject invalid input with null.
    if (!isValidISODate(value)) return null;
    // Break the string into year, month and day numbers.
    const [y, m, d] = value.split('-').map(Number);
    // Create the local date (month minus 1 because months start at 0).
    return new Date(y, m - 1, d);
  }

  /**
   * Adds (or subtracts) days from an ISO date.
   *
   * @param {string} iso Start date 'YYYY-MM-DD'.
   * @param {number} n Number of days to add; negative goes backwards.
   * @returns {string} The new ISO date, or '' if the input was invalid.
   *
   * Why: setDate handles month and year ends correctly, e.g. Jan 31 plus 1 is Feb 1.
   */
  function addDays(iso, n) {
    // Parse the start date.
    const d = parseISODate(iso);
    // Invalid input gives an empty string.
    if (!d) return '';
    // setDate with an out-of-range day number rolls over into the next or previous month automatically.
    d.setDate(d.getDate() + n);
    // Convert back to a string.
    return toISODate(d);
  }

  /** Whole calendar days from `fromIso` to `toIso` (positive = toIso is later). */
  // Both arguments are 'YYYY-MM-DD' strings. Returns NaN when either is invalid. Used for overdue checks and relative text.
  function diffDays(fromIso, toIso) {
    // Parse the start date.
    const a = parseISODate(fromIso);
    // Parse the end date.
    const b = parseISODate(toIso);
    // If either failed return NaN (Not a Number), which callers detect with Number.isNaN.
    if (!a || !b) return NaN;
    // Subtracting two Dates gives milliseconds; divide by a day. Math.round absorbs the one-hour shift when daylight saving changes.
    return Math.round((b - a) / DAY_MS);
  }

  /** Local calendar date of an ISO timestamp. */
  // Argument: a timestamp string such as '2026-11-16T09:30:00.000Z'. Returns 'YYYY-MM-DD' in the user's timezone, or '' if invalid. Create a Date from it.
  function localDateOf(timestamp) {
    // An invalid Date has NaN time, so getTime() is NaN; isNaN catches it and we return ''.
    const d = new Date(timestamp);
    return Number.isNaN(d.getTime()) ? '' : toISODate(d);
  }

  /**
   * Validates a timestamp string and normalises it.
   *
   * @param {*} value Value to check.
   * @returns {string|null} Canonical ISO timestamp, or null if missing or invalid.
   *
   * Why: used when loading stored data so broken timestamps are dropped rather than crashing views.
   */
  function validTimestamp(value) {
    // Must be a non-empty string.
    if (typeof value !== 'string' || !value) return null;
    // Parse it.
    const d = new Date(value);
    // Invalid dates become null; valid ones are re-written in standard ISO (UTC) form by toISOString().
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  /**
   * Formats an ISO date for display, e.g. '16 Nov 2026'.
   *
   * @param {string} iso Date 'YYYY-MM-DD'.
   * @param {{short?: boolean}} [options] short hides the year when it is the current year.
   * @returns {string} Display text, or 'Not set' for missing or invalid dates.
   *
   * Why: gives users a friendly, unambiguous date format.
   */
  function formatDate(iso, { short = false } = {}) {
    // Parse the string.
    const d = parseISODate(iso);
    // Placeholder for invalid or empty dates.
    if (!d) return 'Not set';
    // Build 'day Month' using the MONTHS lookup table.
    const base = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
    // In short mode, leave out the year if it is this year.
    if (short && d.getFullYear() === new Date().getFullYear()) return base;
    // Otherwise append the year.
    return `${base} ${d.getFullYear()}`;
  }

  /**
   * Formats a timestamp as date plus 24-hour time, e.g. '16 Nov 2026, 09:30'.
   *
   * @param {string|number|Date} ts Timestamp.
   * @returns {string} Display text or 'Not set'.
   *
   * Why: used wherever the exact moment of an event matters.
   */
  function formatDateTime(ts) {
    // Create a Date from the timestamp.
    const d = new Date(ts);
    // Invalid timestamp: show 'Not set'.
    if (Number.isNaN(d.getTime())) return 'Not set';
    // Reuse formatDate for the date part and add zero-padded hours and minutes.
    return `${formatDate(toISODate(d))}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  /**
   * Describes a date relative to today in words.
   *
   * @param {string} iso Target 'YYYY-MM-DD'.
   * @param {string} [today] Reference date, defaults to today.
   * @returns {string} 'today', 'tomorrow', 'yesterday', 'in 3 days', '3 days ago' or '' if invalid.
   *
   * Why: human-friendly follow-up labels.
   */
  function relativeDays(iso, today = todayISO()) {
    // Days from today to the target (positive means future).
    const n = diffDays(today, iso);
    // NaN means an input was invalid.
    if (Number.isNaN(n)) return '';
    // Same day.
    if (n === 0) return 'today';
    // Next day.
    if (n === 1) return 'tomorrow';
    // Previous day.
    if (n === -1) return 'yesterday';
    // Ternary: future dates read 'in N days'; for past dates negate n (-n) to show a positive count.
    return n > 0 ? `in ${n} days` : `${-n} days ago`;
  }

  /**
   * Shows how long ago something happened, e.g. '5m ago'.
   *
   * @param {string|number|Date} ts Timestamp.
   * @param {number} [now] Current time in milliseconds, replaceable in tests.
   * @returns {string} Short relative text, a date for old items, or '' if invalid.
   *
   * Why: compact activity-feed timestamps.
   */
  function timeAgo(ts, now = Date.now()) {
    // Convert the timestamp to milliseconds.
    const t = new Date(ts).getTime();
    // Invalid timestamp: return empty text.
    if (Number.isNaN(t)) return '';
    // Seconds elapsed; Math.max(0, ...) prevents negative values if a clock is slightly ahead.
    const s = Math.max(0, Math.round((now - t) / 1000));
    // Under 45 seconds reads as 'just now'.
    if (s < 45) return 'just now';
    // Convert seconds to minutes.
    const m = Math.round(s / 60);
    // Under an hour: show minutes.
    if (m < 60) return `${m}m ago`;
    // Convert minutes to hours.
    const h = Math.round(m / 60);
    // Under a day: show hours.
    if (h < 24) return `${h}h ago`;
    // Convert hours to days.
    const d = Math.round(h / 24);
    // Under 30 days: show days.
    if (d < 30) return `${d}d ago`;
    // Older than that: show the full date instead.
    return formatDate(localDateOf(ts));
  }

  /**
   * Creates a unique id with a prefix, e.g. 'APP-3f2a...'.
   *
   * @param {string} [prefix] Text put before the id; defaults to 'APP'.
   * @returns {string} The new id.
   *
   * Why: each record needs a stable unique key for editing and deleting.
   */
  function uid(prefix = 'APP') {
    // 'let' declares a variable that will be assigned in one of the branches below.
    let core;
    // Use the browser's built-in random UUID generator when it exists (needs a secure page; typeof checks it is a function).
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
      // crypto.randomUUID() returns a random, practically unique id string.
      core = globalThis.crypto.randomUUID();
    } else {
      // Otherwise take the manual fallback.
      // Fallback for older browsers / insecure contexts.
      // Take the UUID v4 template and replace each 'x' or 'y' character via a regex (/[xy]/g: character class x or y, g means all matches).
      core = 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
        // Random number 0-15; '| 0' truncates the decimal part.
        const r = (Math.random() * 16) | 0;
        // 'x' gets any hex digit; 'y' gets 8, 9, a or b (bit masks & 0x3 and | 0x8 set the UUID variant bits); toString(16) prints it in hex.
        return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
      });
    }
    // Join prefix and id.
    return `${prefix}-${core}`;
  }

  // Lookup table from each dangerous character to its safe HTML entity.
  const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  /**
   * Escapes text so it is safe to insert into HTML.
   *
   * @param {*} value Any value; null and undefined become ''.
   * @returns {string} Text with &, <, >, double quote and single quote replaced by entities.
   *
   * Why: this prevents XSS (cross-site scripting): without it, text like <script> or an onerror attribute typed by a user would run as real code when rendered with innerHTML.
   */
  function escapeHtml(value) {
    // 'value ?? ''' substitutes '' for null or undefined; String() converts to text; replace with the regex /[&<>"']/g (a character class of the five characters, g for all) swaps each match via the lookup table.
    return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
  }

  /**
   * Wraps a function so it runs only after calls stop for `ms` milliseconds.
   *
   * @param {Function} fn Function to delay.
   * @param {number} [ms] Quiet period in milliseconds (default 150).
   * @returns {Function} The debounced version.
   *
   * Why: avoids doing expensive work (like filtering a list) on every keystroke.
   */
  function debounce(fn, ms = 150) {
    // Variable in the closure holding the pending timer id; it persists between calls.
    let t;
    // Return the wrapper. '...args' collects all arguments so they can be forwarded; a named function keeps 'this' correct.
    return function debounced(...args) {
      // Cancel the previous timer so only the last call counts.
      clearTimeout(t);
      // Start a new timer; when it fires, call fn with the original 'this' and arguments (fn.apply).
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  }

  // Same email pattern as in auth-validation.js: non-space/non-@ text, '@', non-space/non-@ text, '.', and at least 2 characters.
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  // True only for strings matching the pattern (after trimming outer spaces).
  const isValidEmail = (v) => typeof v === 'string' && EMAIL_RE.test(v.trim());

  /**
   * Checks that a value is a valid http or https URL.
   *
   * @param {*} v Value to test.
   * @returns {boolean} True for http:/https: URLs only.
   *
   * Why: rejects dangerous schemes such as javascript: that could be turned into harmful links.
   */
  function isValidUrl(v) {
    // The URL constructor throws on malformed input, so try/catch turns that into 'false'.
    try {
      // Parse the (trimmed) text as a URL object.
      const u = new URL(String(v).trim());
      // Only the two web protocols are allowed.
      return u.protocol === 'http:' || u.protocol === 'https:';
    } catch (_) {
      // Not a parseable URL.
      // Return false (unused catch variable '_').
      return false;
    }
  }

  /**
   * Checks that a value looks like a phone number.
   *
   * @param {*} v Value to test.
   * @returns {boolean} True if it is plausible.
   *
   * Why: phone numbers are free-form, so the rule is lenient.
   */
  function isValidPhone(v) {
    // Non-strings are invalid.
    if (typeof v !== 'string') return false;
    // Trim spaces.
    const t = v.trim();
    // Regex: optional leading '+', then 6 to 24 characters from digits, spaces, parentheses, dots and hyphens. Also require at least 6 actual digits ((t.match(/\d/g) || []) lists the digits, or an empty list).
    return /^\+?[\d\s().-]{6,24}$/.test(t) && (t.match(/\d/g) || []).length >= 6;
  }

  /**
   * Builds initials from a name, e.g. 'Asha Rao' gives 'AR'.
   *
   * @param {string} name Full name.
   * @returns {string} Up to two uppercase letters, or '?' if empty.
   *
   * Why: used for avatar circles.
   */
  function initials(name) {
    // String(name || '') guards against missing values; trim removes outer spaces; split(/\s+/) breaks on any run of whitespace; filter(Boolean) drops empty pieces.
    const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
    // Take the first letter of up to the first two words, join them, fall back to '?' if empty, and uppercase.
    return (parts.slice(0, 2).map((w) => w[0]).join('') || '?').toUpperCase();
  }

  /** Stable index 0..n-1 from a string, used to pick a monogram tone. */
  // Parameters: str is the text to hash and n is how many choices exist. The same text always yields the same index, so a company keeps its colour.
  function hashIndex(str, n) {
    // Running hash value.
    let h = 0;
    // For each character: multiply by 31, add its character code, and '>>> 0' keeps the value an unsigned 32-bit integer (no overflow).
    for (const ch of String(str)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    // Modulo maps the number into the range 0..n-1.
    return h % n;
  }

  // Pluralises: shows the count with the singular word when n is 1, otherwise the plural (default: add 's').
  const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
  // Restricts v to the range min..max by taking the larger of min and v, then the smaller of that and max.
  const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

  // Publish all helpers on the shared JT namespace as JT.utils.
  JT.utils = {
    DAY_MS, MONTHS, toISODate, todayISO, isValidISODate, parseISODate, addDays, diffDays,
    localDateOf, validTimestamp, formatDate, formatDateTime, relativeDays, timeAgo, uid,
    escapeHtml, debounce, isValidEmail, isValidUrl, isValidPhone, initials, hashIndex, plural, clamp,
  };
// Invoke the IIFE, passing the shared JT namespace. 'globalThis.JT = globalThis.JT || {}' reuses the existing
// object if another script made it, otherwise creates an empty one (globalThis works in browsers and Node).
})(globalThis.JT = globalThis.JT || {});
