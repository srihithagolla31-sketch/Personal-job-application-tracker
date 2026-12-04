/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * How these tests work: they use Node's built-in test runner (node:test) and
 * assert module, so there are no test libraries to install. 'npm test' runs
 * 'node --test', which finds files in tests/ and runs them.
 *
 * How browser code is tested in Node: the app files are plain browser scripts that
 * attach themselves to a global object called JT (an IIFE writes to
 * globalThis.JT). Here we simply require() each file; running it executes the
 * IIFE, which fills globalThis.JT. We then read JT back. No browser is needed
 * because these modules do not touch the DOM. Browser-only things (localStorage,
 * sessionStorage, Web Crypto) are replaced with in-memory fakes or Node's
 * webcrypto and passed into the adapter (dependency injection).
 *
 * What is covered: field validation, redirect safety (safeNext), the preview
 * adapter (sign-up, sign-in, remember-me, reset) and the JT.auth service (session
 * tracking, listeners, error handling). The UI file auth-ui.js is not covered here
 * because it needs a DOM.
 */
/**
 * Unit tests for the authentication layer: field validation, redirect safety,
 * the provider-agnostic service and the local preview adapter.
 * Run with:  npm test
 */
// node:test provides test(name, fn); each call registers one test case.
const test = require('node:test');
// Strict assert module: assert.equal uses === and deepEqual compares structure strictly. A failed assertion throws and fails the test.
const assert = require('node:assert/strict');
// Web Crypto as implemented by Node. The browser has crypto.subtle built in, but Node's global may not, so it is imported and injected into the adapter.
const { webcrypto } = require('node:crypto');

// Load the modules under test, in dependency order. require() runs each file, whose IIFE attaches itself to globalThis.JT. The template literal builds the path '../js/<name>.js'. forEach loops over the list for its side effects.
['utils', 'auth/auth-validation', 'auth/auth-service', 'auth/preview-adapter'].forEach((m) => require(`../js/${m}.js`));
// Read the shared JT namespace that the files above filled in.
const JT = globalThis.JT;
// Shortcut to the validation module.
const AV = JT.authValidation;

/**
 * Creates a tiny fake of the Storage API (localStorage / sessionStorage).
 *
 * @returns {{getItem: Function, setItem: Function, removeItem: Function, dump: Function}} In-memory store; dump() is an extra helper that returns everything stored.
 *
 * Why: tests run in Node where real browser storage does not exist, and a fresh store per test keeps tests independent.
 */
function memoryStore() {
  // A Map holds the key/value pairs.
  const map = new Map();
  // Return an object that has the same methods as real Storage.
  return {
    // getItem returns null for missing keys, just like the real API.
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    // setItem converts values to strings, like the real API (it stores only text).
    setItem: (k, v) => { map.set(k, String(v)); },
    // removeItem deletes a key.
    removeItem: (k) => { map.delete(k); },
    // Test-only helper: converts the Map into a plain object so tests can inspect (or search) all stored data.
    dump: () => Object.fromEntries(map),
  };
}

/**
 * Builds a fresh preview adapter wired to fake storage and Node's crypto.
 *
 * @returns {{adapter: object, local: object, session: object}} The adapter plus its two stores so tests can look inside.
 *
 * Why: every test starts from a clean, isolated state.
 */
function makeAdapter() {
  // Fake localStorage.
  const local = memoryStore();
  // Fake sessionStorage.
  const session = memoryStore();
  // Create the adapter, injecting the fakes (shorthand properties local and session; cryptoImpl is the renamed option).
  const adapter = JT.createPreviewAdapter({ local, session, cryptoImpl: webcrypto });
  // Return all three so tests can use them.
  return { adapter, local, session };
}

// A valid sign-up form reused by many tests. The mixed-case email checks normalisation.
const GOOD = { name: 'Asha Rao', email: 'Asha@Example.com', password: 'secret123', confirm: 'secret123' };

/* ---------- Validation ---------- */

// A test: name plus a function. The async or plain function body runs and any failed assert fails the test.
test('sign-up validation accepts a complete, valid form', () => {
  // deepEqual with {} means 'no errors', i.e. the form is valid.
  assert.deepEqual(AV.validateSignUp(GOOD), {});
});

// Each invalid field should produce its own message.
test('sign-up validation reports each problem on its own field', () => {
  // Feed several bad values at once: blank name, invalid email, too-short password, mismatched confirm.
  const errors = AV.validateSignUp({ name: ' ', email: 'not-an-email', password: 'short1', confirm: 'different' });
  // Name error.
  assert.equal(errors.name, AV.MESSAGES.nameRequired);
  // Email error.
  assert.equal(errors.email, AV.MESSAGES.emailInvalid);
  // Password length error.
  assert.equal(errors.password, AV.MESSAGES.passwordShort);
  // Confirm mismatch error.
  assert.equal(errors.confirm, AV.MESSAGES.confirmMismatch);
});

// Password strength rule.
test('passwords need a letter and a number', () => {
  // Only letters: rejected.
  assert.equal(AV.checkNewPassword('abcdefgh'), AV.MESSAGES.passwordWeak);
  // Only digits: rejected.
  assert.equal(AV.checkNewPassword('12345678'), AV.MESSAGES.passwordWeak);
  // Letters and digits: accepted (empty string means no error).
  assert.equal(AV.checkNewPassword('abcd1234'), '');
});

// Sign-in is less strict than sign-up.
test('sign-in only requires a valid email and a non-empty password', () => {
  // Valid email and any non-empty password give no errors.
  assert.deepEqual(AV.validateSignIn({ email: 'a@b.co', password: 'x' }), {});
  // Empty values flag both fields. Object.keys lists the invalid fields and sort() makes the order predictable for comparison.
  assert.deepEqual(Object.keys(AV.validateSignIn({ email: '', password: '' })).sort(), ['email', 'password']);
});

// Reset form only checks the email.
test('reset validation checks the email', () => {
  // A valid email gives no errors.
  assert.deepEqual(AV.validateReset({ email: 'a@b.co' }), {});
  // 'a@b' has no top-level domain, so it is invalid.
  assert.equal(AV.validateReset({ email: 'a@b' }).email, AV.MESSAGES.emailInvalid);
});

// Style rule for this project: messages must not contain em dashes.
test('user-facing auth messages contain no em dashes', () => {
  // Check every validation message. The second argument to assert.ok is the failure text, which shows which message broke the rule.
  Object.values(AV.MESSAGES).forEach((m) => assert.ok(!m.includes('—'), m));
  // Same check for the service's fallback messages.
  Object.values(JT.auth.FALLBACK_MESSAGES).forEach((m) => assert.ok(!m.includes('—'), m));
});

// safeNext prevents open-redirect attacks.
test('post-login redirect only allows in-app routes', () => {
  // Normal in-app route is kept.
  assert.equal(AV.safeNext('#/applications'), '#/applications');
  // A route with an id and dashes is kept.
  assert.equal(AV.safeNext('#/app/APP-1001'), '#/app/APP-1001');
  // A full external URL is replaced by the dashboard.
  assert.equal(AV.safeNext('https://evil.example'), '#/dashboard');
  // A protocol-relative URL (//host) is also blocked.
  assert.equal(AV.safeNext('//evil.example'), '#/dashboard');
  // The login screen itself is not allowed (avoids loops).
  assert.equal(AV.safeNext('#/login'), '#/dashboard');
  // A javascript: URL (script injection) is blocked.
  assert.equal(AV.safeNext('javascript:alert(1)'), '#/dashboard');
  // Empty input falls back to the dashboard.
  assert.equal(AV.safeNext(''), '#/dashboard');
});

/* ---------- Preview adapter ---------- */

// async test: it awaits Promises from the adapter.
test('preview: sign up creates a session and never stores the plain password', async () => {
  // Fresh adapter and store.
  const { adapter, local } = makeAdapter();
  // Sign up with the good form.
  const res = await adapter.signUp(GOOD);
  // Sign-up should succeed.
  assert.equal(res.ok, true);
  // Email is stored lower-case.
  assert.equal(res.session.user.email, 'asha@example.com');
  // Name is stored trimmed.
  assert.equal(res.session.user.name, 'Asha Rao');
  // Convert everything saved in localStorage to text...
  const raw = JSON.stringify(local.dump());
  // ...and prove the plain password is not in it. The message shows if the check fails.
  assert.ok(!raw.includes(GOOD.password), 'password must not be stored');
  // init() restores the same session that sign-up created.
  assert.deepEqual(await adapter.init(), res.session);
});

// Duplicate emails are rejected regardless of letter case.
test('preview: duplicate emails are rejected case-insensitively', async () => {
  // Fresh adapter.
  const { adapter } = makeAdapter();
  // First sign-up.
  await adapter.signUp(GOOD);
  // Second sign-up with the same email in different case (spread copies GOOD and overrides email).
  const again = await adapter.signUp({ ...GOOD, email: 'asha@EXAMPLE.com' });
  // It must fail.
  assert.equal(again.ok, false);
  // With the right error code.
  assert.equal(again.error.code, 'email-in-use');
});

// Wrong password and unknown email must give the SAME error, so attackers cannot discover which emails exist.
test('preview: sign in checks the password and uses one generic error', async () => {
  // Fresh adapter.
  const { adapter } = makeAdapter();
  // Create the account.
  await adapter.signUp(GOOD);
  // Sign out so we start signed out.
  await adapter.signOut();
  // No session after sign-out.
  assert.equal(await adapter.init(), null);

  // Right email, wrong password.
  const wrong = await adapter.signIn({ email: GOOD.email, password: 'wrongpass1' });
  // Email that was never registered.
  const unknown = await adapter.signIn({ email: 'nobody@example.com', password: 'whatever1' });
  // First failure code.
  assert.equal(wrong.error.code, 'invalid-credentials');
  // Second failure code is identical.
  assert.equal(unknown.error.code, 'invalid-credentials');

  // Correct credentials; the email has stray spaces and capitals, testing normalisation.
  const ok = await adapter.signIn({ email: ' ASHA@example.com ', password: GOOD.password });
  // Should succeed.
  assert.equal(ok.ok, true);
  // And the session holds the account name.
  assert.equal(ok.session.user.name, 'Asha Rao');
});

// Remember-me off must keep the session in sessionStorage only.
test('preview: "keep me signed in" off keeps the session out of localStorage', async () => {
  // Get the adapter and both stores.
  const { adapter, local, session } = makeAdapter();
  // Create an account.
  await adapter.signUp(GOOD);
  // Sign out.
  await adapter.signOut();
  // Sign in with remember: false.
  await adapter.signIn({ email: GOOD.email, password: GOOD.password, remember: false });
  // Persistent storage must hold no session.
  assert.equal(local.getItem(JT.PREVIEW_AUTH_KEYS.session), null);
  // Per-tab storage must hold one.
  assert.ok(session.getItem(JT.PREVIEW_AUTH_KEYS.session));
});

// Password reset must be honest.
test('preview: password reset reports that no email was delivered', async () => {
  // The adapter has no email server, so delivered must be false.
  const { adapter } = makeAdapter();
  assert.deepEqual(await adapter.requestPasswordReset({ email: GOOD.email }), { ok: true, delivered: false });
});

// The adapter must enforce rules itself.
test('preview: weak passwords are refused even if the UI is bypassed', async () => {
  // Fresh adapter.
  const { adapter } = makeAdapter();
  // A password with no digit is rejected even though no UI is involved.
  const res = await adapter.signUp({ ...GOOD, password: 'password' });
  // Expect the 'weak-password' error code.
  assert.equal(res.error.code, 'weak-password');
});

// Without Web Crypto the adapter must refuse, not silently skip password hashing.
test('preview: reports unavailable when Web Crypto is missing instead of skipping checks', async () => {
  // Pass an empty object as cryptoImpl so subtle is missing.
  const adapter = JT.createPreviewAdapter({ local: memoryStore(), session: memoryStore(), cryptoImpl: {} });
  // Try to sign in.
  const res = await adapter.signIn({ email: GOOD.email, password: GOOD.password });
  // Expect 'unavailable'.
  assert.equal(res.error.code, 'unavailable');
});

/* ---------- Service ---------- */

// Tests JT.auth, the provider-neutral service.
test('service: tracks the session and notifies listeners', async () => {
  // Create an adapter.
  const { adapter } = makeAdapter();
  // Register it as the active provider.
  JT.auth.use(adapter);
  // With no saved session, init gives null.
  assert.equal(await JT.auth.init(), null);
  // Array that will record each session change.
  const seen = [];
  // Subscribe; the callback stores the email or null. 'off' is the unsubscribe function.
  const off = JT.auth.onChange((s) => seen.push(s ? s.user.email : null));
  // Sign up, which signs the user in.
  await JT.auth.signUp(GOOD);
  // The service reports signed in.
  assert.equal(JT.auth.isSignedIn(), true);
  // Sign out.
  await JT.auth.signOut();
  // The service reports signed out.
  assert.equal(JT.auth.isSignedIn(), false);
  // Listeners saw exactly: the signed-in email, then null.
  assert.deepEqual(seen, ['asha@example.com', null]);
  // The preview adapter is not production.
  assert.equal(JT.auth.isProduction(), false);
  // Unsubscribe so later tests are not affected.
  off();
});

// A broken adapter must not crash the app.
test('service: adapter exceptions become a safe error result', async () => {
  // Register a fake adapter whose signIn throws an Error.
  JT.auth.use({ id: 'broken', init: async () => null, signIn: async () => { throw new Error('boom'); } });
  // Initialise the service.
  await JT.auth.init();
  // Attempt sign-in; the service catches the exception.
  const res = await JT.auth.signIn({ email: 'a@b.co', password: 'x' });
  // It returns a failure Result instead of throwing.
  assert.equal(res.ok, false);
  // The code is the safe 'unknown'.
  assert.equal(res.error.code, 'unknown');
  // No session was created.
  assert.equal(JT.auth.isSignedIn(), false);
  // This fake adapter has no requestPasswordReset method...
  const missing = await JT.auth.requestPasswordReset({ email: 'a@b.co' });
  // ...so the service returns the 'unavailable' error.
  assert.equal(missing.error.code, 'unavailable');
});
