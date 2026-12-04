/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: JT.auth is the provider-neutral "front door" for authentication. It
 * holds the current session in memory, tells listeners when it changes, and
 * forwards sign-in / sign-up / sign-out / reset calls to whichever adapter was
 * registered with use().
 *
 * How it fits in the app (config -> service -> adapter):
 *   - auth-config.js picks an adapter and registers it via JT.auth.use(adapter).
 *   - THIS file (the service) wraps the adapter: it normalises errors, converts
 *     thrown exceptions into plain result objects and keeps the session.
 *   - preview-adapter.js (or a future real adapter) does the actual work.
 *   - auth-ui.js (screens) and app.js (route guards) call only JT.auth, never
 *     the adapter, and auth-validation.js (field rules) is kept separate.
 *
 * Key concepts:
 *   - Adapter pattern: one stable interface (the contract below) so the backend
 *     can be swapped without touching the UI.
 *   - Result object: functions return { ok: true } or { ok: false, error } instead
 *     of throwing, so UI code can handle failures with a simple if.
 *   - Observer pattern: onChange(fn) lets other code react to session changes.
 *
 * Security note: this layer does not authenticate anyone by itself. The security
 * of the app depends entirely on the adapter. The only adapter shipped today is
 * the local preview demo, which is not real authentication.
 */
/**
 * auth-service.js: the single entry point the app uses for authentication.
 *
 * The app never talks to a provider directly. It calls JT.auth, and JT.auth
 * forwards to whichever adapter is registered. To connect a real backend
 * (your own API, Firebase, Supabase, Auth0, Clerk, Cognito, ...), write an
 * adapter with the methods below and register it in js/auth/auth-config.js.
 *
 * Adapter contract (every method returns a Promise):
 *   id                      string, e.g. 'preview', 'firebase', 'custom-api'
 *   isProduction            boolean, false for anything that is not a real backend
 *   init()                  -> Session | null      restore an existing session
 *   signIn({ email, password, remember })   -> Result
 *   signUp({ name, email, password })        -> Result
 *   signOut()               -> Result
 *   requestPasswordReset({ email })          -> Result & { delivered: boolean }
 *   onChange(callback)      optional; call callback(Session | null) when the
 *                           provider changes the session (expiry, other tab)
 *
 * Session: { user: { id, name, email }, issuedAt }
 * Result:  { ok: true, session? } | { ok: false, error: { code, message } }
 *
 * Error codes the UI understands: invalid-credentials, email-in-use,
 * weak-password, rate-limited, network, unavailable, unknown.
 */
// IIFE (Immediately Invoked Function Expression): this function is defined and called at once, so the
// constants and helpers inside stay private to this file. The shared JT namespace arrives as the parameter JT.
(function (JT) {
  // 'use strict' enables strict mode: silent mistakes become thrown errors, which catches bugs early.
  'use strict';

  // Friendly default messages keyed by error code. Used when an adapter reports a code without text,
  // and exported so the UI can show a generic 'unknown' message.
  const FALLBACK_MESSAGES = {
    // Wrong email or password. One generic text for both cases so we do not reveal which emails have accounts.
    'invalid-credentials': 'Email or password is incorrect.',
    // Sign-up attempted with an email that is already registered.
    'email-in-use': 'An account with this email already exists. Sign in instead.',
    // Password rejected as too weak.
    'weak-password': 'Choose a stronger password.',
    // Too many attempts in a short time (rate limiting).
    'rate-limited': 'Too many attempts. Wait a moment and try again.',
    // Network failure. The key 'network' needs no quotes because it is a valid identifier.
    network: 'We could not reach the server. Check your connection and try again.',
    // Provider is not available (for example no adapter or no Web Crypto support).
    unavailable: 'Sign-in is not available right now.',
    // Catch-all for anything unexpected.
    unknown: 'Something went wrong. Please try again.',
  };

  // The currently registered adapter (the provider). null means none registered yet. 'let' because it is reassigned in use().
  let adapter = null;
  // The current session ({ user, issuedAt }) or null when signed out. Kept in memory as the single source of truth for the UI.
  let session = null;
  // True once init() has finished restoring any saved session, so route guards know whether to trust isSignedIn().
  let ready = false;
  // A Set (a collection with no duplicates) of callback functions to notify whenever the session changes.
  const listeners = new Set();

  /**
   * Stores a new session and notifies every listener.
   *
   * @param {object|null} next Session object ({ user, issuedAt }) or null to sign out.
   * @returns {void}
   *
   * Why: every code path that changes the session goes through here, so listeners
   * (such as the navigation bar) are always told, and a malformed session without a
   * user can never be stored.
   */
  function setSession(next) {
    // Accept the session only if it has a user object; anything else (null, undefined, broken data) becomes null.
    session = next && next.user ? next : null;
    // Call each listener with the new session. try/catch around each one so a single faulty listener cannot stop the
    // others from being notified; the error is logged instead.
    listeners.forEach((fn) => { try { fn(session); } catch (err) { console.error(err); } });
  }

  /**
   * Converts any error into the standard { code, message } shape the UI understands.
   *
   * @param {object} err Error or error-like object, possibly undefined.
   * @returns {{code: string, message: string}} Always a known code plus a readable message.
   *
   * Why: adapters are written by different people and may return odd errors; the UI
   * should only ever see the documented codes.
   */
  function normalizeError(err) {
    // Keep the adapter's code only if it exists AND is one we have a message for; otherwise use 'unknown'.
    // 'err && err.code' guards against err being undefined or null.
    const code = (err && err.code && FALLBACK_MESSAGES[err.code]) ? err.code : 'unknown';
    // Prefer the adapter's own message; if there is none, fall back to our default text for that code.
    return { code, message: (err && err.message) || FALLBACK_MESSAGES[code] };
  }

  /** Wraps every adapter call so a thrown error or a rejected promise becomes a Result. */
  /**
   * Safely invokes a named method on the active adapter.
   *
   * @param {string} method Name of the adapter method, such as 'signIn'.
   * @param {object} [payload] Data passed to that method.
   * @returns {Promise<object>} The adapter's success result, or { ok: false, error }.
   *
   * Why: gives all service functions the same error handling in one place.
   * 'async' means the function returns a Promise and may use 'await' inside.
   */
  async function call(method, payload) {
    // If no adapter is registered, or it lacks this method, report 'unavailable' instead of crashing.
    if (!adapter || typeof adapter[method] !== 'function') {
      // Return a failure Result in the standard shape.
      return { ok: false, error: normalizeError({ code: 'unavailable' }) };
    }
    // try/catch: handles errors thrown by the adapter, and promise rejections because 'await' turns them into throws.
    try {
      // 'await' pauses this function until the adapter's Promise settles; the adapter is called with the payload.
      const res = await adapter[method](payload);
      // If the adapter reported success, pass its result straight through.
      if (res && res.ok) return res;
      // Otherwise it reported a failure (or returned nothing); normalise whatever error it gave.
      return { ok: false, error: normalizeError(res && res.error) };
    } catch (err) {
      // An exception or rejected promise lands here.
      // Log the technical details to the browser console for developers. A template literal (backticks) inserts the method name.
      console.error(`[auth] ${method} failed`, err);
      // Hand the UI a safe, normalised error: keep the error if it has a code, otherwise use 'unknown' so internal details never leak.
      return { ok: false, error: normalizeError(err && err.code ? err : { code: 'unknown' }) };
    }
  }

  /**
   * Registers the adapter that all later calls will use.
   *
   * @param {object} nextAdapter An object that follows the adapter contract above.
   * @returns {void}
   *
   * Why: this is the plug-in point called from auth-config.js. Resetting ready and
   * session ensures nothing from a previous provider carries over.
   */
  function use(nextAdapter) {
    // Remember the new provider.
    adapter = nextAdapter;
    // It has not restored a session yet, so we are not ready until init() runs.
    ready = false;
    // Forget any session that belonged to a previous adapter.
    session = null;
  }

  /**
   * Starts the service: restores a saved session (if any) and subscribes to external session changes.
   *
   * @returns {Promise<object|null>} The restored session, or null when signed out.
   *
   * Why: called once at app start so a page refresh keeps the user signed in.
   */
  async function init() {
    // No adapter: nothing to restore, mark ready and return null.
    if (!adapter) { ready = true; return null; }
    // try/catch so a broken adapter cannot stop the whole app from starting.
    try {
      // Ask the adapter for an existing session (awaiting the Promise) and store it, which also notifies listeners.
      setSession(await adapter.init());
    } catch (err) {
      // Restoring failed.
      // Log for developers.
      console.error('[auth] could not restore session', err);
      // Fall back to signed-out state.
      setSession(null);
    }
    // If the adapter supports change notifications (optional), forward them to setSession, e.g. when the user signs out in another tab.
    if (typeof adapter.onChange === 'function') adapter.onChange((s) => setSession(s));
    // Initialisation finished.
    ready = true;
    // Return the session so the caller can decide where to route.
    return session;
  }

  /**
   * Signs a user in through the adapter.
   *
   * @param {{email: string, password: string, remember?: boolean}} payload Credentials.
   * @returns {Promise<object>} Result object; on success it contains the session.
   *
   * Why: the UI calls this and never the adapter.
   */
  async function signIn(payload) {
    // Run the adapter's signIn through the safe wrapper.
    const res = await call('signIn', payload);
    // Only on success store the session (this also notifies listeners).
    if (res.ok) setSession(res.session);
    // Return the Result so the UI can show errors or continue.
    return res;
  }

  /**
   * Creates an account through the adapter.
   *
   * @param {{name: string, email: string, password: string}} payload New account details.
   * @returns {Promise<object>} Result object; session is present if the provider signs the user in directly.
   *
   * Why: separate from signIn because some providers require email confirmation first.
   */
  async function signUp(payload) {
    // Run the adapter's signUp through the safe wrapper.
    const res = await call('signUp', payload);
    // On success store the session. 'res.session || null' handles providers that return no session (email confirmation needed).
    if (res.ok) setSession(res.session || null);
    // Return the Result to the caller.
    return res;
  }

  /**
   * Signs the user out.
   *
   * @returns {Promise<object>} The adapter's Result.
   *
   * Why: always clears the local session so protected screens never stay visible.
   */
  async function signOut() {
    // Ask the adapter to end its session (clear storage, revoke tokens, and so on).
    const res = await call('signOut');
    // Clear the local view of the session even if the provider call failed,
    // so the user is never left looking at protected screens.
    // Clear the in-memory session no matter what the adapter returned (also notifies listeners).
    setSession(null);
    // Return the adapter's Result.
    return res;
  }

  // Arrow function that starts a password reset for { email }. It just forwards through call() so errors are normalised.
  // The result includes 'delivered' so the UI can say honestly whether an email was sent.
  const requestPasswordReset = (payload) => call('requestPasswordReset', payload);

  // Publish the service on the shared JT namespace as JT.auth, so other files can call JT.auth.signIn(...) and so on.
  JT.auth = {
    // Shorthand properties: expose the functions defined above under their own names.
    use, init, signIn, signUp, signOut, requestPasswordReset,
    // Returns the current session object or null.
    getSession: () => session,
    // Returns just the user object, or null when signed out. The ternary '? :' is a compact if/else.
    getUser: () => (session ? session.user : null),
    // Boolean(session) converts the session (object or null) into true/false.
    isSignedIn: () => Boolean(session),
    // Whether init() has finished.
    isReady: () => ready,
    // Which adapter is active ('preview', etc.), or 'none'. Used by the UI to show a mode label.
    mode: () => (adapter ? adapter.id : 'none'),
    // True only for a real backend. The UI uses this to show the 'Preview mode' warning when it is false.
    isProduction: () => Boolean(adapter && adapter.isProduction),
    // Subscribe to session changes. Adds the callback to the Set and returns an 'unsubscribe' function that removes it.
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
    // Exported so the UI and tests can reuse the same messages.
    FALLBACK_MESSAGES,
  };
// Invoke the IIFE, passing the shared JT namespace. 'globalThis.JT = globalThis.JT || {}' reuses the existing
// object if another script made it, otherwise creates an empty one (globalThis works in browsers and Node).
})(globalThis.JT = globalThis.JT || {});
