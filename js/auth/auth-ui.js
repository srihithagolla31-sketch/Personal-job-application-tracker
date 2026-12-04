/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: the screens for signing in, creating an account and resetting a
 * password. It builds the HTML, shows validation messages next to fields, handles
 * form submission and password show/hide, and then navigates.
 *
 * How it fits in the app (config -> service -> adapter, UI separate):
 *   - app.js (the router) calls JT.authUI.render(name, query) to get HTML for a
 *     route, puts it in the page, then calls afterRender(root). It also calls
 *     init({ toast, onSignedUp }) once.
 *   - This file calls auth-validation.js (JT.authValidation) to check fields and
 *     JT.auth (auth-service.js) to sign in, sign up and request a reset.
 *   - It never touches an adapter or storage, so it works unchanged with a real
 *     backend. It uses JT.utils.escapeHtml and JT.fx.shake from other files.
 *
 * Key concepts:
 *   - Event delegation: one listener on document handles every form, so it keeps
 *     working after the router replaces the page HTML.
 *   - Escaping: any text that comes from users or error messages is passed
 *     through esc() before being put into HTML, to prevent XSS.
 *   - Accessibility: aria-* attributes, labels and focus management help screen
 *     reader and keyboard users.
 *   - Honesty: the 'Preview mode' note is shown whenever JT.auth.isProduction()
 *     is false, because the preview adapter is a local demo and not real security.
 */
/**
 * auth-ui.js: sign-in, sign-up and forgot-password screens.
 * Renders markup for the router, validates fields inline and calls JT.auth.
 * It knows nothing about the provider behind JT.auth.
 */
// IIFE (Immediately Invoked Function Expression): this function is defined and called at once, so the
// constants and helpers inside stay private to this file. The shared JT namespace arrives as the parameter JT.
(function (JT) {
  // 'use strict' enables strict mode: silent mistakes become thrown errors, which catches bugs early.
  'use strict';

  // Shortcut for the shared HTML escaping helper. Used on every piece of dynamic text before it is placed in markup (XSS defence).
  const esc = (s) => JT.utils.escapeHtml(s);
  // Tiny querySelector shortcut: finds the first element matching a CSS selector inside root (default: the whole document).
  const $ = (sel, root = document) => root.querySelector(sel);
  // Returns the validation module on demand (a function, so it is looked up at use time, not load time).
  const V = () => JT.authValidation;

  // The three auth routes handled here, each with its page title (the router uses these).
  const ROUTES = {
    // Route 'login'.
    login: { title: 'Sign in' },
    // Route 'signup'.
    signup: { title: 'Create account' },
    // Route 'forgot-password'. Quoted because the name contains a hyphen.
    'forgot-password': { title: 'Reset password' },
  };

  // Banner messages the login screen can show, chosen by the ?notice=... part of the URL. Each has a Bootstrap colour (tone), an icon class and text.
  const NOTICES = {
    // Shown after signing out.
    'signed-out': { tone: 'success', icon: 'bi-check-circle', text: 'You have been signed out.' },
    // Shown when the session ended (for example it expired and the user was redirected).
    'session-ended': { tone: 'info', icon: 'bi-info-circle', text: 'Your session ended. Sign in again to continue.' },
    // Shown after sign-up when the provider needs email confirmation first.
    created: { tone: 'success', icon: 'bi-check-circle', text: 'Account created. Check your email to confirm it, then sign in.' },
  };

  // Options given by the router in init(): toast shows a small message; default is a no-op so calling it is always safe.
  let opts = { toast: () => {} };
  // True while a form submission is running, to stop double submits.
  let busy = false;

  // True if name is one of our own auth routes. hasOwnProperty is used (not 'in') so inherited names like 'toString' do not count.
  const isAuthRoute = (name) => Object.prototype.hasOwnProperty.call(ROUTES, name);
  // Returns the page title for a route, or '' for unknown routes.
  const titleFor = (name) => (ROUTES[name] ? ROUTES[name].title : '');

  /* ---------- Markup ---------- */

  // The JobTrack logo as an inline SVG string (a template literal), so no extra file request is needed. aria-hidden hides it from screen readers because it is decorative.
  const logo = `<svg class="logo-svg" viewBox="0 0 40 40" width="32" height="32" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="38" height="38" rx="11" fill="#0b0d16" stroke="rgba(255,255,255,.28)"/>
      <path d="M7.5 32.5 H32.5" stroke="#fff" stroke-opacity=".35" stroke-width="1.6" stroke-linecap="round"/>
      <path d="M9 28 L16.5 20.5 L23 24 L29.5 14" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="9" cy="28" r="2.7" fill="#fff"/><circle cx="16.5" cy="20.5" r="2.7" fill="#fff"/><circle cx="23" cy="24" r="2.7" fill="#fff"/>
      <g transform="translate(29.5 12)"><path d="M0 -5.6 L1.44 -1.98 L5.33 -1.73 L2.33 0.76 L3.29 4.53 L0 2.45 L-3.29 4.53 L-2.33 0.76 L-5.33 -1.73 L-1.44 -1.98Z" fill="#f2b544" stroke="#1e40af" stroke-width=".6" stroke-linejoin="round"/></g>
    </svg>`;

  /**
   * Builds a Bootstrap alert box.
   *
   * @param {{tone: string, icon: string, text: string, html?: boolean}} options tone is a Bootstrap colour such as 'danger'; icon is a Bootstrap Icons class; text is the message; html true means text is trusted markup that must not be escaped.
   * @returns {string} HTML string.
   *
   * Why: one consistent way to show errors, success and info messages. Text is escaped by default so error messages cannot inject HTML.
   */
  function alertBox({ tone, icon, text, html = false }) {
    // Errors use role='alert' (screen readers announce immediately); other messages use role='status' (polite announcement). The icon and the message follow; the message is escaped (or inserted raw when html is true because the caller trusts it).
    return `<div class="alert alert-${tone} d-flex gap-2 align-items-start mb-3" role="${tone === 'danger' ? 'alert' : 'status'}">
      <i class="bi ${icon}" aria-hidden="true"></i><div>${html ? text : esc(text)}</div></div>`;
  }

  /**
   * Builds one labelled form input with its error area.
   *
   * @param {object} options id: element id; name: form field name; label: visible label; type: input type (default 'text'); autocomplete: browser autofill hint; hint: optional help text; extraLabel: trusted HTML placed next to the label (for the 'Forgot password?' link); inputmode: mobile keyboard type.
   * @returns {string} HTML string.
   *
   * Why: sign-in, sign-up and reset forms share the same field layout, so it is written once.
   */
  function field({ id, name, label, type = 'text', autocomplete, hint = '', extraLabel = '', inputmode = '' }) {
    // Space-separated ids of the elements that describe the input (the error area, and the hint if present), for screen readers. filter(Boolean) removes the empty string when there is no hint.
    const describedBy = [`${id}-error`, hint ? `${id}-hint` : ''].filter(Boolean).join(' ');
    // The input element markup, built in a template literal.
    const input = `<input id="${id}" name="${name}" type="${type}" class="form-control" autocomplete="${autocomplete}"
        ${inputmode ? `inputmode="${inputmode}"` : ''} aria-describedby="${describedBy}" spellcheck="false" required>`;
    // Password fields get a wrapper with a 'show password' button; data-* attributes tell the click handler what to do and which input to toggle.
    const control = type === 'password'
      ? `<div class="pw-field">${input}<button type="button" class="pw-toggle" data-auth-action="toggle-password" data-target="${id}" aria-label="Show password" aria-pressed="false"><i class="bi bi-eye" aria-hidden="true"></i></button></div>`
      // Other fields are just the bare input.
      : input;
    // Final markup: label (escaped), the control, optional hint (escaped) and an empty error area that the validation code fills in.
    return `<div class="mb-3">
      <label class="form-label" for="${id}"><span>${esc(label)}</span>${extraLabel}</label>
      ${control}
      ${hint ? `<div class="form-text" id="${id}-hint">${esc(hint)}</div>` : ''}
      <div class="invalid-feedback" id="${id}-error"></div>
    </div>`;
  }

  /**
   * Builds the 'Preview mode' warning.
   *
   * @returns {string} HTML for the note, or '' when a real backend is connected.
   *
   * Why: honesty. With the preview adapter, accounts are only stored in this browser and give no real security, so users are told.
   */
  function previewNote() {
    // isProduction() is false for the preview adapter, so the note shows; a real adapter returns true and the note disappears.
    if (JT.auth.isProduction()) return '';
    // The warning text.
    return `<p class="auth-note"><i class="bi bi-info-circle" aria-hidden="true"></i>
      <span><b>Preview mode.</b> No authentication server is connected yet. Accounts are stored only in this browser and do not provide real security.</span></p>`;
  }

  /**
   * Wraps a form in the common page layout shared by all three auth screens.
   *
   * @param {{title: string, sub: string, body: string, footer: string}} parts body and footer are trusted HTML; title and sub are escaped.
   * @returns {string} Full HTML for the screen.
   *
   * Why: avoids repeating the brand header, panel and footer in each view.
   */
  function shell({ title, sub, body, footer }) {
    // Template literal for the page layout.
    return `<div class="auth-wrap">
      <a class="auth-brand" href="#/login" aria-label="JobTrack">${logo}<span class="wordmark">Job<b>Track</b></span></a>
      <h1 class="auth-title">${esc(title)}</h1>
      <p class="auth-sub">${esc(sub)}</p>
      <div class="panel auth-panel">${body}</div>
      ${footer}
      ${previewNote()}
    </div>`;
  }

  /**
   * Builds the sign-in screen.
   *
   * @param {URLSearchParams} query Parsed query string from the route, e.g. ?next=...&notice=...
   * @returns {string} HTML.
   *
   * Why: supports banner messages and returning the user to the page they were trying to reach.
   */
  function loginView(query) {
    // Look up an optional banner from ?notice=...; undefined if absent or unknown.
    const notice = NOTICES[query.get('notice')];
    // Where to go after login. safeNext only accepts in-app hash routes, which prevents an open redirect to another site.
    const next = V().safeNext(query.get('next') || '');
    // Wrap the form in the shared layout.
    return shell({
      title: 'Sign in',
      sub: 'Use your JobTrack account to continue.',
      // novalidate turns off the browser's own validation popups so our consistent messages are used instead. The safe 'next' target is stored in a data attribute (escaped).
      body: `<form data-auth-form="login" novalidate data-next="${esc(next)}">
        <div data-auth-status>${notice ? alertBox(notice) : ''}</div>
        ${field({ id: 'auth-email', name: 'email', label: 'Email', type: 'email', autocomplete: 'email', inputmode: 'email' })}
        ${field({ id: 'auth-password', name: 'password', label: 'Password', type: 'password', autocomplete: 'current-password', extraLabel: '<a href="#/forgot-password">Forgot password?</a>' })}
        <div class="form-check mb-3">
          <input class="form-check-input" type="checkbox" id="auth-remember" name="remember" checked>
          <label class="form-check-label small" for="auth-remember">Keep me signed in on this device</label>
        </div>
        <button type="submit" class="btn btn-primary" data-label="Sign in" data-busy-label="Signing in">Sign in</button>
      </form>`,
      footer: '<p class="auth-switch">New to JobTrack? <a href="#/signup">Create an account</a></p>',
    });
  }

  /**
   * Builds the account-creation screen.
   *
   * @returns {string} HTML.
   *
   * Why: collects name, email, password and confirmation.
   */
  function signupView() {
    // Wrap the sign-up form in the shared layout.
    return shell({
      title: 'Create your account',
      sub: 'Track applications, follow-ups and recruiter contacts in one place.',
      body: `<form data-auth-form="signup" novalidate>
        <div data-auth-status></div>
        ${field({ id: 'auth-name', name: 'name', label: 'Full name', autocomplete: 'name' })}
        ${field({ id: 'auth-email', name: 'email', label: 'Email', type: 'email', autocomplete: 'email', inputmode: 'email' })}
        ${field({ id: 'auth-password', name: 'password', label: 'Password', type: 'password', autocomplete: 'new-password', hint: 'At least 8 characters, including a letter and a number.' })}
        ${field({ id: 'auth-confirm', name: 'confirm', label: 'Confirm password', type: 'password', autocomplete: 'new-password' })}
        <button type="submit" class="btn btn-primary" data-label="Create account" data-busy-label="Creating account">Create account</button>
      </form>`,
      footer: '<p class="auth-switch">Already have an account? <a href="#/login">Sign in</a></p>',
    });
  }

  /**
   * Builds the forgot-password screen.
   *
   * @returns {string} HTML.
   *
   * Why: lets a user request a reset link (the preview adapter cannot actually send one).
   */
  function forgotView() {
    // Wrap the reset form in the shared layout.
    return shell({
      title: 'Reset your password',
      sub: 'Enter the email you signed up with and we will send you a link to reset your password.',
      body: `<form data-auth-form="forgot" novalidate>
        <div data-auth-status></div>
        ${field({ id: 'auth-email', name: 'email', label: 'Email', type: 'email', autocomplete: 'email', inputmode: 'email' })}
        <button type="submit" class="btn btn-primary" data-label="Send reset link" data-busy-label="Sending">Send reset link</button>
      </form>`,
      footer: '<p class="auth-switch"><a href="#/login"><i class="bi bi-arrow-left" aria-hidden="true"></i> Back to sign in</a></p>',
    });
  }

  /**
   * Chooses the HTML for an auth route.
   *
   * @param {string} name Route name: 'login', 'signup' or 'forgot-password'.
   * @param {URLSearchParams} [query] Route query string; defaults to an empty one.
   * @returns {string} HTML for that screen (login is the default).
   *
   * Why: the router's single entry point for getting auth markup.
   */
  function render(name, query = new URLSearchParams()) {
    // Sign-up screen.
    if (name === 'signup') return signupView();
    // Forgot-password screen.
    if (name === 'forgot-password') return forgotView();
    // Anything else shows sign-in.
    return loginView(query);
  }

  /** Called by the router after the auth screen is in the DOM. */
  /**
   * Parameters: root is the element the router rendered into. Returns nothing.
   *
   * Why: resets the busy flag (a new screen was drawn) and focuses the first text field so keyboard users can start typing straight away.
   */
  function afterRender(root) {
    // A new screen means no submission is running.
    busy = false;
    // Find the first input in an auth form that is not a checkbox. The selector :not([type="checkbox"]) excludes checkboxes.
    const first = root.querySelector('[data-auth-form] input:not([type="checkbox"])');
    // focus() puts the cursor there; preventScroll stops the page from jumping.
    if (first) first.focus({ preventScroll: true });
  }

  /* ---------- Validation display ---------- */

  // Maps each form field name to the id of its input element, so errors can be matched to inputs.
  const FIELD_IDS = { name: 'auth-name', email: 'auth-email', password: 'auth-password', confirm: 'auth-confirm' };

  /**
   * Reads the values from a form.
   *
   * @param {HTMLFormElement} form The submitted form.
   * @returns {{name: string, email: string, password: string, confirm: string, remember: boolean}} Values; missing fields become ''.
   *
   * Why: the three forms have different fields, but the validators accept one common shape.
   */
  function readForm(form) {
    // Safe getter: form.elements[n] is the named control, or undefined if this form has no such field.
    const get = (n) => (form.elements[n] ? form.elements[n].value : '');
    // Build the result object.
    return {
      // Text values (blank for fields that are not in this form).
      name: get('name'), email: get('email'), password: get('password'), confirm: get('confirm'),
      // The 'remember me' checkbox; defaults to true if the form has none.
      remember: form.elements.remember ? form.elements.remember.checked : true,
    };
  }

  /**
   * Picks the validator function matching a form type.
   *
   * @param {string} kind 'signup', 'forgot' or 'login'.
   * @returns {Function} Validator from JT.authValidation.
   *
   * Why: lets one submit handler serve all three forms.
   */
  function validatorFor(kind) {
    // Sign-up rules.
    if (kind === 'signup') return V().validateSignUp;
    // Forgot-password rules (email only).
    if (kind === 'forgot') return V().validateReset;
    // Default: sign-in rules.
    return V().validateSignIn;
  }

  /**
   * Shows or clears the error for one field.
   *
   * @param {string} name Field name (key of FIELD_IDS).
   * @param {string} msg Trusted HTML error text, or '' to clear.
   * @returns {void}
   *
   * Why: gives immediate inline feedback. The caller must escape any untrusted text first because innerHTML is used (so a link can be included).
   */
  function setFieldError(name, msg) {
    // Find the input element.
    const input = document.getElementById(FIELD_IDS[name]);
    // Find its error container (id is the input id plus '-error').
    const fb = document.getElementById(`${FIELD_IDS[name]}-error`);
    // Do nothing if either element is missing.
    if (!input || !fb) return;
    // Put the message into the error area; innerHTML is safe here only because callers escape the text first.
    fb.innerHTML = msg || '';
    // Toggle the Bootstrap 'is-invalid' class (red border and visible message) on or off depending on whether there is a message.
    input.classList.toggle('is-invalid', Boolean(msg));
    // Tell assistive technology the field is invalid, or remove the flag when it is fixed.
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }

  /**
   * Shows validation results for every field of a form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {Object<string,string>} errors Map from validators of field to message.
   * @returns {void}
   *
   * Why: clears fixed fields and shows new errors in a single pass.
   */
  function showErrors(form, errors) {
    // For every known field present in this form, set its error (escaped) or clear it. Object.keys lists field names; forEach loops over them.
    Object.keys(FIELD_IDS).forEach((k) => { if (form.elements[k]) setFieldError(k, errors[k] ? esc(errors[k]) : ''); });
  }

  /**
   * Replaces the status area at the top of a form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {string} html Trusted HTML (usually from alertBox) or '' to clear.
   * @returns {void}
   *
   * Why: shows form-level errors that do not belong to one field.
   */
  function setStatus(form, html) {
    // Find the status container.
    const box = form.querySelector('[data-auth-status]');
    // Replace its content if it exists.
    if (box) box.innerHTML = html;
  }

  /**
   * Turns the 'busy' state on or off for a form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {boolean} on True while a request is running.
   * @returns {void}
   *
   * Why: disables the button and shows a spinner so users cannot submit twice and know something is happening.
   */
  function setBusy(form, on) {
    // Remember the state in the module variable checked by onSubmit.
    busy = on;
    // The submit button.
    const btn = form.querySelector('button[type="submit"]');
    // aria-busy tells screen readers the form is updating; setAttribute needs a string, so String(on).
    form.setAttribute('aria-busy', String(on));
    // No button, nothing more to do.
    if (!btn) return;
    // Disable the button while busy.
    btn.disabled = on;
    // Set the button content: a Bootstrap spinner plus the busy label with an ellipsis while busy, otherwise the normal label. The labels come from data-* attributes and are escaped.
    btn.innerHTML = on
      ? `<span class="spinner-border" role="status" aria-hidden="true"></span><span>${esc(btn.dataset.busyLabel)}…</span>`
      : esc(btn.dataset.label);
  }

  /**
   * Builds a red alert for an error object.
   *
   * @param {{message: string}} error Error with a readable message.
   * @returns {string} HTML.
   *
   * Why: shorthand used by all submit handlers.
   */
  function errorAlert(error) {
    // Danger tone with an exclamation icon; the message is escaped by alertBox.
    return alertBox({ tone: 'danger', icon: 'bi-exclamation-circle', text: error.message });
  }

  /* ---------- Submit handlers ---------- */

  /**
   * Handles a valid sign-in form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {{email: string, password: string, remember: boolean}} data Values from readForm.
   * @returns {Promise<void>}
   *
   * Why: calls the service and then shows an error or goes to the next page.
   */
  async function submitLogin(form, data) {
    // Call JT.auth.signIn (the provider is hidden behind it). 'await' waits for the Promise result. The email is trimmed.
    const res = await JT.auth.signIn({ email: data.email.trim(), password: data.password, remember: data.remember });
    // If the user navigated away while waiting, the form is no longer in the page, so stop quietly.
    if (!document.body.contains(form)) return;
    // Sign-in failed.
    if (!res.ok) {
      // Re-enable the form.
      setBusy(form, false);
      // Show the error banner.
      setStatus(form, errorAlert(res.error));
      // For wrong credentials also clear the password box...
      if (res.error.code === 'invalid-credentials') {
        // ...empty it...
        form.elements.password.value = '';
        // ...and put the cursor back in it to retry.
        form.elements.password.focus();
      }
      // Done: do not continue to the success path.
      return;
    }
    // Show a success toast: the user's name if known, otherwise the email.
    opts.toast(`Signed in as ${res.session.user.name || res.session.user.email}.`, 'success');
    // Navigate by changing the URL hash; the router sees the change and shows the page. safeNext re-checks the stored target to avoid open redirects.
    window.location.hash = V().safeNext(form.dataset.next);
  }

  /**
   * Handles a valid sign-up form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {{name: string, email: string, password: string}} data Values from readForm.
   * @returns {Promise<void>}
   *
   * Why: maps provider errors to the right field and handles providers with or without an immediate session.
   */
  async function submitSignup(form, data) {
    // Call JT.auth.signUp with trimmed name and email and wait for the result.
    const res = await JT.auth.signUp({ name: data.name.trim(), email: data.email.trim(), password: data.password });
    // Stop if the user left this screen meanwhile.
    if (!document.body.contains(form)) return;
    // Sign-up failed.
    if (!res.ok) {
      // Re-enable the form.
      setBusy(form, false);
      // Email already registered.
      if (res.error.code === 'email-in-use') {
        // Show the message on the email field with a link to sign in. The message is escaped; the link is our own markup.
        setFieldError('email', `${esc(res.error.message)} <a href="#/login">Go to sign in</a>`);
        // Put the cursor in the email field.
        form.elements.email.focus();
        // Clear any banner.
        setStatus(form, '');
      } else if (res.error.code === 'weak-password') {
        // The provider says the password is too weak.
        // Show the message on the password field.
        setFieldError('password', esc(res.error.message));
        // Focus the password field.
        form.elements.password.focus();
      } else {
        // Any other error.
        // Show a general error banner.
        setStatus(form, errorAlert(res.error));
      }
      // Failed, so stop here.
      return;
    }
    // Optional hook from the router (for example to start onboarding). Passes the user, or a minimal object with the name.
    if (typeof opts.onSignedUp === 'function') opts.onSignedUp(res.session ? res.session.user : { name: data.name.trim() });
    // The provider signed the user in directly.
    if (res.session) {
      // Welcome toast.
      opts.toast(`Account created. Welcome, ${res.session.user.name}.`, 'success');
      // Go to the dashboard.
      window.location.hash = '#/dashboard';
    } else {
      // Otherwise no session was returned.
      // Providers that require email confirmation return no session yet.
      // Send the user to the sign-in page with a notice to confirm their email.
      window.location.hash = '#/login?notice=created';
    }
  }

  /**
   * Handles a valid forgot-password form.
   *
   * @param {HTMLFormElement} form The form.
   * @param {{email: string}} data Values from readForm.
   * @returns {Promise<void>}
   *
   * Why: shows an honest result. In preview mode no email is sent and the message says so.
   */
  async function submitForgot(form, data) {
    // Trimmed email address.
    const email = data.email.trim();
    // Ask the service to start a reset.
    const res = await JT.auth.requestPasswordReset({ email });
    // Stop if the user left this screen.
    if (!document.body.contains(form)) return;
    // Request finished, so stop the busy state.
    setBusy(form, false);
    // On failure show the error and stop.
    if (!res.ok) { setStatus(form, errorAlert(res.error)); return; }
    // If the adapter says nothing was delivered, tell the truth...
    const body = res.delivered === false
      // ...that no email was sent (trusted static HTML).
      ? alertBox({ tone: 'info', icon: 'bi-info-circle', html: true, text: '<b>No email was sent.</b> Password reset needs a connected authentication server, which this app does not have yet. In preview mode you can create a new account instead.' })
      // ...otherwise a neutral success message. The wording avoids revealing whether the account exists, and the email is escaped.
      : alertBox({ tone: 'success', icon: 'bi-envelope-check', html: true, text: `If an account exists for <b>${esc(email)}</b>, a password reset link is on its way. Check your inbox and spam folder.` });
    // Replace the form with the message and a link back to sign-in.
    form.innerHTML = `${body}<a class="btn btn-outline-secondary w-100" href="#/login">Back to sign in</a>`;
    // Find that link...
    const link = form.querySelector('a.btn');
    // ...and focus it for keyboard users.
    if (link) link.focus();
  }

  /**
   * Single submit handler for all three auth forms (event delegation).
   *
   * @param {SubmitEvent} e The submit event.
   * @returns {Promise<void>}
   *
   * Why: validates first, shows errors, then calls the right submit function with a safety net for unexpected errors.
   */
  async function onSubmit(e) {
    // Find the auth form that contains the event target; closest walks up the tree.
    const form = e.target.closest('[data-auth-form]');
    // Not one of our forms (the listener is on the whole document), so ignore it.
    if (!form) return;
    // Stop the browser's normal page-reloading submit.
    e.preventDefault();
    // Ignore submits while a request is already running.
    if (busy) return;
    // Which form it is: 'login', 'signup' or 'forgot' (from data-auth-form).
    const kind = form.dataset.authForm;
    // Collect the values.
    const data = readForm(form);
    // Run the right validator (it returns a map of field to error).
    const errors = validatorFor(kind)(data);
    // Show or clear field errors.
    showErrors(form, errors);
    // Clear any old banner.
    setStatus(form, '');
    // Find the first field in display order that has an error and exists in this form.
    const firstBad = Object.keys(FIELD_IDS).find((k) => errors[k] && form.elements[k]);
    // There is an invalid field.
    if (firstBad) {
      // Move focus to it.
      form.elements[firstBad].focus();
      // Play the shake animation on the panel as visual feedback.
      JT.fx.shake(form.closest('.auth-panel'));
      // Do not submit.
      return;
    }
    // Valid: disable the form and show the spinner.
    setBusy(form, true);
    // try/catch protects against any unexpected exception.
    try {
      // Sign in.
      if (kind === 'login') await submitLogin(form, data);
      // Sign up.
      else if (kind === 'signup') await submitSignup(form, data);
      // Anything else is the forgot-password form.
      else await submitForgot(form, data);
    } catch (err) {
      // Unexpected failure.
      // Log it for developers.
      console.error(err);
      // Re-enable the form.
      setBusy(form, false);
      // Show the generic 'something went wrong' message.
      setStatus(form, errorAlert({ message: JT.auth.FALLBACK_MESSAGES.unknown }));
    }
  }

  // Revalidates one field as the user types or leaves it. Parameters: e is the event; onlyIfInvalid true means only update fields already showing an error (used on typing so users are not scolded while typing, but see the error vanish when fixed).
  /** Re-check a field when the user leaves it, and clear an error as soon as it is fixed. */
  function revalidate(e, { onlyIfInvalid }) {
    // The element that triggered the event.
    const input = e.target;
    // Its auth form, if any (the check guards against targets such as the document that have no closest()).
    const form = input.closest && input.closest('[data-auth-form]');
    // Ignore elements that are not named fields of an auth form.
    if (!form || !input.name || !FIELD_IDS[input.name]) return;
    // While typing, only react if an error is currently showing.
    if (onlyIfInvalid && !input.classList.contains('is-invalid')) return;
    // On leaving a field, skip empty untouched fields so merely tabbing through does not trigger errors.
    if (!onlyIfInvalid && !input.value && !input.classList.contains('is-invalid')) return;
    // Validate the whole form and pick out this field's result.
    const errors = validatorFor(form.dataset.authForm)(readForm(form));
    // Show the new error (escaped) or clear it.
    setFieldError(input.name, errors[input.name] ? esc(errors[input.name]) : '');
    // Keep "confirm password" in step with the password field.
    // When the password changes and confirm already has text, recheck the confirm field too.
    if (input.name === 'password' && form.elements.confirm && form.elements.confirm.value) {
      // Update its message.
      setFieldError('confirm', errors.confirm ? esc(errors.confirm) : '');
    }
  }

  /**
   * Click handler for the show/hide password buttons (event delegation).
   *
   * @param {MouseEvent} e The click event.
   * @returns {void}
   *
   * Why: lets users check what they typed, which reduces typing mistakes.
   */
  function onClick(e) {
    // Was a toggle button (or something inside it) clicked?
    const btn = e.target.closest('[data-auth-action="toggle-password"]');
    // Not our button, so ignore.
    if (!btn) return;
    // The password input this button controls, found through its data-target id.
    const input = document.getElementById(btn.dataset.target);
    // No such input, so stop.
    if (!input) return;
    // If it is currently hidden (type password) we are about to show it.
    const show = input.type === 'password';
    // Switch the input type between 'text' and 'password'.
    input.type = show ? 'text' : 'password';
    // Update the pressed state for assistive technology.
    btn.setAttribute('aria-pressed', String(show));
    // Update the accessible name so a screen reader says what the button will do next.
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    // Swap the eye icon (open or slashed).
    btn.innerHTML = `<i class="bi ${show ? 'bi-eye-slash' : 'bi-eye'}" aria-hidden="true"></i>`;
  }

  /**
   * Starts the auth UI. Called once by the router at startup.
   *
   * @param {{toast?: Function, onSignedUp?: Function}} [options] toast shows a message; onSignedUp is called after a successful sign-up.
   * @returns {void}
   *
   * Why: registers the document-level listeners that make the forms work.
   */
  function init(options = {}) {
    // Merge the supplied options over the defaults (object spread: later values win).
    opts = { ...opts, ...options };
    // Listen for form submits anywhere in the document.
    document.addEventListener('submit', onSubmit);
    // Listen for clicks (password toggle).
    document.addEventListener('click', onClick);
    // focusout fires when a field loses focus (unlike 'blur' it bubbles up, so one listener on document works). Validate then.
    document.addEventListener('focusout', (e) => revalidate(e, { onlyIfInvalid: false }));
    // The input event fires while typing; only clear errors that are now fixed.
    document.addEventListener('input', (e) => revalidate(e, { onlyIfInvalid: true }));
  }

  // Public API used by the router (app.js) and other modules: JT.authUI.*
  JT.authUI = { init, render, afterRender, isAuthRoute, titleFor, logo };
// Invoke the IIFE, passing the shared JT namespace. 'globalThis.JT = globalThis.JT || {}' reuses the existing
// object if another script made it, otherwise creates an empty one (globalThis works in browsers and Node).
})(globalThis.JT = globalThis.JT || {});
