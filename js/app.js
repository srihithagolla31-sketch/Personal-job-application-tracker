/*
 * ============================================================================
 * FILE OVERVIEW: js/app.js  (the controller: the "brain" of JobTrack)
 * ============================================================================
 * Purpose:
 *   This is the main controller. It boots the app, owns the in-memory state,
 *   listens to every click / key / form submit, decides which screen to show
 *   (hash routing), asks the view layer to produce HTML, and writes data
 *   changes to localStorage through the storage module.
 *
 * How it fits into the app (MVC-style split, all modules hang off the global JT):
 *   - Model / pure logic : JT.applications (create/update/delete records),
 *                          JT.followUps, JT.filters, JT.analytics, JT.game,
 *                          JT.validation, JT.io (CSV/JSON import/export).
 *   - Persistence        : JT.storage (localStorage wrapper), JT.auth (sign-in).
 *   - View               : JT.views (functions that return HTML strings),
 *                          JT.authUI (login/sign-up screens).
 *   - Effects            : JT.fx (sound / shake), JT.motion (animations),
 *                          JT.world (animated background scene).
 *   - This file (JT.app) is the glue: it CALLS all of the above, and is itself
 *     started from index.html where this script is loaded last.
 *
 * Key concepts to explain to a mentor:
 *   1. One-way data flow: user action -> pure function returns a NEW apps array
 *      -> commit() saves it and updates state -> render() redraws the screen.
 *      Nothing is edited in place and metrics are re-derived on every render.
 *   2. Hash routing: the URL fragment (#/dashboard, #/applications ...) picks the
 *      screen; the 'hashchange' event triggers onRoute() -> render().
 *   3. Event delegation: instead of attaching listeners to every button, ONE
 *      listener on document inspects e.target.closest('[data-action]') and
 *      dispatches to handleAction(). It keeps working after innerHTML re-renders.
 *   4. Defence in depth: user text is escaped (esc) before going into HTML, and
 *      every user-facing operation is wrapped in try/catch with a toast message.
 */
/**
 * app.js: controller: routing, rendering, events, modals, game feedback.
 * Data flows one way: action → pure function (applications/follow-ups) →
 * commit() → storage → render(). Every metric is re-derived on render.
 */
// IIFE (Immediately Invoked Function Expression): this whole file is one function that is
// defined and called right away. It keeps every variable below PRIVATE (nothing leaks onto window).
// The JT namespace object is passed in from the last line of the file, so other modules are reachable via JT.
(function (JT) {
  // Strict mode: makes silent mistakes (undeclared variables, etc.) throw real errors, so bugs surface early.
  'use strict';

  // Short local aliases for the other modules. They are looked up once here so the code below stays readable.
  // U = general helpers (dates, ids, escaping, debounce, plurals).
  const U = JT.utils;
  // V = the view layer: functions that take data and return HTML strings.
  const V = JT.views;
  // A = application business logic: create / update / delete / find records (pure functions).
  const A = JT.applications;
  // FU = follow-up business logic: schedule, complete and clear follow-up reminders.
  const FU = JT.followUps;
  // FX = sound and shake feedback effects (see js/fx.js).
  const FX = JT.fx;
  // S = storage layer that reads and writes localStorage (see js/storage.js).
  const S = JT.storage;
  // esc turns characters like < and & into safe HTML entities. We use it on ALL user text before putting it in innerHTML to prevent XSS (script injection).
  const esc = U.escapeHtml;
  // Tiny jQuery-style helper: $('#id') returns the first element matching a CSS selector. Arrow function with a default parameter: if no root is given it searches the whole document.
  const $ = (sel, root = document) => root.querySelector(sel);
  // today() returns today's date as an ISO string like '2026-12-04'. It is a function (not a constant) so it is always fresh, even if the tab stays open past midnight.
  const today = () => U.todayISO();

  // The single in-memory "store" for the whole app. Views never change it directly; only the controller functions below do.
  // (The fields are explained one per line.)
  const state = {
    // All job application records currently loaded (the source of truth while the app runs).
    apps: [],
    // User preferences (sound, reduced motion, list view, sort, name...). Starts from a COPY of the defaults (object spread) so the defaults are never mutated.
    settings: { ...S.DEFAULT_SETTINGS },
    // Gamification progress: which achievements are unlocked (id -> timestamp) and the last level shown, so we only celebrate new ones.
    game: { unlocked: {}, lastLevel: 1 },
    // The current parsed URL route: screen name, optional id parameter, and query-string params (URLSearchParams parses ?a=b).
    route: { name: '', param: null, query: new URLSearchParams() },
    // Temporary UI-only state that is not saved: current list filters, calendar month shown/selected day, and the contacts search text.
    ui: { filters: { ...JT.filters.DEFAULT_FILTERS }, calMonth: null, calSelected: null, contactQuery: '' },
    // Id of the application being edited in the form modal, or null when adding a new one.
    editingId: null,
    // Id of an element to focus after the next route change (used so '/' can jump to the search box on another page).
    pendingFocus: null,
    // True until boot() has finished its async start-up work.
    booting: true,
    // True while a sign-out is in progress so the auth-change listener doesn't show a misleading 'session ended' redirect.
    signingOut: false,
    // Result of loading saved data, held until the user is on a protected screen so notices (corrupt data, seeded sample data) appear in the right place.
    pendingLoadInfo: null,
    // Command palette (Ctrl+K) state: the list of matching commands and which one is highlighted.
    palette: { items: [], index: 0 },
  };
  // Holds the Bootstrap Modal instances (app form, confirm, follow-up, level-up, palette, shortcuts), created once in boot().
  const modals = {};

  /* ======================= Feedback ======================= */

  // Maps a toast 'tone' to a Bootstrap Icons class so each notification type gets a matching icon.
  const TOAST_ICONS = {
    success: 'bi-check-circle-fill', danger: 'bi-x-octagon-fill', warning: 'bi-exclamation-triangle-fill',
    info: 'bi-info-circle-fill', achieve: 'bi-trophy-fill',
  };

  /**
   * Shows a small notification ("toast") in the corner of the screen.
   * @param {string} message - text (or HTML if opts.html is true) to show.
   * @param {string} [tone='success'] - 'success' | 'danger' | 'warning' | 'info' | 'achieve'; sets colour and icon.
   * @param {Object} [opts] - { action: {label, run} adds a button (e.g. Undo), timeout: ms before auto-close, html: message is trusted HTML }.
   * @returns {void}
   * Why: gives immediate, non-blocking feedback after every user action, and Undo where it is safe.
   * The parameter is destructured with defaults, so every option is optional.
   */
  function toast(message, tone = 'success', { action, timeout = 4200, html = false } = {}) {
    // The container element in index.html that holds all visible toasts.
    const stack = $('#toasts');
    // Create a new, not yet attached, <div> for this toast.
    const el = document.createElement('div');
    // Set its CSS classes; a template literal builds the tone-specific class name.
    el.className = `jt-toast tone-${tone}`;
    // Accessibility: 'alert' makes screen readers announce errors immediately; 'status' is announced politely.
    el.setAttribute('role', tone === 'danger' ? 'alert' : 'status');
    // Fill the toast's HTML (a multi-line template literal). The message is escaped with esc() unless the caller
    // passed html:true (only done with text we built ourselves and already escaped). The optional action button
    // uses a nested template literal with a ternary ('' when there is no action). The close button has an aria-label for screen readers.
    el.innerHTML = `<i class="bi ${TOAST_ICONS[tone] || TOAST_ICONS.info}" aria-hidden="true"></i>
      <div class="jt-toast-body">${html ? message : esc(message)}</div>
      ${action ? `<button type="button" class="btn btn-sm btn-toast-action">${esc(action.label)}</button>` : ''}
      <button type="button" class="btn-close" aria-label="Dismiss notification"></button>`;
    // Give the toast a unique data-flip id so the FLIP animation (js/motion.js) can slide the remaining toasts smoothly when one is removed.
    el.dataset.flip = U.uid('toast');
    // Guard flag so close() only runs once (the timer and a click could both try to close it).
    let closed = false;
    // close(): fades the toast out and removes it from the DOM. A closure: it remembers el, stack and closed.
    const close = () => {
      // Already closing? Do nothing.
      if (closed) return;
      // Mark as closing so a second call is ignored.
      closed = true;
      // Play the fade-out; the callback runs when it finishes (or immediately if motion is off).
      JT.motion.toastOut(el, () => {
        // FLIP 'First': remember where every toast is now.
        const before = JT.motion.capture(stack);
        // Remove this toast from the page.
        el.remove();
        // FLIP 'Last/Invert/Play': animate the remaining toasts from their old spots to their new ones.
        JT.motion.flip(stack, before, { enterNew: false });
      });
    };
    // Clicking the X closes the toast.
    el.querySelector('.btn-close').addEventListener('click', close);
    // If an action button exists, clicking it closes the toast and then runs the action (e.g. Undo).
    if (action) el.querySelector('.btn-toast-action').addEventListener('click', () => { close(); action.run(); });
    // Snapshot toast positions before adding the new one, so existing toasts slide instead of jumping.
    const beforeStack = JT.motion.capture(stack);
    // Add the new toast to the page.
    stack.appendChild(el);
    // Cap the stack at 4 toasts: remove the oldest (first child) until only 4 remain.
    while (stack.children.length > 4) stack.firstElementChild.remove();
    // Animate existing toasts to make room for the new one.
    JT.motion.flip(stack, beforeStack, { enterNew: false });
    // Fade/slide the new toast in.
    JT.motion.toastIn(el);
    // Auto-dismiss after the timeout; toasts with an action button stay 3 seconds longer so people can click it.
    setTimeout(close, action ? timeout + 3000 : timeout);
  }

  /**
   * Shows the shared "Are you sure?" modal and waits for the answer.
   * @param {Object} cfg - { title, message, confirmLabel='Delete', tone='danger', icon } texts and Bootstrap colour/icon for the dialog.
   * @returns {Promise<boolean>} resolves true if the user confirmed, false if they cancelled or closed it.
   * Why: wrapping a modal in a Promise lets callers simply write `if (await confirmDialog(...))`.
   */
  function confirmDialog({ title, message, confirmLabel = 'Delete', tone = 'danger', icon = 'bi-exclamation-triangle' }) {
    // A Promise is a value that arrives later. We call resolve(true/false) once the modal has closed, which makes the dialog awaitable.
    return new Promise((resolve) => {
      // The modal element defined in index.html.
      const el = $('#confirmModal');
      // The confirm button inside it.
      const ok = $('#confirmOk');
      // Set the title (textContent is safe: it never parses HTML).
      $('#confirmTitle').textContent = title;
      // Set the message text.
      $('#confirmMsg').textContent = message;
      // Label the confirm button (e.g. 'Delete application').
      ok.textContent = confirmLabel;
      // Colour the button using a Bootstrap class such as btn-danger or btn-warning.
      ok.className = `btn btn-${tone}`;
      // Colour the icon bubble to match the tone.
      $('#confirmIcon').className = `confirm-icon tone-${tone}`;
      // Insert the icon element (icon class comes from our code, not from user input).
      $('#confirmIcon').innerHTML = `<i class="bi ${icon}" aria-hidden="true"></i>`;
      // Default answer is 'no' so closing the dialog any other way counts as cancel.
      let result = false;
      // Confirm clicked: remember 'yes' and hide the modal. The promise resolves later in onHidden.
      const onOk = () => { result = true; modals.confirm.hide(); };
      // Runs after the modal has fully closed (Bootstrap fires 'hidden.bs.modal').
      const onHidden = () => {
        // Clean up the click listener so repeated dialogs don't stack handlers.
        ok.removeEventListener('click', onOk);
        // Clean up this listener too.
        el.removeEventListener('hidden.bs.modal', onHidden);
        // Finally settle the promise with true or false.
        resolve(result);
      };
      // Wire up the confirm button.
      ok.addEventListener('click', onOk);
      // Wire up the close event.
      el.addEventListener('hidden.bs.modal', onHidden);
      // Once visible, focus the SAFE button (Cancel) so pressing Enter doesn't accidentally delete. { once: true } auto-removes this listener after one run.
      el.addEventListener('shown.bs.modal', () => $('#confirmCancel').focus(), { once: true });
      // Open the modal.
      modals.confirm.show();
    });
  }

  /* ======================= State changes ======================= */

  // Computes the gamification 'player' (xp, level, rank) from the current applications. Derived, never stored.
  const getPlayer = () => JT.game.getPlayer(state.apps, today());

  /**
   * The single place where application data changes are applied.
   * @param {Object[]} nextApps - the NEW full applications array produced by a pure function.
   * @param {Object} [opts] - { message, tone, action, celebrateOffer, flash }: toast text/colour/Undo, offer celebration, id of row to flash.
   * @returns {void}
   * Why: guarantees every change follows the same steps: update state -> save -> toast -> re-render -> game checks.
   */
  function commit(nextApps, { message, tone = 'success', action, celebrateOffer = false, flash } = {}) {
    // Player stats BEFORE the change, to compute how much XP this action earned.
    const before = getPlayer();
    // Replace the in-memory list with the new array.
    state.apps = nextApps;
    // Persist to localStorage; returns { ok } instead of throwing, so we can show a friendly error.
    const saved = S.saveApplications(nextApps);
    // Saving failed (storage full or blocked): tell the user.
    if (!saved.ok) {
      // Long error toast (9 seconds) because losing data is serious.
      toast("We couldn't save your changes in this browser. Please try again. Your latest changes may not have been stored.", 'danger', { timeout: 9000 });
    }
    // Player stats AFTER the change.
    const after = getPlayer();
    // XP earned by this action (can be 0 or negative).
    const gained = after.xp - before.xp;
    // Only show a toast when the caller supplied a message.
    if (message) {
      // Optional '+N XP' badge, only when XP went up.
      const xpNote = gained > 0 ? ` <span class="xp-hint text-muted">+${gained} XP</span>` : '';
      // Escape the message, append the (trusted) XP badge, and show it as HTML.
      toast(`${esc(message)}${xpNote}`, tone, { action, html: true });
    }
    // Play the XP chirp when XP was earned (only audible if sound is enabled).
    if (gained > 0) FX.sound('xp');
    // A job OFFER was recorded: play the offer jingle and shake the background scene.
    if (celebrateOffer) { FX.sound('offer'); JT.world.quake(); }
    // Redraw the screen from the new state. (Views are pure functions of state.)
    render();
    // Make the HUD pulse in the animated background to reinforce the XP gain.
    if (gained > 0) JT.world.pulseAt($('#hud'), { amp: 0.14 });
    // Highlight the changed row(s). Selector '[data-flip$="-id"]' means data-flip ENDS WITH -id; CSS.escape makes the id safe to use inside a selector.
    if (flash) document.querySelectorAll(`[data-flip$="-${CSS.escape(flash)}"]`).forEach((el) => JT.motion.flash(el));
    // Check for newly unlocked achievements or a level change.
    checkProgress(after);
  }

  /**
   * Detects new achievements and level changes after a commit, announces them and saves game progress.
   * @param {Object} player - current player stats ({ level, rank, xp, next }).
   * @returns {void}
   */
  function checkProgress(player) {
    // Ask the game module which achievements are currently earned.
    const achievements = JT.game.evaluateAchievements(state.apps, player, state.game.unlocked, today());
    // Keep only ones earned right now that we have not recorded as unlocked before.
    const fresh = achievements.filter((a) => a.earnedNow && !state.game.unlocked[a.id]);
    // Tracks whether game progress must be saved at the end.
    let changed = false;
    // Handle each new achievement; i is its index, used to stagger the toasts.
    fresh.forEach((a, i) => {
      // Record the unlock time (ISO timestamp) so it is not announced again.
      state.game.unlocked[a.id] = new Date().toISOString();
      // Remember to save.
      changed = true;
      // Delay the toast (700ms + 900ms per item) so it doesn't collide with the action's own toast and they show one after another.
      setTimeout(() => {
        // Achievement toast; title/desc are escaped even though they come from our own data.
        toast(`<b>Achievement unlocked: ${esc(a.title)}</b><span class="d-block small opacity-75">${esc(a.desc)}</span>`, 'achieve', { html: true, timeout: 5200 });
        // Fanfare sound.
        FX.sound('achieve');
      }, 700 + i * 900);
    });
    // Level went UP since we last looked.
    if (player.level > state.game.lastLevel) {
      // Remember the new level.
      state.game.lastLevel = player.level;
      // Mark for saving.
      changed = true;
      // Show the level-up modal shortly after, once the toast and re-render have settled.
      setTimeout(() => showLevelUp(player), 450);
    } else if (player.level < state.game.lastLevel) {
      // Level went DOWN (e.g. data was deleted): silently sync the stored level, with no celebration.
      state.game.lastLevel = player.level;
      // Mark for saving.
      changed = true;
    }
    // Write game progress to localStorage only if something changed.
    if (changed) S.saveGame(state.game);
  }

  /**
   * Resets game progress so everything currently earned counts as already unlocked.
   * @returns {void}
   * Why: after loading sample data or clearing everything we don't want a flood of "achievement unlocked" toasts.
   */
  function baselineGame() {
    // Current player stats.
    const player = getPlayer();
    // Fresh map of unlocked achievements.
    const unlocked = {};
    // One timestamp for all of them.
    const now = new Date().toISOString();
    // Evaluate with an empty 'already unlocked' map and mark every currently earned achievement as unlocked.
    JT.game.evaluateAchievements(state.apps, player, {}, today()).forEach((a) => { if (a.earnedNow) unlocked[a.id] = now; });
    // Replace the game state (object shorthand for unlocked: unlocked).
    state.game = { unlocked, lastLevel: player.level };
    // Persist it.
    S.saveGame(state.game);
  }

  /**
   * Fills in and opens the "Level up" modal.
   * @param {Object} player - current player stats.
   * @returns {void}
   */
  function showLevelUp(player) {
    // Big level number.
    $('#levelNum').textContent = player.level;
    // Headline text.
    $('#levelTitle').textContent = `You reached level ${player.level}`;
    // Rank name plus how much XP remains for the next level.
    $('#levelRank').textContent = `Rank: ${player.rank}. ${player.next - player.xp} XP to level ${player.level + 1}.`;
    // Open the modal.
    modals.level.show();
    // Shake the animated background for emphasis.
    JT.world.quake();
    // Play the level-up arpeggio.
    FX.sound('level');
  }

  /* ======================= Routing & rendering ======================= */

  /**
   * Reads window.location.hash (e.g. '#/app/abc?x=1') into a route object.
   * @returns {{name: string, param: (string|null), query: URLSearchParams}} screen name (default 'dashboard'), optional id, and query params.
   */
  function parseHash() {
    // Strip the leading '#' and optional '/' with a regular expression (^ = start of string, ? = optional).
    const raw = window.location.hash.replace(/^#\/?/, '');
    // Array destructuring: split into the path part and the query string part (qs is undefined if there is no '?').
    const [path, qs] = raw.split('?');
    // Split the path into segments and drop empty strings (filter(Boolean) removes falsy values).
    const parts = path.split('/').filter(Boolean);
    // First segment = screen name, second = parameter (URL-decoded). URLSearchParams parses the query; '|| ""' avoids parsing undefined.
    return { name: parts[0] || 'dashboard', param: parts[1] ? decodeURIComponent(parts[1]) : null, query: new URLSearchParams(qs || '') };
  }

  /** Redirects that keep protected screens behind sign-in. Returns true if it navigated away. */
  /**
   * Redirects that keep protected screens behind sign-in. Returns true if it navigated away.
   * @param {Object} r - parsed route from parseHash().
   * @returns {boolean} true if a redirect was started (caller should stop), false if the route may proceed.
   * Why: signed-out users must not see data screens, and signed-in users shouldn't see the login page.
   */
  function guardRoute(r) {
    // Is this route one of the login / sign-up style screens?
    const authRoute = JT.authUI.isAuthRoute(r.name);
    // Does a valid session exist?
    const signedIn = JT.auth.isSignedIn();
    // Signed OUT but asking for a protected page: send them to login.
    if (!signedIn && !authRoute) {
      // Remember where they wanted to go (current hash, or dashboard if empty).
      const here = window.location.hash && window.location.hash !== '#' ? window.location.hash : '#/dashboard';
      // safeNext sanitises the target so it can't be used for an open-redirect attack.
      const next = JT.authValidation.safeNext(here);
      // replace() navigates without adding a history entry (so Back doesn't loop). Goes to plain login, or login with ?next= so we can return after sign-in; encodeURIComponent makes it URL-safe.
      window.location.replace(next === '#/dashboard' ? '#/login' : `#/login?next=${encodeURIComponent(next)}`);
      // Tell the caller we redirected.
      return true;
    }
    // Signed IN but on a login/sign-up page: bounce them into the app.
    if (signedIn && authRoute) {
      // Go to the requested ?next= page (sanitised) or the default.
      window.location.replace(JT.authValidation.safeNext(r.query.get('next') || ''));
      // Redirected.
      return true;
    }
    // No redirect needed; continue rendering this route.
    return false;
  }

  /**
   * Handler for URL changes (initial load and every 'hashchange'). Applies guards, imports filters from link query params, then renders.
   * @returns {void}
   */
  function onRoute() {
    // Parse the new URL.
    const r = parseHash();
    // If a redirect started, stop; the redirect will trigger onRoute again.
    if (guardRoute(r)) return;
    // Did the screen (or its id) actually change? Used to decide scroll/focus/animation behaviour.
    const changed = r.name !== state.route.name || r.param !== state.route.param;
    // Store the new route.
    state.route = r;
    // A shared link like #/applications?status=Offer carries filters: spread the iterator into an array to check if there are any keys.
    if (r.name === 'applications' && [...r.query.keys()].length) {
      // Validate the link's values (object destructuring pulls out the two result fields). Bad values are dropped, not trusted.
      const { filters, invalid } = JT.filters.sanitizeFilters({
        // Search text from ?q=
        query: r.query.get('q') || '',
        // Status from ?status=
        status: r.query.get('status') || 'all',
        // Job type from ?type=
        jobType: r.query.get('type') || 'all',
        // Priority from ?priority=
        priority: r.query.get('priority') || 'all',
      });
      // Apply the cleaned filters.
      state.ui.filters = filters;
      // Board view groups by status, so a status filter would look empty; switch to table view.
      if (filters.status !== 'all' && state.settings.listView === 'board') {
        // Force table view.
        state.settings.listView = 'table';
        // Remember that preference.
        S.saveSettings(state.settings);
      }
      // Warn if some link filters were ignored.
      if (invalid.length) toast('Some filters in that link weren’t recognised, so they were ignored.', 'warning');
      // Clean the URL (remove the query string) without reloading or adding a history entry.
      history.replaceState(null, '', '#/applications');
    }
    // Draw the screen, telling it whether the route really changed.
    render({ routeChanged: changed });
  }

  /**
   * Builds the "context" object that view functions receive: everything they need, with derived stats.
   * @returns {Object} { displayName, apps, today, settings, ui, player, stats, achievements }.
   * Why: views stay pure (data in, HTML out); all derived values are recomputed here on each render.
   */
  function buildCtx() {
    // Today's date, computed once for consistency.
    const t = today();
    // Player stats.
    const player = getPlayer();
    // The signed-in user (or null).
    const user = JT.auth.getUser();
    // Has the user changed their display name from the default?
    const customName = state.settings.playerName !== S.DEFAULT_SETTINGS.playerName;
    // First word of the account name (the && guard avoids reading .name when user is null), or ''.
    const firstName = user && user.name ? user.name.trim().split(/\s+/)[0] : '';
    // Assemble the context object.
    return {
      // Prefer a custom name; otherwise the account's first name; otherwise the default.
      displayName: customName || !firstName ? state.settings.playerName : firstName,
      // All applications.
      apps: state.apps,
      // Today's date string.
      today: t,
      // User preferences.
      settings: state.settings,
      // Transient UI state (filters, calendar).
      ui: state.ui,
      // Shorthand for player: player.
      player,
      // Totals, overdue counts, etc., calculated fresh from the data.
      stats: JT.analytics.getApplicationStats(state.apps, t),
      // Achievement list with earned/locked flags.
      achievements: JT.game.evaluateAchievements(state.apps, player, state.game.unlocked, t),
    };
  }

  /**
   * Records which element has keyboard focus so it can be restored after a re-render.
   * @returns {({selector: string, caret: (number|null)}|null)} a CSS selector for the focused element (and text caret position), or null.
   * Why: render() replaces innerHTML, which would otherwise drop focus mid-typing and hurt keyboard/screen-reader users.
   */
  function focusSnapshot() {
    // The element that currently has focus.
    const el = document.activeElement;
    // Ignore if nothing useful is focused or it's outside the main content area (contains() checks ancestry).
    if (!el || el === document.body || !$('#main').contains(el)) return null;
    // Best case: the element has an id, so we can find it again with #id. caret saves the cursor position in text inputs.
    if (el.id) return { selector: `#${CSS.escape(el.id)}`, caret: typeof el.selectionStart === 'number' ? el.selectionStart : null };
    // Otherwise try to identify buttons by their data-action attribute.
    if (el.dataset && el.dataset.action) {
      // Start building an attribute selector.
      let sel = `[data-action="${el.dataset.action}"]`;
      // Add extra data-* attributes to make the selector specific enough to match the same button.
      ['id', 'value', 'status', 'view', 'days', 'date'].forEach((k) => { if (el.dataset[k]) sel += `[data-${k}="${CSS.escape(el.dataset[k])}"]`; });
      // Return the selector; no caret for buttons.
      return { selector: sel, caret: null };
    }
    // Nothing restorable.
    return null;
  }

  /**
   * Draws a login / sign-up style screen instead of the main app layout.
   * @returns {void}
   */
  function renderAuthScreen() {
    // The main content container.
    const main = $('#main');
    // CSS hook that hides the app navigation and uses the centred auth layout.
    document.body.classList.add('layout-auth');
    // Let the auth UI module build the HTML for this route.
    main.innerHTML = JT.authUI.render(state.route.name, state.route.query);
    // Switch the animated background scene.
    JT.world.setScene(state.route.name);
    // Update the browser tab title.
    document.title = `${JT.authUI.titleFor(state.route.name)} · JobTrack`;
    // Scroll to the top.
    window.scrollTo(0, 0);
    // Close any open modals; the optional chaining ?. only calls hide() if Bootstrap found an instance.
    document.querySelectorAll('.modal.show').forEach((m) => bootstrap.Modal.getInstance(m)?.hide());
    // Let the auth module attach its own behaviour to the new markup.
    JT.authUI.afterRender(main);
  }

  /**
   * Updates the account menu button and header with the signed-in user's details.
   * @returns {void}
   */
  function updateUserMenu() {
    // Who is signed in?
    const user = JT.auth.getUser();
    // Nobody: nothing to show.
    if (!user) return;
    // Show the name, falling back to the email.
    const label = user.name || user.email;
    // Button shows the user's initials.
    $('#user-menu-btn').textContent = U.initials(label);
    // Accessible description for screen readers.
    $('#user-menu-btn').setAttribute('aria-label', `Account menu for ${label}`);
    // Menu header with name and email, both escaped.
    $('#user-menu-head').innerHTML = `<b>${esc(user.name || 'Signed in')}</b><span>${esc(user.email)}</span>`;
  }

  /**
   * Redraws the current screen from state. The heart of the one-way data flow.
   * @param {Object} [opts] - { routeChanged: true when navigating to a different screen (resets scroll/focus, plays enter animation) }.
   * @returns {void}
   * Why: every state change ends here, so the screen always matches the data.
   */
  function render({ routeChanged = false } = {}) {
    // Login/sign-up screens use their own renderer.
    if (JT.authUI.isAuthRoute(state.route.name)) { renderAuthScreen(); return; }
    // Restore the normal app layout.
    document.body.classList.remove('layout-auth');
    // Main content container.
    const main = $('#main');
    // Save focus only when staying on the same screen (a new screen should reset focus).
    const snap = routeChanged ? null : focusSnapshot();
    // Declared outside try so it is usable after the try/catch.
    let ctx;
    // Default page title; individual routes override it.
    let title = 'Dashboard';
    // try/catch: if a view throws, show a friendly error panel instead of a blank page.
    try {
      // Build the data the views need.
      ctx = buildCtx();
      // Will hold the generated HTML string.
      let html;
      // Pick the view function for the current route.
      switch (state.route.name) {
        // Dashboard screen.
        case 'dashboard': html = V.dashboard(ctx); break;
        // Applications list screen (shell only; results are filled by renderResults).
        case 'applications': html = V.applicationsShell(ctx); title = 'Applications'; break;
        // Single application details screen; the braces give this case its own block so the case body is grouped clearly.
        case 'app': {
          // Look up the record by id from the URL (undefined if it doesn't exist).
          ctx.app = A.getById(state.apps, state.route.param);
          // Render the details view (it handles the 'not found' case).
          html = V.details(ctx);
          // Tab title: 'Company · Job title' or 'Not found'.
          title = ctx.app ? `${ctx.app.company} · ${ctx.app.jobTitle}` : 'Not found';
          // End this case.
          break;
        }
        // Follow-ups screen.
        case 'followups': html = V.followUpsPage(ctx); title = 'Follow-ups'; break;
        // Recruiter contacts screen.
        case 'contacts': html = V.contactsPage(ctx); title = 'Contacts'; break;
        // Achievements screen.
        case 'trophies': html = V.trophiesPage(ctx); title = 'Trophies'; break;
        // Settings screen.
        case 'settings': html = V.settingsPage(ctx); title = 'Settings'; break;
        // Unknown route: show a 404-style empty state.
        default:
          // Tab title for the 404.
          title = 'Not found';
          // Build the 404 HTML with the shared emptyState helper (all text here is our own, not user input).
          html = `<div class="panel">${V.emptyState({ icon: 'bi-signpost', title: 'Page not found', text: 'That screen doesn’t exist.', action: '<a class="btn btn-primary" href="#/dashboard">Go to dashboard</a>' })}</div>`;
      }
      // FLIP 'First': record row positions before replacing HTML (only when staying on the same screen).
      const before = routeChanged ? null : JT.motion.capture(main);
      // Swap in the new screen. This is the actual redraw.
      main.innerHTML = html;
      // The list page's rows are rendered separately; flip:false because we animate the whole page below instead.
      if (state.route.name === 'applications') renderResults(ctx, { flip: false });
      // FLIP 'Last/Invert/Play': glide rows from old to new positions.
      if (before) JT.motion.flip(main, before);
    } catch (err) {
      // A view crashed (we are in the catch block): log the technical details for developers in the console.
      console.error(err);
      // Show a safe fallback; the saved data is untouched.
      main.innerHTML = `<div class="panel">${V.emptyState({ icon: 'bi-bug', title: 'Something went wrong showing this screen', text: 'Your saved data is untouched. Try going back to the dashboard.', action: '<a class="btn btn-primary" href="#/dashboard">Back to dashboard</a>' })}</div>`;
    }

    // Set the tab title for the screen we just drew.
    document.title = `${title} · JobTrack`;
    // First render after loading saved data: show any storage notice now.
    if (state.pendingLoadInfo) {
      // Storage notices and level checks wait until the user is inside the app.
      // Take the pending info out of state...
      const info = state.pendingLoadInfo;
      // ...and clear it so it is shown only once.
      state.pendingLoadInfo = null;
      // Show banner/toast about corrupt, partial or sample data.
      showLoadNotice(info);
      // Run the level/achievement check once the user is inside the app.
      checkProgress(getPlayer());
    }
    // Update the nav highlight/overdue badge and the XP HUD (only if the view build succeeded).
    if (ctx) { updateNav(ctx); $('#hud').innerHTML = V.hud(ctx.player); }
    // Refresh the account menu.
    updateUserMenu();
    // Run post-render tweaks (counters, bars, scrolling the pipeline).
    afterRender(main, routeChanged);

    // Extra steps only when navigating to a new screen.
    if (routeChanged) {
      // Change the background scene to match the screen.
      JT.world.setScene(state.route.name);
      // Start at the top of the new page.
      window.scrollTo(0, 0);
      // The collapsible mobile navigation.
      const nav = $('#mainNav');
      // On mobile, close the open menu after navigating.
      if (nav.classList.contains('show')) bootstrap.Collapse.getOrCreateInstance(nav).hide();
      // Is there a specific element to focus (e.g. the search box)?
      const target = state.pendingFocus ? document.getElementById(state.pendingFocus) : null;
      // Consume the request.
      state.pendingFocus = null;
      // Move keyboard focus to the target or the main area (accessibility: screen readers announce the new page). preventScroll avoids a jump.
      (target || main).focus({ preventScroll: true });
      // Short fade-in of the new screen.
      JT.motion.pageEnter(main);
    } else if (snap) {
      // Same-screen re-render: find, in the NEW html, the element that had focus before so we can restore it.
      const el = $(snap.selector);
      // It still exists.
      if (el) {
        // Give it focus back without scrolling.
        el.focus({ preventScroll: true });
        // Restore the text cursor position; try/catch because some inputs (e.g. checkboxes) don't support it.
        if (snap.caret !== null) { try { el.setSelectionRange(snap.caret, snap.caret); } catch (_) { /* not a text input */ } }
      }
    }
  }

  /**
   * Re-renders only the applications results area and count (not the whole page).
   * @param {Object} [ctx] - view context; defaults to a freshly built one.
   * @param {Object} [opts] - { flip: true to animate rows to their new positions }.
   * @returns {void}
   * Why: typing in the search box should not rebuild the whole page (that would steal focus and feel slow).
   */
  function renderResults(ctx = buildCtx(), { flip = true } = {}) {
    // The results container.
    const res = $('#results');
    // Not on the applications page: nothing to do.
    if (!res) return;
    // Optional FLIP snapshot.
    const before = flip ? JT.motion.capture(res) : null;
    // Replace just the rows/cards.
    res.innerHTML = V.results(ctx);
    // Animate rows into place.
    if (before) JT.motion.flip(res, before);
    // Update the 'Showing X of Y' line (blank if there are no applications at all).
    $('#results-count').innerHTML = state.apps.length ? V.resultsCount(ctx) : '';
  }

  /**
   * Post-render tweaks that need real DOM elements.
   * @param {HTMLElement} root - the container that was just rendered.
   * @returns {void}
   */
  function afterRender(root) {
    // Show each number straight from its data-count attribute (plus optional suffix such as %).
    root.querySelectorAll('[data-count]').forEach((el) => { el.textContent = `${el.dataset.count}${el.dataset.suffix || ''}`; });
    // Apply progress bar widths / ring offsets from data attributes.
    JT.motion.bars(root);
    // The current stage in the status pipeline, if this page has one.
    const step = root.querySelector('.step.current');
    // Horizontally scroll the pipeline so the current step is centred (simple geometry with offsetLeft and widths; Math.max keeps it >= 0).
    if (step) step.parentElement.scrollLeft = Math.max(0, step.offsetLeft - step.parentElement.clientWidth / 2 + step.offsetWidth / 2);
  }

  /**
   * Highlights the active nav link and updates the overdue badge.
   * @param {Object} ctx - view context (uses ctx.stats.overdue).
   * @returns {void}
   */
  function updateNav(ctx) {
    // The details page belongs to the Applications section, so highlight that link.
    const name = state.route.name === 'app' ? 'applications' : state.route.name;
    // Loop over every nav link.
    document.querySelectorAll('[data-route]').forEach((a) => {
      // Is this the active section?
      const on = a.dataset.route === name;
      // Add/remove the 'active' class depending on the boolean.
      a.classList.toggle('active', on);
      // aria-current tells screen readers which link is the current page.
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    // The red overdue-count badge.
    const badge = $('#nav-overdue');
    // Hide it when there are zero overdue follow-ups.
    badge.hidden = !ctx.stats.overdue;
    // Show the count.
    badge.textContent = ctx.stats.overdue;
    // Spoken label for screen readers.
    badge.setAttribute('aria-label', `${ctx.stats.overdue} overdue`);
  }

  /** Single Cosmos theme; only the motion preference varies. */
  /**
   * Applies the motion preference to the page.
   * @returns {void}
   * Why: CSS can read the data-motion attribute on <html> to switch animations off.
   */
  function applyTheme() {
    // Set data-motion='reduced' or 'full' on the <html> element.
    document.documentElement.setAttribute('data-motion', state.settings.reduceMotion ? 'reduced' : 'full');
  }

  /**
   * Persists settings and applies their effects.
   * @returns {void}
   */
  function saveSettings() {
    // Write preferences to localStorage; returns { ok }.
    const r = S.saveSettings(state.settings);
    // Warn if it failed.
    if (!r.ok) toast('Preferences could not be saved in this browser.', 'warning');
    // Push the sound/motion preferences into the effects module right away.
    FX.configure({ reduceMotion: state.settings.reduceMotion, sound: state.settings.sound });
    // Update the data-motion attribute.
    applyTheme();
  }

  /* ======================= Application form ======================= */

  /**
   * Builds the status radio buttons in the application form from the JT.STATUSES list.
   * @returns {void}
   * Why: generating them from data means adding a new status only needs a change in one constants file.
   */
  function buildStatusPicker() {
    // map() turns each status name into an HTML string and join('') concatenates them. Each is a hidden radio + styled label.
    $('#status-picker').innerHTML = JT.STATUSES.map((s) => {
      // Look up that status's colour tone, icon and hint text.
      const m = JT.STATUS_META[s];
      // The radio input and its label as one template literal; the hint is escaped for the title tooltip.
      return `<input type="radio" class="btn-check" name="status" id="st-${s}" value="${s}">
        <label class="status-opt s-${m.tone}" for="st-${s}" title="${esc(m.hint)}"><i class="bi ${m.icon}" aria-hidden="true"></i>${s}</label>`;
    }).join('');
  }

  /**
   * Removes all validation messages and red highlights from the application form.
   * @returns {void}
   */
  function clearFormErrors() {
    // The application form element.
    const form = $('#app-form');
    // Remove the Bootstrap red styling and aria-invalid flag from every invalid field.
    form.querySelectorAll('.is-invalid').forEach((el) => { el.classList.remove('is-invalid'); el.removeAttribute('aria-invalid'); });
    // Empty every error message text.
    form.querySelectorAll('.invalid-feedback').forEach((el) => { el.textContent = ''; });
    // Hide the summary banner at the top of the form.
    $('#form-summary').classList.add('d-none');
  }

  /**
   * Shows or clears the error for one form field.
   * @param {string} key - field name (e.g. 'company').
   * @param {string} msg - message to show, or empty to clear the error.
   * @returns {void}
   */
  function showFieldError(key, msg) {
    // The element that displays this field's error text.
    const fb = document.getElementById(`err-${key}`);
    // The input to mark red. Status is a group of radios, so its wrapper is used.
    const input = key === 'status' ? $('#status-picker') : document.getElementById(`f-${key}`);
    // Write the message (or clear it).
    if (fb) fb.textContent = msg || '';
    // If the input exists, update its state.
    if (input) {
      // Red outline on when there is a message, off when empty.
      input.classList.toggle('is-invalid', Boolean(msg));
      // Accessibility flag for assistive tech.
      if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
    }
  }

  /**
   * Displays all validation errors at once and a summary banner.
   * @param {Object} errors - map of field name -> error message.
   * @returns {void}
   */
  function showFormErrors(errors) {
    // Start from a clean slate.
    clearFormErrors();
    // Object.entries gives [key, message] pairs; destructure each and show its error.
    Object.entries(errors).forEach(([k, msg]) => showFieldError(k, msg));
    // Is any of the three required fields wrong? some() is true if any item passes.
    const missingRequired = ['company', 'jobTitle', 'applicationDate'].some((k) => errors[k]);
    // The summary banner element.
    const summary = $('#form-summary');
    // Set the summary text (escaped): the standard message if a required field is missing, else a generic one.
    summary.innerHTML = `<i class="bi bi-exclamation-circle" aria-hidden="true"></i> ${esc(missingRequired ? JT.validation.MESSAGES.summary : 'A few fields need a quick fix before saving.')}`;
    // Make the banner visible.
    summary.classList.remove('d-none');
  }

  /**
   * Reads the application form into a plain object.
   * @returns {Object} map of field name -> string value (non-string values such as files become '').
   */
  function readForm() {
    // FormData collects the current value of every named field in the form.
    const fd = new FormData($('#app-form'));
    // Plain object we will fill.
    const out = {};
    // Copy each (value, key) pair; a ternary keeps strings and replaces anything else with an empty string.
    fd.forEach((v, k) => { out[k] = typeof v === 'string' ? v : ''; });
    // Return the plain object.
    return out;
  }

  /**
   * Opens the add/edit application modal.
   * @param {string|null} [id] - id of the application to edit, or null to add a new one.
   * @param {string|null} [focusField] - name of a field to focus after the modal opens (e.g. jump straight to follow-up date).
   * @returns {void}
   */
  function openForm(id = null, focusField = null) {
    // The form element.
    const form = $('#app-form');
    // Look up the record when editing; null when adding.
    const app = id ? A.getById(state.apps, id) : null;
    // An id was given but the record is gone (e.g. deleted in another tab): tell the user and stop.
    if (id && !app) { toast('This application no longer exists.', 'warning'); return; }
    // Clear the form back to its HTML defaults.
    form.reset();
    // Remove any old error messages.
    clearFormErrors();
    // Remember which record is being edited (null means 'new').
    state.editingId = app ? app.id : null;
    // Initial values: the record converted to form fields, or sensible defaults for a new application.
    const data = app ? A.toFormData(app) : { applicationDate: today(), status: 'Applied', priority: 'Medium', jobType: 'Internship' };
    // Loop over [name, value] pairs (destructured) and fill matching form fields.
    Object.entries(data).forEach(([name, value]) => {
      // Find the field by its name attribute.
      const el = form.elements[name];
      // Set its value. '??' (nullish coalescing) uses '' only when value is null/undefined, so 0 or '' values are kept.
      if (el) el.value = value ?? '';
    });
    // Title: 'Edit application' or 'Add application'.
    $('#appModalTitle').textContent = app ? 'Edit application' : 'Add application';
    // Small label above the title: company name or 'New application'.
    $('#appModalEyebrow').textContent = app ? app.company : 'New application';
    // Fill the company autocomplete (<datalist>): new Set removes duplicate company names, spread turns it back into an array, and each is escaped.
    $('#company-list').innerHTML = [...new Set(state.apps.map((a) => a.company))].map((c) => `<option value="${esc(c)}"></option>`).join('');
    // After the modal is fully visible, focus the requested field (or Company). { once: true } removes this listener after it runs once.
    $('#appModal').addEventListener('shown.bs.modal', () => {
      // Choose the field to focus: the requested one if it exists, else the Company field.
      const target = (focusField && form.elements[focusField]) || form.elements.company;
      // Only focus if the element exists and can be focused.
      if (target && target.focus) target.focus();
    }, { once: true });
    // Open the modal.
    modals.app.show();
  }

  /**
   * Validates and saves the application form (creates or updates a record).
   * @returns {void}
   * Why: runs on form submit; shows errors in place when invalid, otherwise commits the change.
   */
  function saveForm() {
    // Get the user's input.
    const data = readForm();
    // Validate; returns an object of field -> message (empty when valid).
    const errors = JT.validation.validateApplication(data);
    // Any errors?
    if (Object.keys(errors).length) {
      // Show them next to the fields.
      showFormErrors(errors);
      // The first invalid field.
      const first = $('#app-form .is-invalid');
      // Move keyboard focus to it (for the radio group, focus its first radio input).
      if (first) (first.id === 'status-picker' ? first.querySelector('input') : first).focus();
      // Shake the dialog as visual feedback.
      FX.shake($('#appModal .modal-content'));
      // Error sound (if enabled).
      FX.sound('error');
      // Stop; nothing is saved.
      return;
    }
    // The Save button.
    const btn = $('#app-save');
    // Disable it to prevent double submits while saving.
    btn.disabled = true;
    // Business functions throw errors with messages; catch them below.
    try {
      // The existing record if editing, else null.
      const prev = state.editingId ? A.getById(state.apps, state.editingId) : null;
      // When adding, build a new record object (this may throw if invalid).
      const created = prev ? null : A.createApplication(data);
      // New array: updated record when editing, or the new record placed first (spread copies the old array) when adding.
      const next = prev ? A.updateApplication(state.apps, prev.id, data) : [created, ...state.apps];
      // True only if the status just changed to 'Offer', so we celebrate once.
      const becameOffer = data.status === 'Offer' && (!prev || prev.status !== 'Offer');
      // Close the form.
      modals.app.hide();
      // Save, toast, re-render. flash highlights the affected row afterwards.
      commit(next, {
        message: 'Application saved successfully. You can update its status or schedule a follow-up anytime.',
        celebrateOffer: becameOffer,
        flash: prev ? prev.id : created.id,
      });
    } catch (err) {
      // Catch: show field-specific errors if the error carries them, else a general danger toast.
      if (err.fields) showFormErrors(err.fields); else toast(err.message, 'danger');
    } finally {
      // finally always runs (success or failure): re-enable the Save button.
      btn.disabled = false;
    }
  }

  /* ======================= Actions ======================= */

  /**
   * Changes an application's status (from the dropdown, buttons or Kanban drag and drop).
   * @param {string} id - application id.
   * @param {string} status - new status name.
   * @param {HTMLElement} [anchor] - the element that triggered the change (currently unused).
   * @returns {void}
   */
  function setStatus(id, status, anchor) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Do nothing if it doesn't exist or the status is already the same.
    if (!app || app.status === status) return;
    // Status rules (e.g. allowed transitions) may throw.
    try {
      // Special celebration for offers.
      const isOffer = status === 'Offer';
      // Apply the change via the pure function and commit the new array.
      commit(A.updateApplicationStatus(state.apps, id, status), {
        // Toast text.
        message: isOffer ? `Offer recorded for ${app.company}. Congratulations.` : `${app.company} moved to ${status}.`,
        // Gold 'achieve' style for offers.
        tone: isOffer ? 'achieve' : 'success',
        // Trigger the offer sound/effect.
        celebrateOffer: isOffer,
        // Highlight the row.
        flash: id,
      });
    } catch (err) {
      // Show the reason the change was rejected.
      toast(err.message, 'danger');
    }
  }

  /**
   * Deletes an application after confirmation.
   * @param {string} id - application id.
   * @returns {Promise<void>}
   * Why: async so it can `await` the confirm dialog's answer.
   */
  async function deleteApp(id) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Already gone.
    if (!app) return;
    // Pause here until the user answers the confirm dialog.
    const ok = await confirmDialog({
      title: `Delete ${app.company}?`,
      message: 'Delete this application? This action cannot be undone from the tracker.',
      confirmLabel: 'Delete application',
    });
    // Cancelled: stop.
    if (!ok) return;
    // Are we on this application's own page? If so we must leave it after deleting.
    const onDetails = state.route.name === 'app';
    // Remove it (new array without the record) and commit.
    commit(A.deleteApplication(state.apps, id), { message: `Deleted ${app.company}: ${app.jobTitle}.`, tone: 'info' });
    // Navigate back to the list (changing the hash triggers onRoute).
    if (onDetails) window.location.hash = '#/applications';
  }

  /**
   * Marks an application's follow-up as done and offers to schedule the next one.
   * @param {string} id - application id.
   * @param {HTMLElement} [anchor] - triggering element (unused).
   * @returns {void}
   */
  function completeFollowUp(id, anchor) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Missing record.
    if (!app) return;
    // The follow-up logic may reject (e.g. nothing scheduled).
    try {
      // Mark complete and commit.
      commit(FU.completeFollowUp(state.apps, id), {
        // Toast text.
        message: `Follow-up with ${app.company} marked complete.`,
        // Toast button that opens the follow-up modal (a callback, run later).
        action: { label: 'Schedule next', run: () => openFollowModal(id) },
        // Highlight the row.
        flash: id,
      });
    } catch (err) {
      // Catch: show why it failed.
      toast(err.message, 'warning');
    }
  }

  /**
   * Pushes a follow-up N days from today.
   * @param {string} id - application id.
   * @param {number} days - how many days from today.
   * @param {HTMLElement} [anchor] - triggering element (unused).
   * @returns {void}
   */
  function snooze(id, days, anchor) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Missing record.
    if (!app) return;
    // Calculate the new due date as an ISO string.
    const date = U.addDays(today(), days);
    // Save the new date and show a friendly formatted date in the toast.
    commit(FU.scheduleFollowUp(state.apps, id, date), { message: `${app.company} follow-up moved to ${U.formatDate(date)}.`, tone: 'info', flash: id });
  }

  /**
   * Opens the "schedule follow-up" modal pre-filled for an application.
   * @param {string} id - application id.
   * @returns {void}
   */
  function openFollowModal(id) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Missing record.
    if (!app) return;
    // Today's date.
    const t = today();
    // Keep the existing date only if it is set, not completed, and not in the past; otherwise suggest a fresh one.
    const keep = app.followUpDate && !app.followUpCompleted && app.followUpDate >= t;
    // Hidden field that remembers which application this is for.
    $('#follow-id').value = id;
    // Pre-fill the date: existing date, or three days from now.
    $('#follow-date').value = keep ? app.followUpDate : U.addDays(t, 3);
    // Clear any previous error styling.
    $('#follow-date').classList.remove('is-invalid');
    // Clear any previous error message.
    $('#err-follow-date').textContent = '';
    // Pre-fill the note unless the previous follow-up was completed.
    $('#follow-note').value = app.followUpCompleted ? '' : app.followUpNote;
    // Show which application this follow-up is for.
    $('#followEyebrow').textContent = `${app.company} · ${app.jobTitle}`;
    // Title says Reschedule if one is active, otherwise Schedule.
    $('#followTitle').textContent = app.followUpDate && !app.followUpCompleted ? 'Reschedule Follow-up' : 'Schedule Follow-up';
    // Focus the date input after the modal opens (runs once).
    $('#followModal').addEventListener('shown.bs.modal', () => $('#follow-date').focus(), { once: true });
    // Open the modal.
    modals.follow.show();
  }

  /**
   * Validates and saves the follow-up modal.
   * @param {HTMLFormElement} form - the submitted form (fields id, date, note).
   * @returns {void}
   */
  function saveFollowUp(form) {
    // Application id from the hidden field.
    const id = form.elements.id.value;
    // Chosen date.
    const date = form.elements.date.value;
    // Returns an error message string, or a falsy value if OK.
    const err = JT.validation.validateFollowUpDate(date);
    // Invalid date.
    if (err) {
      // Red outline.
      $('#follow-date').classList.add('is-invalid');
      // Show the message.
      $('#err-follow-date').textContent = err;
      // Put the cursor in the field.
      $('#follow-date').focus();
      // Stop here.
      return;
    }
    // Find the record.
    const app = A.getById(state.apps, id);
    // If it vanished, just close the modal.
    if (!app) { modals.follow.hide(); return; }
    // Close the modal.
    modals.follow.hide();
    // Save the follow-up (date and optional note) and show a toast with a relative description such as 'in 3 days'.
    commit(FU.scheduleFollowUp(state.apps, id, date, form.elements.note.value), {
      message: `Follow-up with ${app.company} scheduled for ${U.formatDate(date)} (${U.relativeDays(date, today())}).`,
      flash: id,
    });
  }

  /**
   * Removes the scheduled follow-up from an application.
   * @param {string} id - application id.
   * @returns {Promise<void>}
   */
  async function clearFollowUpAction(id) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Missing record.
    if (!app) return;
    // Clear it and commit.
    commit(FU.clearFollowUp(state.apps, id), { message: `Follow-up for ${app.company} cleared.`, tone: 'info' });
  }

  /**
   * Removes recruiter contact details from an application after confirmation (the application stays).
   * @param {string} id - application id.
   * @returns {Promise<void>}
   */
  async function clearContact(id) {
    // Find the record.
    const app = A.getById(state.apps, id);
    // Missing record.
    if (!app) return;
    // Ask first because this removes data; wait for the answer.
    const ok = await confirmDialog({ title: 'Clear recruiter contact?', message: `Remove the recruiter details saved on ${app.company}? The application itself stays.`, confirmLabel: 'Clear contact', tone: 'warning', icon: 'bi-eraser' });
    // Only if confirmed: clear the contact fields and commit.
    if (ok) commit(A.clearContact(state.apps, id), { message: 'Contact details cleared.', tone: 'info' });
  }

  /**
   * Adds a note to an application from the note form.
   * @param {HTMLFormElement} form - the note form (data-id holds the application id).
   * @returns {void}
   */
  function addNote(form) {
    // The note textarea.
    const input = form.elements.note;
    // Adding may throw if the note is empty or too long.
    try {
      // Build the new array with the note appended.
      const next = A.addNote(state.apps, form.dataset.id, input.value);
      // Save and re-render.
      commit(next, { message: 'Note added.' });
      // After the re-render the note box is a new element; find it.
      const again = $('#note-input');
      // Put the cursor back so the user can type another note.
      if (again) again.focus();
    } catch (err) {
      // Catch: mark the box as invalid...
      input.classList.add('is-invalid');
      // ...shake the form...
      FX.shake(form);
      // ...and explain why.
      toast(err.message, 'warning');
    }
  }

  /**
   * Deletes a note, with an Undo option in the toast.
   * @param {string} id - application id.
   * @param {string} noteId - note id.
   * @returns {void}
   */
  function deleteNote(id, noteId) {
    // Keep the old array. Because we never mutate, it is a perfect snapshot for Undo.
    const prev = state.apps;
    // Delete and commit.
    commit(A.deleteNote(state.apps, id, noteId), {
      message: 'Note deleted.',
      tone: 'info',
      // Undo button: committing the old array restores the note.
      action: { label: 'Undo', run: () => commit(prev, { message: 'Note restored.' }) },
    });
  }

  /**
   * Downloads all applications as a CSV file (opens in Excel/Sheets).
   * @returns {void}
   */
  function exportCsv() {
    // Nothing to export: tell the user.
    if (!state.apps.length) { toast('There are no applications to export yet.', 'info'); return; }
    // Trigger the file download. The file name includes today's date; the text starts with a byte-order mark (BOM) so Excel reads UTF-8 correctly.
    JT.io.download(`jobtrack-applications-${today()}.csv`, `﻿${JT.io.toCSV(state.apps)}`, 'text/csv;charset=utf-8');
    // Confirm, with a correct singular/plural.
    toast(`Exported ${U.plural(state.apps.length, 'application')} to CSV.`);
  }

  /**
   * Downloads a full JSON backup of all applications.
   * @returns {void}
   */
  function exportJson() {
    // Download the backup (JSON text, dated file name).
    JT.io.download(`jobtrack-backup-${today()}.json`, JT.io.toJSON(state.apps), 'application/json');
    // Confirm to the user.
    toast('Backup downloaded as JSON.');
  }

  /**
   * Reads a chosen CSV/JSON file, asks for confirmation, then merges its applications into the current data.
   * @param {File} file - the file from the file input.
   * @returns {void}
   */
  function handleImport(file) {
    // No file selected.
    if (!file) return;
    // Reject files over 5 MB (5 * 1024 * 1024 bytes) to protect the browser.
    if (file.size > 5 * 1024 * 1024) { toast('That file is larger than 5 MB.', 'danger'); return; }
    // FileReader reads a local file in the browser without uploading it anywhere.
    const reader = new FileReader();
    // If reading fails, show an error toast.
    reader.onerror = () => toast('That file could not be read.', 'danger');
    // Runs when the file has been read (async so we can await the confirm dialog).
    reader.onload = async () => {
      // Parsing may throw on bad data.
      try {
        // The file contents as text.
        const text = String(reader.result);
        // Without surrounding whitespace, for sniffing the format.
        const trimmed = text.trim();
        // Treat it as JSON if the name ends in .json (regex, case-insensitive) or the content starts with { or [.
        const isJson = /\.json$/i.test(file.name) || trimmed.startsWith('{') || trimmed.startsWith('[');
        // Parse with the right parser; destructure the valid records and the count of invalid rows.
        const { records, invalid } = isJson ? JT.io.fromJSON(text) : JT.io.fromCSV(text);
        // Nothing valid: jump to the catch block with an explanatory message.
        if (!records.length) throw new Error(`No valid applications were found${invalid ? `. ${invalid} row(s) were invalid` : ''}.`);
        // Show how many will be imported and wait for confirmation.
        const ok = await confirmDialog({
          title: `Import ${U.plural(records.length, 'application')}?`,
          message: `Applications with matching IDs will be updated and new ones added.${invalid ? ` ${invalid} invalid row(s) will be skipped.` : ''}`,
          confirmLabel: 'Import', tone: 'primary', icon: 'bi-upload',
        });
        // Cancelled.
        if (!ok) return;
        // Merge: records with matching ids update existing ones, others are added. CSV imports keep existing history.
        const { apps, added, updated } = JT.io.mergeImported(state.apps, records, { keepHistory: !isJson });
        // Save and report the counts.
        commit(apps, { message: `Import complete: ${added} added, ${updated} updated${invalid ? `, ${invalid} skipped` : ''}.` });
      } catch (err) {
        // Catch: show the error.
        toast(err.message, 'danger');
      }
    };
    // Start reading the file as text (this triggers onload/onerror).
    reader.readAsText(file);
  }

  /**
   * Replaces all data with the built-in sample dataset (after confirmation).
   * @returns {Promise<void>}
   */
  async function resetDemo() {
    // Warn that this replaces the user's data.
    const ok = await confirmDialog({
      title: 'Load sample data?',
      message: 'This replaces all your applications with the sample dataset and resets trophies. Export a backup first if you want to keep your data.',
      confirmLabel: 'Load sample data', tone: 'warning', icon: 'bi-arrow-counterclockwise',
    });
    // Cancelled.
    if (!ok) return;
    // Storage writes the sample data and returns it with a save result.
    const { apps, result } = S.resetToSample();
    // Use the sample data in memory.
    state.apps = apps;
    // Reset trophies so sample data doesn't trigger a burst of unlocks.
    baselineGame();
    // Remove any old data-warning banner.
    $('#banner').innerHTML = '';
    // Report whether saving worked.
    if (!result.ok) toast("We couldn't save the demo data in this browser.", 'danger');
    else toast('Sample data loaded.', 'info');
    // Redraw.
    render();
  }

  /**
   * Deletes every application after confirmation.
   * @returns {Promise<void>}
   */
  async function clearAll() {
    // Strong warning that this cannot be undone.
    const ok = await confirmDialog({
      title: 'Delete all applications?',
      message: `This permanently removes all ${state.apps.length} applications from this browser. This action cannot be undone from the tracker.`,
      confirmLabel: 'Delete everything',
    });
    // Cancelled.
    if (!ok) return;
    // Remove saved applications from localStorage.
    const r = S.clearAll();
    // Empty the in-memory list.
    state.apps = [];
    // Reset the game baseline.
    baselineGame();
    // Clear the banner.
    $('#banner').innerHTML = '';
    // Success or failure toast depending on the save result.
    toast(r.ok ? 'All applications deleted.' : "We couldn't save your changes in this browser.", r.ok ? 'info' : 'danger');
    // Redraw.
    render();
  }

  /**
   * Flips the sound effects setting on/off.
   * @returns {void}
   */
  function toggleSound() {
    // Invert the boolean.
    state.settings.sound = !state.settings.sound;
    // Persist and apply it.
    saveSettings();
    // Tell the user the new state.
    toast(state.settings.sound ? 'Sound effects on.' : 'Sound effects off.', 'info');
    // Play a tick so they hear it working when turned on.
    FX.sound('tick');
    // Update any UI showing the setting.
    render();
  }

  /**
   * Switches the applications list between board (Kanban) and table views.
   * @returns {void}
   */
  function toggleView() {
    // Toggle with a ternary.
    state.settings.listView = state.settings.listView === 'board' ? 'table' : 'board';
    // Remember the choice.
    saveSettings();
    // Redraw in the new view.
    render();
  }

  /**
   * Signs the user out and returns to the login screen.
   * @returns {Promise<void>}
   */
  async function signOut() {
    // Close any open modals first.
    document.querySelectorAll('.modal.show').forEach((m) => bootstrap.Modal.getInstance(m)?.hide());
    // Flag so the auth listener knows this sign-out is intentional.
    state.signingOut = true;
    // Wait for the auth provider to end the session.
    const res = await JT.auth.signOut();
    // Clear the flag.
    state.signingOut = false;
    // Warn if the server could not confirm sign-out (local session is still cleared).
    if (!res.ok) toast('You were signed out on this device, but the server could not confirm it.', 'warning');
    // Go to login with a notice; changing the hash triggers onRoute.
    window.location.hash = '#/login?notice=signed-out';
  }

  /**
   * Opens the keyboard shortcuts help modal.
   * @returns {void}
   */
  function showShortcuts() {
    // Fill the modal body with the generated shortcuts table.
    $('#shortcuts-body').innerHTML = V.shortcutsTable();
    // Open it.
    modals.shortcuts.show();
  }

  /**
   * Focuses the search box, navigating to the applications page first if needed.
   * @returns {void}
   */
  function focusSearch() {
    // Already on the list: focus the search input directly, then stop.
    if (state.route.name === 'applications') { const s = $('#search-input'); if (s) s.focus(); return; }
    // Otherwise ask render() to focus the input after the page loads...
    state.pendingFocus = 'search-input';
    // ...and navigate there.
    window.location.hash = '#/applications';
  }

  /**
   * Central dispatcher for every button with a data-action attribute (event delegation target).
   * @param {string} action - the data-action value (e.g. 'edit-app').
   * @param {HTMLElement} el - the clicked element; other data-* attributes carry parameters (id, status, days...).
   * @returns {void}
   * Why: one switch statement documents every UI action in the app in one place.
   */
  function handleAction(action, el) {
    // Most actions target an application: read its id from data-id.
    const id = el.dataset.id;
    // Choose the handler by action name.
    switch (action) {
      // Open the empty form.
      case 'add-app': openForm(); break;
      // Open the form for this record, optionally focusing a specific field.
      case 'edit-app': openForm(id, el.dataset.focus); break;
      // Delete with confirmation.
      case 'delete-app': deleteApp(id); break;
      // Mark follow-up done.
      case 'complete-followup': completeFollowUp(id, el); break;
      // Push the follow-up out by N days (Number() converts the text; default 3 if missing/invalid).
      case 'snooze': snooze(id, Number(el.dataset.days) || 3, el); break;
      // Open the follow-up modal.
      case 'schedule-followup': openFollowModal(id); break;
      // Remove the follow-up.
      case 'clear-followup': clearFollowUpAction(id); break;
      // Change status via a button.
      case 'set-status': setStatus(id, el.dataset.status, el); break;
      // Delete a note (with Undo).
      case 'delete-note': deleteNote(id, el.dataset.note); break;
      // Clear recruiter details.
      case 'clear-contact': clearContact(id); break;
      // Copy text to the clipboard, e.g. an email address.
      case 'copy':
        // Clipboard API returns a Promise: .then(success, failure) handles both outcomes. Only used if the browser supports it.
        if (navigator.clipboard) navigator.clipboard.writeText(el.dataset.text).then(() => toast('Copied to clipboard.', 'info'), () => toast('Copy failed. Select the text and copy it instead.', 'warning'));
        // Leave the switch.
        break;
      // Choose board or table view explicitly.
      case 'set-view':
        // Whitelist the value: anything other than 'board' becomes 'table'.
        state.settings.listView = el.dataset.view === 'board' ? 'board' : 'table';
        // Persist.
        saveSettings();
        // Redraw.
        render();
        // Leave the switch.
        break;
      // Apply a status filter taken from the element's data-value attribute.
      case 'filter-status':
        // Copy the filters and replace status (spread keeps the other filters; no mutation).
        state.ui.filters = { ...state.ui.filters, status: el.dataset.value };
        // Redraw.
        render();
        // Leave the switch.
        break;
      // Reset filters.
      case 'clear-filters':
        // Back to the defaults.
        state.ui.filters = { ...JT.filters.DEFAULT_FILTERS };
        // Redraw.
        render();
        // Leave the switch.
        break;
      // Download CSV.
      case 'export-csv': exportCsv(); break;
      // Download JSON backup.
      case 'export-json': exportJson(); break;
      // Open the hidden file picker by clicking it programmatically.
      case 'import': { const f = $('#import-file'); if (f) f.click(); break; }
      // Load sample data.
      case 'reset-demo': resetDemo(); break;
      // Delete everything.
      case 'clear-all': clearAll(); break;
      // Open the command palette.
      case 'open-palette': openPalette(); break;
      // Sign out.
      case 'sign-out': signOut(); break;
      // Show keyboard shortcuts.
      case 'show-shortcuts': showShortcuts(); break;
      // Smoothly scroll to the overview section, but jump instantly if the user prefers reduced motion.
      case 'scroll-overview': { const o = document.getElementById('overview'); if (o) o.scrollIntoView({ behavior: FX.motionOK() ? 'smooth' : 'auto', block: 'start' }); break; }
      // Calendar previous/next month: both cases share the code below (fall-through).
      case 'cal-prev':
      // Braces create a scope for the local constant.
      case 'cal-next': {
        // Start from the first day of the displayed month (or the current month).
        const base = U.parseISODate(`${state.ui.calMonth || today().slice(0, 7)}-01`);
        // Move the Date forward or back by one month.
        base.setMonth(base.getMonth() + (action === 'cal-next' ? 1 : -1));
        // Store it as 'YYYY-MM' (first 7 characters of the ISO date).
        state.ui.calMonth = U.toISODate(base).slice(0, 7);
        // Redraw the calendar.
        render();
        // Leave the switch.
        break;
      }
      // Click a calendar day to select it; clicking the same day again deselects (ternary).
      case 'cal-day':
        state.ui.calSelected = state.ui.calSelected === el.dataset.date ? null : el.dataset.date;
        // Redraw.
        render();
        // Leave the switch.
        break;
      // Unknown actions are ignored.
      default: break;
    }
  }

  /* ======================= Command palette ======================= */

  /**
   * Scores how well a search string matches a label (higher is better, 0 means no match).
   * @param {string} text - lowercase label to search in.
   * @param {string} q - lowercase search text.
   * @returns {number} score; 0 if the letters of q are not found in order.
   * Why: lets the palette match 'addapp' to 'Add application' ("fuzzy" matching).
   */
  function fuzzyScore(text, q) {
    // Look for the exact substring first.
    const idx = text.indexOf(q);
    // Exact matches score high; earlier position scores better.
    if (idx !== -1) return 200 - idx;
    // Position in the text where the next letter search starts.
    let ti = 0;
    // Running score.
    let score = 0;
    // Check each typed character in order.
    for (const ch of q) {
      // Ignore spaces in the query.
      if (ch === ' ') continue;
      // Find this character at or after the last matched position.
      const found = text.indexOf(ch, ti);
      // A letter is missing: not a match.
      if (found === -1) return 0;
      // Bonus for consecutive letters (3) over scattered ones (1).
      score += found === ti ? 3 : 1;
      // Continue searching after this match.
      ti = found + 1;
    }
    // Final fuzzy score.
    return score;
  }

  /**
   * Builds the list of palette commands (actions, pages, applications) matching a query.
   * @param {string} query - text typed in the palette.
   * @returns {Object[]} up to 12 command objects { label, icon, hint, run }.
   */
  function paletteCommands(query) {
    // Helper that returns a function navigating to a route (a function that returns a function, i.e. a closure over r).
    const go = (r) => () => { window.location.hash = `#/${r}`; };
    // Action commands. 'run' is a callback executed when chosen; 'hint' is a shortcut key shown on the right.
    const actions = [
      { label: 'Add application', icon: 'bi-plus-lg', hint: 'N', run: () => openForm() },
      { label: 'Search applications', icon: 'bi-search', hint: '/', run: focusSearch },
      { label: 'Export applications as CSV', icon: 'bi-filetype-csv', run: exportCsv },
      { label: 'Backup data as JSON', icon: 'bi-filetype-json', run: exportJson },
      { label: `${state.settings.sound ? 'Mute' : 'Enable'} sound effects`, icon: state.settings.sound ? 'bi-volume-mute' : 'bi-volume-up', run: toggleSound },
      { label: 'Toggle list / board view', icon: 'bi-kanban', hint: 'B', run: () => { if (state.route.name !== 'applications') window.location.hash = '#/applications'; toggleView(); } },
      { label: 'Show keyboard shortcuts', icon: 'bi-keyboard', hint: '?', run: showShortcuts },
      { label: 'Sign out', icon: 'bi-box-arrow-right', run: signOut },
    ];
    // Page navigation entries as [label, route, icon] tuples...
    const nav = [['Dashboard', 'dashboard', 'bi-speedometer2'], ['Applications', 'applications', 'bi-collection'], ['Follow-ups', 'followups', 'bi-bell'],
      ['Contacts', 'contacts', 'bi-person-lines-fill'], ['Trophies', 'trophies', 'bi-award'], ['Settings', 'settings', 'bi-gear']]
      // ...converted into command objects by array destructuring in map().
      .map(([label, r, icon]) => ({ label: `Go to ${label}`, icon, hint: 'Page', run: go(r) }));
    // One command per application so users can jump straight to its page; encodeURIComponent makes the id URL-safe.
    const apps = state.apps.map((a) => ({ label: `${a.company}: ${a.jobTitle}`, icon: 'bi-briefcase', hint: a.status, run: go(`app/${encodeURIComponent(a.id)}`) }));
    // Normalise the query.
    const q = query.trim().toLowerCase();
    // Empty query: show a short default list (first 4 actions, all pages, first 4 applications).
    if (!q) return [...actions.slice(0, 4), ...nav, ...apps.slice(0, 4)];
    // With a query: search across everything.
    return [...actions, ...nav, ...apps]
      // Pair each command with its fuzzy score.
      .map((c) => ({ c, s: fuzzyScore(c.label.toLowerCase(), q) }))
      // Drop non-matches.
      .filter((x) => x.s > 0)
      // Best score first.
      .sort((a, b) => b.s - a.s)
      // Limit the list to 12 items.
      .slice(0, 12)
      // Unwrap back to plain command objects.
      .map((x) => x.c);
  }

  /**
   * Redraws the palette list and highlights the selected item.
   * @returns {void}
   */
  function renderPalette() {
    // Destructure the commands and highlighted index.
    const { items, index } = state.palette;
    // The <ul> element.
    const list = $('#palette-list');
    // Build one <li> per command (map + join), or an empty message. The ARIA attributes (role, aria-selected) make it a screen-reader friendly listbox. Labels are escaped; the multi-line template and nested conditional hint are explained here because comments cannot be placed inside the string.
    list.innerHTML = items.length
      ? items.map((c, i) => `<li role="option" id="pal-${i}" class="pal-item ${i === index ? 'on' : ''}" aria-selected="${i === index}" data-pal="${i}">
          <i class="bi ${c.icon}" aria-hidden="true"></i><span class="flex-grow-1 text-truncate">${esc(c.label)}</span>${c.hint ? `<span class="pal-hint">${esc(c.hint)}</span>` : ''}</li>`).join('')
      : '<li class="pal-empty">No matching commands.</li>';
    // Tell assistive tech which option is currently highlighted while focus stays in the input.
    $('#palette-input').setAttribute('aria-activedescendant', items.length ? `pal-${index}` : '');
    // The highlighted item.
    const on = list.querySelector('.on');
    // Scroll the list just enough to keep it visible (keyboard arrow navigation).
    if (on) on.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Opens the Ctrl/Cmd+K command palette.
   * @returns {void}
   */
  function openPalette() {
    // Don't open on top of another modal or on login screens.
    if (document.querySelector('.modal.show') || JT.authUI.isAuthRoute(state.route.name)) return;
    // The search input.
    const input = $('#palette-input');
    // Clear old text.
    input.value = '';
    // Start with the default commands, first one highlighted.
    state.palette = { items: paletteCommands(''), index: 0 };
    // Draw the list.
    renderPalette();
    // Focus the input once visible (once).
    $('#paletteModal').addEventListener('shown.bs.modal', () => input.focus(), { once: true });
    // Open the modal.
    modals.palette.show();
  }

  /**
   * Runs the chosen palette command after the palette closes.
   * @param {number} i - index into state.palette.items.
   * @returns {void}
   * Why: waiting for 'hidden' avoids two modals overlapping when a command opens another modal.
   */
  function runPaletteItem(i) {
    // Get the command object.
    const cmd = state.palette.items[i];
    // Invalid index.
    if (!cmd) return;
    // Run the command only after the palette has finished closing (once).
    $('#paletteModal').addEventListener('hidden.bs.modal', () => cmd.run(), { once: true });
    // Start closing the palette.
    modals.palette.hide();
  }

  /* ======================= Event wiring ======================= */

  /**
   * Attaches every global event listener ONCE at start-up.
   * @returns {void}
   * Why: because markup is re-created on every render, listeners live on document (event delegation) and look at e.target.
   */
  function bindEvents() {
    // ONE click listener for the whole page. Events bubble up from the clicked element to document, so we inspect e.target.
    document.addEventListener('click', (e) => {
      // closest() walks up the DOM to find the nearest ancestor (or itself) matching the selector. This one looks for 'quick date' buttons in the application form.
      const quick = e.target.closest('[data-quick-date]');
      // Set the follow-up date field to today + N days, then stop handling this click.
      if (quick) { $('#f-followUpDate').value = U.addDays(today(), Number(quick.dataset.quickDate)); return; }
      // Same idea for the quick-date buttons in the follow-up modal.
      const fq = e.target.closest('[data-follow-quick]');
      // Fill the follow-up modal date and stop.
      if (fq) { $('#follow-date').value = U.addDays(today(), Number(fq.dataset.followQuick)); return; }
      // Was a command palette row clicked?
      const pal = e.target.closest('[data-pal]');
      // Run that palette command and stop.
      if (pal) { runPaletteItem(Number(pal.dataset.pal)); return; }

      // Was a table row clicked? Rows carry the link target in data-row-href.
      const row = e.target.closest('tr[data-row-href]');
      // Navigate to the row's link, unless the click was on an interactive child (link, button, select, input, label) which keeps its own behaviour.
      if (row && !e.target.closest('a, button, select, input, label')) { window.location.hash = row.dataset.rowHref; return; }

      // Find the nearest element with a data-action.
      const el = e.target.closest('[data-action]');
      // Ignore clicks that are not on an action, and SELECT/INPUT (they use the 'change' event instead).
      if (!el || el.tagName === 'SELECT' || el.tagName === 'INPUT') return;
      // Stop default browser behaviour (e.g. following a link href='#').
      e.preventDefault();
      // Dispatch to the central action switch.
      handleAction(el.dataset.action, el);
    });

    // 'change' fires when a select/checkbox/file input value is committed. Also delegated from document.
    document.addEventListener('change', (e) => {
      // The element that changed (short name 't').
      const t = e.target;
      // Status dropdown changed: apply the new status. matches() tests whether the element fits a CSS selector.
      if (t.matches('[data-action="status-change"]')) { setStatus(t.dataset.id, t.value, t); return; }
      // A filter or sort dropdown on the list page.
      if (t.matches('select[data-filter]')) {
        // Sort is a saved preference...
        if (t.dataset.filter === 'sort') { state.settings.sort = t.value; saveSettings(); }
        // ...whereas other filters are temporary UI state. [t.dataset.filter] is a computed property name: the key is the filter's name.
        else state.ui.filters = { ...state.ui.filters, [t.dataset.filter]: t.value };
        // Redraw only the results area.
        renderResults();
        // Handled; stop.
        return;
      }
      // A checkbox on the Settings page; data-setting names the setting.
      if (t.matches('[data-setting]')) {
        // Store true/false under that setting name (bracket notation with a dynamic key).
        state.settings[t.dataset.setting] = t.checked;
        // Persist and apply.
        saveSettings();
        // Give audible feedback when sound is switched on.
        if (t.dataset.setting === 'sound' && t.checked) FX.sound('tick');
        // Turn the animated background on or off.
        if (t.dataset.setting === 'liveBg') JT.world.setEnabled(t.checked);
        // Let the background scene re-read the motion preference.
        if (t.dataset.setting === 'reduceMotion') JT.world.refresh();
        // Redraw the settings page.
        render();
        // Handled.
        return;
      }
      // A file was chosen for import: process the first file, then clear the input so choosing the same file again re-triggers 'change'.
      if (t.id === 'import-file') { handleImport(t.files[0]); t.value = ''; return; }
      // A status radio was picked in the form: clear its validation error.
      if (t.name === 'status' && t.closest('#status-picker')) showFieldError('status', '');
    });

    // debounce delays the function until typing pauses for 120 ms, so we don't re-render on every keystroke.
    const runSearch = U.debounce(() => renderResults(), 120);
    // Same for the contacts search (150 ms), which re-renders the whole page.
    const runContactSearch = U.debounce(() => render(), 150);
    // 'input' fires on every keystroke in text fields (delegated).
    document.addEventListener('input', (e) => {
      // The typing element.
      const t = e.target;
      // Applications search box: store the text in state and run the debounced search.
      if (t.matches('[data-filter="query"]')) { state.ui.filters = { ...state.ui.filters, query: t.value }; runSearch(); return; }
      // Contacts search box: store text and run the debounced render.
      if (t.matches('[data-contact-search]')) { state.ui.contactQuery = t.value; runContactSearch(); return; }
      // Palette input: recompute matching commands, reset the highlight to the first, redraw.
      if (t.id === 'palette-input') { state.palette = { items: paletteCommands(t.value), index: 0 }; renderPalette(); return; }
      // Remove the red error from the note box as soon as the user types again.
      if (t.classList.contains('is-invalid') && t.closest('.note-form')) t.classList.remove('is-invalid');
    });

    // Re-validate a field as soon as the user fixes it.
    // 'focusout' (a bubbling version of blur) fires when a field loses focus, so we can validate it right after the user leaves it.
    $('#app-form').addEventListener('focusout', (e) => {
      // The field that lost focus.
      const t = e.target;
      // Only react to real form fields (they have name and an id starting with 'f-').
      if (!t.name || !t.id || !t.id.startsWith('f-')) return;
      // Validate the whole form to get current messages.
      const errors = JT.validation.validateApplication(readForm());
      // Proceed if the field was already flagged, or has a problem.
      if (t.classList.contains('is-invalid') || errors[t.name]) {
        // But don't nag about an untouched empty field: show/clear errors only if it was flagged or has text.
        if (t.classList.contains('is-invalid') || t.value) showFieldError(t.name, errors[t.name]);
      }
    });

    // Delegated 'submit' listener for all forms that have a data-form attribute.
    document.addEventListener('submit', (e) => {
      // Find the submitted form's marker.
      const form = e.target.closest('[data-form]');
      // Not one of ours.
      if (!form) return;
      // Stop the browser from reloading the page (we handle saving ourselves).
      e.preventDefault();
      // Pick behaviour by form type.
      switch (form.dataset.form) {
        // Add/edit application form.
        case 'application': saveForm(); break;
        // Add-note form.
        case 'note': addNote(form); break;
        // Follow-up modal form.
        case 'followup': saveFollowUp(form); break;
        // Display name form on the settings page.
        case 'profile': {
          // Trim spaces and limit to 40 characters.
          const name = form.elements.playerName.value.trim().slice(0, 40);
          // Use the typed name, or fall back to the default when empty.
          state.settings.playerName = name || S.DEFAULT_SETTINGS.playerName;
          // Persist.
          saveSettings();
          // Confirm.
          toast('Display name saved.');
          // Redraw with the new name.
          render();
          // Leave the switch.
          break;
        }
        // Unknown forms ignored.
        default: break;
      }
    });

    // Kanban drag & drop
    // Remembers which application card is currently being dragged (a closure variable shared by the drag listeners).
    let dragId = null;
    // Drag started on something draggable.
    document.addEventListener('dragstart', (e) => {
      // Guard that the target is an Element, then find the Kanban card (data-drag-id).
      const card = e.target instanceof Element && e.target.closest('[data-drag-id]');
      // Not a card.
      if (!card) return;
      // Remember its application id.
      dragId = card.dataset.dragId;
      // Store the id in the drag payload (required for Firefox to allow dragging).
      e.dataTransfer.setData('text/plain', dragId);
      // Show a 'move' cursor.
      e.dataTransfer.effectAllowed = 'move';
      // Style the card as being dragged.
      card.classList.add('dragging');
      // Page-level class that highlights drop targets.
      document.body.classList.add('is-dragging');
    });
    // Drag finished (dropped or cancelled): clean up.
    document.addEventListener('dragend', () => {
      // Forget the card.
      dragId = null;
      // Remove drag styling from everything.
      document.querySelectorAll('.dragging, .drop-hover').forEach((x) => x.classList.remove('dragging', 'drop-hover'));
      // Remove the page-level class.
      document.body.classList.remove('is-dragging');
    });
    // Fires continuously while hovering during a drag.
    document.addEventListener('dragover', (e) => {
      // Find the Kanban column under the cursor.
      const col = e.target instanceof Element && e.target.closest('[data-drop-status]');
      // Ignore if not over a column or nothing is being dragged.
      if (!col || !dragId) return;
      // Calling preventDefault on dragover is what ALLOWS dropping here.
      e.preventDefault();
      // Show a move cursor.
      e.dataTransfer.dropEffect = 'move';
      // Remove the highlight from any other column.
      document.querySelectorAll('.drop-hover').forEach((x) => { if (x !== col) x.classList.remove('drop-hover'); });
      // Highlight this column.
      col.classList.add('drop-hover');
    });
    // Card dropped.
    document.addEventListener('drop', (e) => {
      // Find the column dropped onto.
      const col = e.target instanceof Element && e.target.closest('[data-drop-status]');
      // Not a column.
      if (!col) return;
      // Prevent the browser's default drop behaviour (e.g. opening a link).
      e.preventDefault();
      // Read the id from the payload, or fall back to dragId.
      const id = e.dataTransfer.getData('text/plain') || dragId;
      // Remove the highlight.
      col.classList.remove('drop-hover');
      // Move the application to the column's status (reuses the normal status change logic, including XP).
      if (id) setStatus(id, col.dataset.dropStatus, col);
    });

    // Keyboard shortcuts
    // Supports two-key shortcuts like 'g' then 'd'. This flag means 'g' was just pressed.
    let gPending = false;
    // Timer id that cancels the 'g' state after a short delay.
    let gTimer = null;
    // One keydown listener for all keyboard shortcuts.
    document.addEventListener('keydown', (e) => {
      // No shortcuts on login screens.
      if (JT.authUI.isAuthRoute(state.route.name)) return;
      // The focused element.
      const t = e.target;
      // Is the user typing in a form field? Then single-letter shortcuts must not fire.
      const typing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable;
      // The key pressed (e.g. 'k', 'Enter', 'ArrowDown').
      const key = e.key;
      // Ctrl+K (or Cmd+K on Mac) opens the palette; preventDefault blocks the browser's own shortcut.
      if ((e.ctrlKey || e.metaKey) && key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); return; }
      // Ctrl/Cmd+Enter inside the form submits it. requestSubmit() runs normal validation and fires the submit event.
      if ((e.ctrlKey || e.metaKey) && key === 'Enter' && t.closest('#app-form')) { e.preventDefault(); $('#app-form').requestSubmit(); return; }
      // Keys inside the palette input control the list.
      if (t.id === 'palette-input') {
        // Number of results.
        const n = state.palette.items.length;
        // Move highlight down, wrapping to the top with modulo (%).
        if (key === 'ArrowDown') { e.preventDefault(); state.palette.index = n ? (state.palette.index + 1) % n : 0; renderPalette(); }
        // Move highlight up, wrapping to the bottom (adding n avoids negative numbers).
        if (key === 'ArrowUp') { e.preventDefault(); state.palette.index = n ? (state.palette.index - 1 + n) % n : 0; renderPalette(); }
        // Run the highlighted command.
        if (key === 'Enter') { e.preventDefault(); runPaletteItem(state.palette.index); }
        // Palette handled the key; stop.
        return;
      }
      // Escape in the search box clears the text and results.
      if (key === 'Escape' && t.id === 'search-input' && t.value) { t.value = ''; state.ui.filters = { ...state.ui.filters, query: '' }; renderResults(); return; }
      // Ignore single-key shortcuts while typing, with modifiers held, or when a modal is open.
      if (typing || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('.modal.show')) return;

      // The previous key was 'g': this key chooses the page.
      if (gPending) {
        // Reset the pending state.
        gPending = false;
        // Second key -> route name (d=dashboard, a=applications...).
        const map = { d: 'dashboard', a: 'applications', f: 'followups', c: 'contacts', t: 'trophies', s: 'settings' };
        // Look up the route (undefined if the key isn't mapped).
        const r = map[key.toLowerCase()];
        // Navigate if the key mapped to a page.
        if (r) { e.preventDefault(); window.location.hash = `#/${r}`; }
        // Handled.
        return;
      }
      // Single-key shortcuts.
      switch (key) {
        // Start a 'go to' sequence.
        case 'g': case 'G':
          // Wait for the second key.
          gPending = true;
          // Cancel any earlier timer.
          clearTimeout(gTimer);
          // Give up after 1.2 seconds if no second key arrives.
          gTimer = setTimeout(() => { gPending = false; }, 1200);
          // Leave the switch.
          break;
        // N opens a new application form.
        case 'n': case 'N': e.preventDefault(); openForm(); break;
        // '/' focuses search.
        case '/': e.preventDefault(); focusSearch(); break;
        // '?' shows the shortcuts help.
        case '?': e.preventDefault(); showShortcuts(); break;
        // B toggles board/table view, only on the applications page.
        case 'b': case 'B': if (state.route.name === 'applications') { e.preventDefault(); toggleView(); } break;
        // Other keys do nothing.
        default: break;
      }
    });

    // Whenever the URL hash changes (links, Back button), re-route and render.
    window.addEventListener('hashchange', onRoute);

    // Re-render when the day rolls over so overdue states stay correct.
    // Remember which day we last rendered.
    let lastDay = today();
    // If the calendar day changed while the tab stayed open, redraw so overdue badges are correct.
    const rerenderIfNewDay = () => {
      // New day and not on a login screen: update lastDay and render.
      if (today() !== lastDay && !JT.authUI.isAuthRoute(state.route.name)) { lastDay = today(); render(); }
    };
    // Check once a minute.
    setInterval(rerenderIfNewDay, 60000);
    // Also check immediately when the user returns to the tab (timers are throttled in background tabs).
    document.addEventListener('visibilitychange', () => { if (!document.hidden) rerenderIfNewDay(); });
  }

  /* ======================= Boot ======================= */

  /**
   * Tells the user what happened when saved data was loaded.
   * @param {Object} info - result of S.loadApplications(): { status: 'corrupt'|'unavailable'|'partial'|'seeded', invalid? }.
   * @returns {void}
   * Why: data problems should never be silent; each status gets a banner or a toast.
   */
  function showLoadNotice(info) {
    // The persistent banner area at the top of the page.
    const banner = $('#banner');
    // Saved data could not be parsed.
    if (info.status === 'corrupt') {
      // Banner with a button to load sample data (a data-action handled by the click delegation); the backup key name is shown in <code>.
      banner.innerHTML = `<div class="alert alert-warning d-flex gap-3 align-items-start mt-3 mb-0" role="alert">
        <i class="bi bi-exclamation-triangle-fill fs-4" aria-hidden="true"></i>
        <div class="flex-grow-1"><b>We couldn’t read your saved applications.</b><div class="small">The saved data looks damaged. A copy was kept in this browser as <code>${S.KEYS.corrupt}</code>. You can start fresh or load demo data.</div></div>
        <button class="btn btn-sm btn-outline-secondary" data-action="reset-demo">Load sample data</button></div>`;
    } else if (info.status === 'unavailable') {
      // localStorage is blocked (e.g. private mode): warn that changes won't persist.
      banner.innerHTML = `<div class="alert alert-warning mt-3 mb-0 small" role="alert"><i class="bi bi-exclamation-triangle-fill" aria-hidden="true"></i>
        Browser storage is unavailable (private browsing or blocked site data). You’re seeing sample data, and changes won’t be kept after a refresh.</div>`;
    } else if (info.status === 'partial') {
      // Some records were invalid and skipped; the rest loaded.
      toast(`${U.plural(info.invalid, 'saved record')} couldn’t be read and ${info.invalid === 1 ? 'was' : 'were'} skipped. The rest loaded normally.`, 'warning', { timeout: 8000 });
    } else if (info.status === 'seeded') {
      // First run: sample data was created so the app isn't empty.
      toast('Sample data loaded so you can explore. You can clear it anytime in Settings.', 'info', { timeout: 6000 });
    }
  }

  /**
   * App start-up: load settings and data, create modals, wire events, init modules, then show the first screen.
   * @returns {Promise<void>}
   */
  async function boot() {
    // Load saved preferences from localStorage (with defaults).
    state.settings = S.loadSettings();
    // Apply the motion preference.
    applyTheme();
    // Give the effects module the sound/motion settings.
    FX.configure({ reduceMotion: state.settings.reduceMotion, sound: state.settings.sound });

    // Load saved applications; the result says whether data was fine, corrupt, partial, etc.
    const info = S.loadApplications();
    // Put the loaded applications into state.
    state.apps = info.apps;

    // Create each Bootstrap Modal controller once so we can call show()/hide() later.
    modals.app = new bootstrap.Modal('#appModal');
    // Confirm dialog modal.
    modals.confirm = new bootstrap.Modal('#confirmModal');
    // Follow-up modal.
    modals.follow = new bootstrap.Modal('#followModal');
    // Level-up modal.
    modals.level = new bootstrap.Modal('#levelModal');
    // Command palette modal.
    modals.palette = new bootstrap.Modal('#paletteModal');
    // Keyboard shortcuts modal.
    modals.shortcuts = new bootstrap.Modal('#shortcutsModal');
    // Generate the status radio buttons in the form.
    buildStatusPicker();
    // Attach all global event listeners (once).
    bindEvents();
    // Start the animated background, honouring the user's 'live background' setting.
    JT.world.init({ enabled: state.settings.liveBg });
    // Initialise the login/sign-up screens, passing in our toast function and a callback.
    JT.authUI.init({
      // Shorthand for toast: toast, so the auth UI can show notifications.
      toast,
      // Method shorthand: runs after a new account is created.
      onSignedUp(user) {
        // Use the new account's first name as the display name if it was never customised.
        // First word of the new user's name.
        const first = String(user.name || '').trim().split(/\s+/)[0];
        // Only if the user never customised their display name...
        if (first && state.settings.playerName === S.DEFAULT_SETTINGS.playerName) {
          // ...use their first name (max 40 characters).
          state.settings.playerName = first.slice(0, 40);
          // Persist it.
          saveSettings();
        }
      },
    });

    // Load saved achievements/level, if any.
    const savedGame = S.loadGame();
    // Use saved progress, or create a baseline on first run so existing data doesn't spam unlock toasts.
    if (savedGame) state.game = savedGame; else baselineGame();

    // Wait for the auth module to restore any existing session before routing.
    await JT.auth.init();
    // If the provider ends the session (expiry, sign-out in another tab), leave protected screens.
    // Subscribe to auth changes (expiry, sign-out in another tab).
    JT.auth.onChange((session) => {
      // Are we already on a login-type screen?
      const onAuthScreen = JT.authUI.isAuthRoute(state.route.name);
      // Session ended unexpectedly while in the app: send to login with a notice.
      if (!session && !state.signingOut && !onAuthScreen) window.location.hash = '#/login?notice=session-ended';
      // Session started while on a login screen: re-run routing so the guard redirects into the app.
      else if (session && onAuthScreen) onRoute();
    });

    // Start-up is done.
    state.booting = false;
    // Queue the load notice for the first render inside the app.
    state.pendingLoadInfo = info;
    // Show the first screen based on the URL.
    onRoute();
  }

  // Expose a tiny debug surface for developers poking around in DevTools.
  // Publish a small public API (JT.app) for DevTools debugging and for other modules that need render/toast/commit.
  JT.app = { state, render, commit, toast };

  // If the HTML is still loading, wait for DOMContentLoaded so the elements exist before boot()...
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  // ...otherwise the DOM is ready, so start immediately.
  else boot();
// Close the IIFE and run it now. globalThis.JT = globalThis.JT || {} reuses the existing JT namespace (or creates it) and passes it in as the JT parameter at the top.
})(globalThis.JT = globalThis.JT || {});
