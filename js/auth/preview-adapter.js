/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: a stand-in ("adapter") that implements the auth contract described in
 * auth-service.js using only the browser: localStorage / sessionStorage and the
 * Web Crypto API. It lets the sign-in, sign-up and sign-out screens work end to
 * end before any real backend exists.
 *
 * How it fits in the app (config -> service -> adapter):
 *   - auth-config.js registers it with JT.auth.use(JT.createPreviewAdapter()).
 *   - auth-service.js (JT.auth) calls its methods and normalises the results.
 *   - auth-ui.js never touches it directly.
 *   - It calls auth-validation.js (JT.authValidation) to re-check data.
 *
 * Security, honestly stated: THIS IS A LOCAL DEMO, NOT REAL AUTHENTICATION.
 * Accounts live in this browser's storage and the "session" is just a JSON
 * object saved there. Anyone who can open developer tools on this browser can
 * read, edit or delete it, or fake a session. Hashing the password makes the
 * demo behave realistically (wrong passwords are rejected, plain passwords are
 * not stored) but it does not make the app secure. A real adapter must verify
 * credentials on a server. The UI shows a "Preview mode" warning because
 * isProduction is false.
 *
 * Key concepts: dependency injection (storage, crypto and clock are parameters so
 * tests can pass fakes), PBKDF2 password hashing with a random salt, and
 * constant-time comparison.
 */
/**
 * preview-adapter.js: a LOCAL PREVIEW auth adapter for use until a real
 * authentication backend is connected.
 *
 * What it does:
 *   - keeps accounts and the current session in this browser's storage
 *   - stores a salted PBKDF2 hash of the password (never the password itself)
 *     so the sign-in form can show realistic "wrong password" errors
 *
 * What it does NOT do (and must not be presented as doing):
 *   - it is not a security boundary: anyone with access to this browser or its
 *     developer tools can read or change the stored data
 *   - it does not sync accounts between browsers or devices
 *   - it does not send password-reset emails
 *
 * Replace it with a real adapter before treating accounts as secure.
 * See js/auth/auth-service.js for the adapter contract.
 */
// IIFE (Immediately Invoked Function Expression): this function is defined and called at once, so the
// constants and helpers inside stay private to this file. The shared JT namespace arrives as the parameter JT.
(function (JT) {
  // 'use strict' enables strict mode: silent mistakes become thrown errors, which catches bugs early.
  'use strict';

  // Storage key names. Namespaced with 'jobtracker_auth_preview_' so they cannot clash with other data in localStorage.
  // Exported as JT.PREVIEW_AUTH_KEYS so tests can inspect the storage.
  const KEYS = { accounts: 'jobtracker_auth_preview_accounts', session: 'jobtracker_auth_preview_session' };
  // PBKDF2 work factor: the hash is recomputed 120000 times, which makes guessing passwords by brute force slower.
  const ITERATIONS = 120000;

  // Helper that builds a failure Result in the standard shape { ok: false, error: { code, message } }.
  // The message is optional; the service fills in a default text when it is undefined.
  const fail = (code, message) => ({ ok: false, error: { code, message } });

  // Converts raw bytes (ArrayBuffer) to a hex string: Uint8Array views the bytes, [...x] spreads them to an array,
  // each byte becomes base-16 text padded to 2 characters ('0a'), and join('') glues them together. Hex is easy to store in JSON.
  const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  // Reverse of toHex: hex.match(/.{2}/g) splits the string into pairs of characters (. is any char, {2} exactly two, g all matches),
  // parseInt(h, 16) converts each pair from base 16 to a number, and Uint8Array turns the list into bytes.
  const fromHex = (hex) => new Uint8Array(hex.match(/.{2}/g).map((h) => parseInt(h, 16)));

  /**
   * Factory that builds a preview adapter object.
   *
   * @param {object} [options] Dependencies, all optional and defaulting to the real browser objects.
   * @param {Storage} [options.local] Persistent storage (localStorage) for accounts and 'remember me' sessions.
   * @param {Storage} [options.session] Per-tab storage (sessionStorage) for sessions without 'remember me'.
   * @param {Crypto} [options.cryptoImpl] Web Crypto implementation (random numbers and PBKDF2).
   * @param {function(): Date} [options.now] Clock function, replaceable in tests.
   * @returns {object} Adapter with id, isProduction, init, signUp, signIn, signOut, onChange, requestPasswordReset.
   *
   * Why: passing the dependencies in (dependency injection) lets the unit tests run in Node with in-memory fakes.
   */
  function createPreviewAdapter({
    // Default: the browser's persistent storage.
    local = globalThis.localStorage,
    // Rename the 'session' option to sessionStore (destructuring with a new name) to avoid confusion with session objects.
    session: sessionStore = globalThis.sessionStorage,
    // Default: the Web Crypto object (in Node tests it is passed in explicitly).
    cryptoImpl = globalThis.crypto,
    // Default clock: a function so tests can supply a fixed time.
    now = () => new Date(),
  } = {}) {
    // '= {}' lets the function be called with no argument at all.
    // Shortcut to the validation module (looked up at creation time, so auth-validation.js must be loaded first).
    const V = JT.authValidation;

    // Safe read: gets a JSON string from storage and parses it into a value. Returns null if the key is missing, the JSON is
    // corrupt, or storage is blocked, so bad data cannot crash sign-in.
    const read = (store, key) => {
      // JSON.parse(null) gives null for a missing key; any exception is swallowed and null returned. '_' marks an unused catch variable.
      try { return JSON.parse(store.getItem(key)); } catch (_) { return null; }
    };
    // Safe write: serialises a value to JSON and stores it. Returns true on success, false if storage is full or blocked (private mode).
    const write = (store, key, value) => {
      // setItem can throw (quota or permissions), hence try/catch.
      try { store.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
    };
    // Safe delete of a key; any storage error is deliberately ignored.
    const remove = (store, key) => { try { store.removeItem(key); } catch (_) { /* ignore */ } };

    // Loads the accounts table: an object keyed by normalised email, one entry per registered user.
    const accounts = () => {
      // Read the stored accounts.
      const a = read(local, KEYS.accounts);
      // Use it only if it is a plain object (not null, not an array); otherwise start with an empty object. Guards against tampered or corrupt storage.
      return a && typeof a === 'object' && !Array.isArray(a) ? a : {};
    };

    // The SubtleCrypto interface used for hashing. It exists only on secure pages (https or localhost); '&&' avoids an error when cryptoImpl is missing.
    const subtle = cryptoImpl && cryptoImpl.subtle;

    /**
     * Derives a password hash with PBKDF2 (a deliberately slow key-derivation function).
     *
     * @param {string} password Plain password.
     * @param {string} saltHex Random salt as a hex string.
     * @returns {Promise<string>} The 256-bit hash as hex.
     *
     * Why: only the salted hash is stored, never the password. The salt makes equal passwords produce different hashes.
     */
    async function hashPassword(password, saltHex) {
      // TextEncoder converts text to bytes (UTF-8), which Web Crypto requires.
      const enc = new TextEncoder();
      // Import the password bytes as raw key material usable only for deriveBits (not extractable).
      const key = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
      // Run PBKDF2 with SHA-256, the salt bytes and 120000 iterations, asking for 256 bits. 'await' waits for the asynchronous crypto work.
      const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: ITERATIONS }, key, 256);
      // Convert the resulting bytes to hex text for storage and comparison.
      return toHex(bits);
    }

    /** Constant-time comparison of two hex strings of equal length. */
    /**
     * Compares two hash strings without stopping at the first difference.
     *
     * @param {string} a First hash.
     * @param {string} b Second hash.
     * @returns {boolean} True only if both are strings of equal length with identical characters.
     *
     * Why: a normal === can return early, and the tiny timing difference could leak information. Visiting every character avoids that.
     */
    function sameHash(a, b) {
      // Reject non-strings or different lengths straight away.
      if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
      // diff accumulates differences; it stays 0 only if all characters match.
      let diff = 0;
      // For each position XOR (^) the character codes (0 when equal) and OR (|=) the result into diff, with no early exit.
      for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
      // Equal only if no difference was recorded.
      return diff === 0;
    }

    /**
     * Builds a session object for a signed-in account.
     *
     * @param {{id: string, name: string, email: string}} account Stored account.
     * @returns {{user: object, issuedAt: string}} Session containing public user fields only.
     *
     * Why: deliberately leaves out the salt and hash so they never reach the UI.
     */
    function makeSession(account) {
      // Copy only id, name and email, and record the sign-in time as an ISO timestamp string.
      return { user: { id: account.id, name: account.name, email: account.email }, issuedAt: now().toISOString() };
    }

    /**
     * Saves the session either persistently or for the tab only.
     *
     * @param {object} s Session to store.
     * @param {boolean} remember True for localStorage (survives closing the browser), false for sessionStorage (cleared when the tab closes).
     * @returns {boolean} Whether the write succeeded.
     *
     * Why: implements the 'Keep me signed in on this device' checkbox.
     */
    function persistSession(s, remember) {
      // First clear any old session from persistent storage so only one copy exists.
      remove(local, KEYS.session);
      // And from the per-tab storage.
      remove(sessionStore, KEYS.session);
      // Write to the chosen store and return whether it worked.
      return write(remember ? local : sessionStore, KEYS.session, s);
    }

    /**
     * Builds the standard failure used when Web Crypto is missing.
     *
     * @returns {object} Failure Result with code 'unavailable'.
     *
     * Why: reporting the problem is safer than silently skipping password checks.
     */
    function unsupported() {
      // Explains that a secure page (https or localhost) is needed and suggests npm start.
      return fail('unavailable', 'Preview sign-in needs a secure page (https:// or http://localhost). Open the app through a local server, for example with npm start.');
    }

    // The adapter object returned to the service; its shape follows the contract in auth-service.js.
    return {
      // Identifier shown in JT.auth.mode().
      id: 'preview',
      // False tells the UI this is not a real backend, so it shows the Preview mode notice.
      isProduction: false,

      /**
       * Restores an existing session when the app starts.
       *
       * @returns {Promise<object|null>} The saved session or null.
       *
       * Why: lets a page refresh keep the user signed in.
       */
      async init() {
        // Look in the tab store first, then the persistent store. A session without a user email is invalid.
        const s = read(sessionStore, KEYS.session) || read(local, KEYS.session);
        // Nothing usable found.
        if (!s || !s.user || !s.user.email) return null;
        // Drop sessions whose account no longer exists in this browser.
        // Return the session only if the account is still in the accounts table.
        return accounts()[V.normalizeEmail(s.user.email)] ? s : null;
      },

      /**
       * Creates an account and signs the user in.
       *
       * @param {{name: string, email: string, password: string}} [details] Sign-up form values (default {} avoids a crash if omitted).
       * @returns {Promise<object>} Result with the new session, or a failure Result.
       *
       * Why: validates again here so the rules hold even if the UI is bypassed.
       */
      async signUp({ name, email, password } = {}) {
        // No Web Crypto means we cannot hash safely, so refuse.
        if (!subtle) return unsupported();
        // Re-run the shared validation (confirm is set equal to password since the UI already checked the match).
        const errors = V.validateSignUp({ name, email, password, confirm: password });
        // Name or email problem: return the first message. The generic 'unknown' code is used because the UI has no field-specific code for these.
        if (errors.name || errors.email) return fail('unknown', errors.name || errors.email);
        // Password problem uses the 'weak-password' code the UI understands.
        if (errors.password) return fail('weak-password', errors.password);
        // Normalise the email (trim and lowercase) to use as the unique key.
        const key = V.normalizeEmail(email);
        // Load all existing accounts.
        const all = accounts();
        // Email already registered: return 'email-in-use' (the service supplies the default message).
        if (all[key]) return fail('email-in-use');
        // Random 16-byte salt from the cryptographically secure generator, as hex.
        const salt = toHex(cryptoImpl.getRandomValues(new Uint8Array(16)));
        // Build the account record to store.
        const account = {
          // Random 8-byte id with a 'usr_' prefix, using a template literal.
          id: `usr_${toHex(cryptoImpl.getRandomValues(new Uint8Array(8)))}`,
          // Save the trimmed name; String() guards against non-string input.
          name: String(name).trim(),
          // Normalised email.
          email: key,
          // Per-account salt (stored so we can re-hash on sign-in).
          salt,
          // Salted PBKDF2 hash of the password (the plain password is never stored).
          hash: await hashPassword(password, salt),
          // Creation time as an ISO string.
          createdAt: now().toISOString(),
        };
        // Add or replace the account under its email key.
        all[key] = account;
        // Save the table; if storage is blocked report 'unavailable' with an explanation instead of pretending it worked.
        if (!write(local, KEYS.accounts, all)) return fail('unavailable', 'This browser blocked saving the account. Check that site storage is allowed.');
        // Create the session object (public fields only).
        const s = makeSession(account);
        // Sign-up always remembers the user (persistent storage).
        persistSession(s, true);
        // Return success with the session so the service can store it.
        return { ok: true, session: s };
      },

      /**
       * Checks credentials and signs the user in.
       *
       * @param {{email: string, password: string, remember?: boolean}} [details] Sign-in form values; remember defaults to true.
       * @returns {Promise<object>} Result with the session, or an 'invalid-credentials' failure.
       *
       * Why: the demo equivalent of asking a server to verify a password.
       */
      async signIn({ email, password, remember = true } = {}) {
        // Same crypto guard as sign-up.
        if (!subtle) return unsupported();
        // Look up the account by normalised email; undefined if there is none.
        const account = accounts()[V.normalizeEmail(email)];
        // Hash even when the account is missing so both failures take similar time.
        // Use the account's salt, or a dummy all-zero salt ('00' repeated 16 times) when the account does not exist.
        const salt = account ? account.salt : '00'.repeat(16);
        // Hash the entered password; String(password || '') handles empty or missing values.
        const hash = await hashPassword(String(password || ''), salt);
        // Same generic error for 'no such account' and 'wrong password' so an attacker cannot learn which emails are registered.
        if (!account || !sameHash(hash, account.hash)) return fail('invalid-credentials');
        // Success: build the session.
        const s = makeSession(account);
        // Store it persistently or per tab depending on the 'remember' choice.
        persistSession(s, remember);
        // Return success with the session.
        return { ok: true, session: s };
      },

      /**
       * Ends the session.
       *
       * @returns {Promise<object>} Always { ok: true }.
       *
       * Why: removing the saved session is all a local demo needs to do.
       */
      async signOut() {
        // Remove the session from persistent storage.
        remove(local, KEYS.session);
        // And from per-tab storage.
        remove(sessionStore, KEYS.session);
        // Report success.
        return { ok: true };
      },

      /** Follow sign-in and sign-out from other tabs of this browser. */
      /**
       * Subscribes to session changes made in other tabs.
       *
       * @param {function(object|null): void} callback Called with the refreshed session or null.
       * @returns {void}
       *
       * Why: if the user signs out in one tab, other tabs should notice.
       */
      onChange(callback) {
        // In Node (tests) there is no window object, so do nothing. typeof avoids a ReferenceError.
        if (typeof window === 'undefined') return;
        // The browser fires 'storage' events in OTHER tabs when localStorage changes.
        window.addEventListener('storage', (e) => {
          // Ignore changes to unrelated keys. A null key means the whole storage was cleared, which we do want to react to.
          if (e.key !== KEYS.session && e.key !== KEYS.accounts && e.key !== null) return;
          // Re-read the session (using 'this', which is the adapter because a normal method is used) and pass it to the callback.
          this.init().then(callback);
        });
      },

      /**
       * Pretends to start a password reset.
       *
       * @returns {Promise<{ok: boolean, delivered: boolean}>} Success with delivered false.
       *
       * Why: there is no email server in preview mode, so the UI must be told honestly that nothing was sent.
       */
      async requestPasswordReset() {
        // No email service exists in preview mode. Report honestly that nothing was sent.
        // ok true means the request was handled; delivered false tells the UI to show 'No email was sent'.
        return { ok: true, delivered: false };
      },
    };
  }

  // Export the factory so auth-config.js and the tests can build adapters.
  JT.createPreviewAdapter = createPreviewAdapter;
  // Export the storage keys so tests can check what was written.
  JT.PREVIEW_AUTH_KEYS = KEYS;
// Invoke the IIFE, passing the shared JT namespace. 'globalThis.JT = globalThis.JT || {}' reuses the existing
// object if another script made it, otherwise creates an empty one (globalThis works in browsers and Node).
})(globalThis.JT = globalThis.JT || {});
