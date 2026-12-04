/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: the rules that decide whether the sign-in, sign-up and reset-password
 * form values are acceptable, plus a helper that makes post-login redirects safe.
 *
 * How it fits in the app:
 *   - auth-ui.js calls these validators before submitting a form, to show inline
 *     error messages next to each field.
 *   - preview-adapter.js calls them again on sign-up, so weak data is refused even
 *     if someone bypasses the UI (for example from the browser console).
 *   - tests/auth.test.js tests this file directly because it needs no browser.
 *   - It sits beside, not inside, the UI and service layers: it knows nothing
 *     about the DOM, storage or providers.
 *
 * Key concepts:
 *   - Pure functions: same input always gives the same output, no side effects,
 *     which makes them trivial to unit test.
 *   - Validators return an object { field: message } containing ONLY the invalid
 *     fields, so an empty object {} means the form is valid.
 *   - Client-side validation is a usability aid, not security; a real backend
 *     must repeat these checks on the server.
 */
/**
 * auth-validation.js: field rules for the sign-in, sign-up and reset forms.
 * Pure functions with no DOM access, shared by the UI and the unit tests.
 * Each validator returns an object of { field: message } for invalid fields.
 */
// IIFE (Immediately Invoked Function Expression): this function is defined and called at once, so the
// constants and helpers inside stay private to this file. The shared JT namespace arrives as the parameter JT.
(function (JT) {
  // 'use strict' enables strict mode: silent mistakes become thrown errors, which catches bugs early.
  'use strict';

  // Numeric limits in one object so the rules and the error messages always agree (single source of truth).
  const LIMITS = { nameMin: 2, nameMax: 60, emailMax: 254, passwordMin: 8, passwordMax: 128 };

  // All user-facing error texts, kept together so wording can be changed in one place and tested.
  const MESSAGES = {
    // Shown when the name field is empty.
    nameRequired: 'Enter your name.',
    // Template literal (backticks): ${...} inserts the minimum length so the text cannot drift from the real rule.
    nameShort: `Name must be at least ${LIMITS.nameMin} characters.`,
    // Shown when the name exceeds the maximum length.
    nameLong: `Name must be ${LIMITS.nameMax} characters or fewer.`,
    // Shown when the email field is empty.
    emailRequired: 'Enter your email address.',
    // Shown when the email does not look like name@domain.tld.
    emailInvalid: 'Enter a valid email address, like name@example.com.',
    // Shown when the sign-in password is empty.
    passwordRequired: 'Enter your password.',
    // Shown when the new password is shorter than the minimum.
    passwordShort: `Use at least ${LIMITS.passwordMin} characters.`,
    // Shown when the new password is longer than the maximum (prevents absurdly large inputs).
    passwordLong: `Use ${LIMITS.passwordMax} characters or fewer.`,
    // Shown when the password lacks a letter or lacks a number.
    passwordWeak: 'Include at least one letter and one number.',
    // Shown when the confirm-password box is empty.
    confirmRequired: 'Confirm your password.',
    // Shown when confirm-password differs from the password.
    confirmMismatch: 'Passwords do not match.',
  };

  // Regular expression for a basic email shape. Read it piece by piece:
  //   ^          start of the string
  //   [^\s@]+    one or more characters that are neither whitespace nor '@' (the part before the @)
  //   @          a literal at sign
  //   [^\s@]+    one or more non-space, non-@ characters (the domain name)
  //   \.         a literal dot (escaped because a bare dot means "any character")
  //   [^\s@]{2,} at least two non-space, non-@ characters (the top-level domain, like com)
  //   $          end of the string
  // It is intentionally simple: it catches typos without trying to implement the full email standard.
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

  // Helper: returns v if it is a string, otherwise an empty string. This stops null/undefined/numbers from crashing
  // .trim() and other string methods below.
  const str = (v) => (typeof v === 'string' ? v : '');
  // Helper: turns an email into its canonical form (trimmed and lower-cased) so 'Asha@Example.com ' and 'asha@example.com'
  // are treated as the same account.
  const normalizeEmail = (email) => str(email).trim().toLowerCase();

  /**
   * Validates an email address.
   *
   * @param {*} value Raw value from the form.
   * @returns {string} Error message, or '' when the email is valid.
   *
   * Why: used by sign-in, sign-up and reset so the email rule exists once.
   */
  function checkEmail(value) {
    // Make sure we have a trimmed string.
    const email = str(value).trim();
    // Empty email: ask the user to enter one. Returning early keeps the checks flat and readable.
    if (!email) return MESSAGES.emailRequired;
    // Too long, or fails the pattern: .test() returns true if the regex matches.
    if (email.length > LIMITS.emailMax || !EMAIL_RE.test(email)) return MESSAGES.emailInvalid;
    // An empty string means 'no error'.
    return '';
  }

  /**
   * Validates a password chosen at sign-up.
   *
   * @param {*} value Raw password from the form.
   * @returns {string} Error message, or '' when acceptable.
   *
   * Why: separate from sign-in, which only needs a non-empty password (existing passwords may predate the rules).
   */
  function checkNewPassword(value) {
    // Do not trim: spaces can be a legitimate part of a password.
    const pw = str(value);
    // Nothing entered.
    if (!pw) return MESSAGES.passwordRequired;
    // Shorter than the minimum length.
    if (pw.length < LIMITS.passwordMin) return MESSAGES.passwordShort;
    // Longer than the maximum length.
    if (pw.length > LIMITS.passwordMax) return MESSAGES.passwordLong;
    // Weak if there is no letter /[A-Za-z]/ OR no digit /\d/ (\d means 0-9). The '!' flips each test result.
    if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return MESSAGES.passwordWeak;
    // Valid.
    return '';
  }

  /**
   * Validates the full-name field.
   *
   * @param {*} value Raw value from the form.
   * @returns {string} Error message, or '' when acceptable.
   *
   * Why: keeps display names a sensible length.
   */
  function checkName(value) {
    // Trim so leading or trailing spaces do not count.
    const name = str(value).trim();
    // Empty name.
    if (!name) return MESSAGES.nameRequired;
    // Too short.
    if (name.length < LIMITS.nameMin) return MESSAGES.nameShort;
    // Too long.
    if (name.length > LIMITS.nameMax) return MESSAGES.nameLong;
    // Valid.
    return '';
  }

  // Turns a list of [field, message] pairs into an object, dropping pairs whose message is empty.
  // filter(([, msg]) => msg) destructures each pair and skips the first item; Object.fromEntries rebuilds an object from the survivors.
  const collect = (pairs) => Object.fromEntries(pairs.filter(([, msg]) => msg));

  /**
   * Validates the sign-in form.
   *
   * @param {{email?: string, password?: string}} [form] Values from the form; defaults to {} if omitted.
   * @returns {Object<string,string>} Map of invalid field name to message (empty when valid).
   *
   * Why: sign-in only needs a valid-looking email and a non-empty password.
   */
  function validateSignIn({ email, password } = {}) {
    // Build the error object from the individual checks.
    return collect([
      // Check the email format.
      ['email', checkEmail(email)],
      // For the password only require something typed (no strength rules when signing in).
      ['password', str(password) ? '' : MESSAGES.passwordRequired],
    ]);
  }

  /**
   * Validates the sign-up form.
   *
   * @param {{name?: string, email?: string, password?: string, confirm?: string}} [form] Values from the form.
   * @returns {Object<string,string>} Map of invalid field name to message (empty when valid).
   *
   * Why: stricter than sign-in because it creates a new password.
   */
  function validateSignUp({ name, email, password, confirm } = {}) {
    // Message for the confirm field; starts empty (valid).
    let confirmMsg = '';
    // Nothing typed in confirm.
    if (!str(confirm)) confirmMsg = MESSAGES.confirmRequired;
    // Confirm differs from the password.
    else if (str(confirm) !== str(password)) confirmMsg = MESSAGES.confirmMismatch;
    // Collect the results of every field check.
    return collect([
      // Full name.
      ['name', checkName(name)],
      // Email.
      ['email', checkEmail(email)],
      // Password strength.
      ['password', checkNewPassword(password)],
      // Password confirmation.
      ['confirm', confirmMsg],
    ]);
  }

  /**
   * Validates the forgot-password form.
   *
   * @param {{email?: string}} [form] Values from the form.
   * @returns {Object<string,string>} Map of invalid field name to message (empty when valid).
   *
   * Why: a reset only needs an email address.
   */
  function validateReset({ email } = {}) {
    // Only the email can be wrong here.
    return collect([['email', checkEmail(email)]]);
  }

  // Security helper: this prevents an 'open redirect' attack, where a crafted
  // link such as ?next=https://evil.example would send a freshly signed-in user to another website.
  /**
   * Only same-app hash routes are allowed as a post-login destination,
   * and never the auth screens themselves.
   */
  /**
   * @param {*} next Requested destination, usually from the URL query string.
   * @returns {string} The same hash route if it is safe, otherwise '#/dashboard'.
   *
   * Why: it is called after login to decide where to send the user.
   */
  function safeNext(next) {
    // Make sure it is a string.
    const value = str(next);
    // Regex: ^#\/ must start with '#/'; [A-Za-z0-9/_\-%.?=&]* then any run of letters, digits and the characters / _ - % . ? = & ; $ end.
    // This allows only in-app hash routes (with optional query text) and rejects full URLs, '//host', 'javascript:' and anything with spaces or quotes.
    if (!/^#\/[A-Za-z0-9/_\-%.?=&]*$/.test(value)) return '#/dashboard';
    // Block the auth screens themselves (login, signup, forgot-password) as destinations to avoid a redirect loop.
    // \b is a word boundary so '#/login' matches but '#/loginx' would not be confused with it.
    if (/^#\/(login|signup|forgot-password)\b/.test(value)) return '#/dashboard';
    // Passed both checks, so it is safe to use.
    return value;
  }

  // Export the public API on the shared JT namespace: the UI, adapter and tests use JT.authValidation.*
  JT.authValidation = {
    LIMITS, MESSAGES, normalizeEmail, checkEmail, checkName, checkNewPassword,
    validateSignIn, validateSignUp, validateReset, safeNext,
  // Invoke the IIFE, passing the shared JT namespace. 'globalThis.JT = globalThis.JT || {}' reuses the existing
  // object if another script made it, otherwise creates an empty one (globalThis works in browsers and Node).
  };
})(globalThis.JT = globalThis.JT || {});
