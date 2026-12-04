/**
 * experience.js — the signature interface layer (GSAP-powered):
 *   cursor   a lagging ring + dot that morphs over interactive things
 *            ("OPEN" on rows, "DRAG" on board cards)
 *   ticker   a live broadcast feed of your recent XP events (infinite marquee,
 *            slows to a crawl on hover)
 *   wipe     page transitions: three blue shutters sweep across with the
 *            destination name decoded in the middle
 * Each piece degrades gracefully without GSAP or with reduced motion.
 *
 * How it fits into the app:
 *  - JT.experience.init() is called once at start-up by app.js (cursor and
 *    ticker hover). app.js calls ticker(player) after each render with the
 *    snapshot from game.js, and wraps route changes in wipe(routeName, swap).
 *  - It calls JT.motion (gs() returns the GSAP library or null, scramble()
 *    does the text-decode effect), JT.fx.motionOK() (is motion allowed?),
 *    JT.utils (escapeHtml, timeAgo) and JT.STATUS_META (icons per status).
 *
 * Key concepts:
 *  - GSAP is an animation library loaded from a script tag; every use is
 *    guarded, because it may be missing and the user may prefer reduced motion.
 *  - quickTo: a GSAP helper that creates a fast, reusable setter which smoothly
 *    chases a changing value (ideal for a cursor that follows the mouse).
 *  - Event delegation: one pointermove listener on the document decides what
 *    the cursor is over using element.closest(selector), instead of attaching
 *    listeners to every element.
 */
// IIFE: private scope for this file; JT is the shared app namespace.
(function (JT) {
  // Strict mode makes mistakes throw instead of failing silently.
  'use strict';

  // Alias for utilities.
  const U = JT.utils;
  // Alias for the HTML-escaping helper; used before inserting any user text into innerHTML so it cannot inject markup.
  const esc = U.escapeHtml;
  // Returns the GSAP object, or null/undefined when GSAP is not loaded. Called lazily because the library may load after this file.
  const g = () => JT.motion.gs();
  // Returns true when animation is allowed (the user has not asked for reduced motion and animations are enabled).
  const ok = () => JT.fx.motionOK();

  /* ---------- Custom cursor ---------- */

  /**
   * Sets up the custom cursor (a ring and a dot that follow the mouse).
   * @returns {void}
   * Why: gives the app a distinctive feel and shows hints such as OPEN or DRAG; it removes itself on touch devices or without GSAP.
   */
  function initCursor() {
    // The container element for the cursor, defined in index.html.
    const root = document.getElementById('cursor');
    // No container on this page: nothing to do.
    if (!root) return;
    // matchMedia('(pointer: fine)') is true on devices with a precise pointer such as a mouse; the typeof check protects older environments.
    const fine = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
    // On touch devices or without GSAP remove the cursor markup entirely and stop.
    if (!fine || !g()) { root.remove(); return; }
    // Cache the GSAP object.
    const gs = g();
    // The big lagging circle.
    const ring = root.querySelector('.cur-ring');
    // The small dot that sticks closely to the pointer.
    const dot = root.querySelector('.cur-dot');
    // The text label ("OPEN", "DRAG") shown inside the ring.
    const label = root.querySelector('.cur-label');
    // Centre both elements on their position by shifting them back 50 percent of their own size.
    gs.set([ring, dot], { xPercent: -50, yPercent: -50 });
    // quickTo creates fast setter functions. The ring uses a longer duration (0.5s) so it lags behind the mouse; 'power3' is an easing curve.
    const rx = gs.quickTo(ring, 'x', { duration: 0.5, ease: 'power3' });
    // Same for the ring's vertical position.
    const ry = gs.quickTo(ring, 'y', { duration: 0.5, ease: 'power3' });
    // The dot uses a very short duration (0.08s) so it feels attached to the pointer.
    const dx = gs.quickTo(dot, 'x', { duration: 0.08, ease: 'power3' });
    // Dot vertical position.
    const dy = gs.quickTo(dot, 'y', { duration: 0.08, ease: 'power3' });
    // The current cursor mode ('' = default); remembered so we only animate when it changes.
    let mode = '';

    // Switches the cursor's look. `text` is the optional label to show.
    const setMode = (next, text = '') => {
      // Nothing to do if the mode is unchanged (avoids restarting animations on every mouse move).
      if (next === mode) return;
      // Remember the new mode.
      mode = next;
      // Expose the mode as a data attribute so CSS can style each mode.
      root.dataset.mode = next;
      // Set the label text inside the ring.
      label.textContent = text;
      // Look up the ring scale for the mode; `?? 1` (nullish coalescing) falls back to 1 for unknown modes.
      const scale = { '': 1, link: 1.7, open: 2.6, drag: 2.6, text: 0.4 }[next] ?? 1;
      // Animate the ring to that scale with a springy ease; overwrite 'auto' stops conflicting tweens.
      gs.to(ring, { scale, duration: 0.45, ease: 'back.out(2)', overwrite: 'auto' });
      // Hide the dot in text mode (0), shrink it in other special modes (0.5), full size in default mode (1).
      gs.to(dot, { scale: next === 'text' ? 0 : next ? 0.5 : 1, duration: 0.3, overwrite: 'auto' });
    };

    // Track the pointer everywhere on the page.
    document.addEventListener('pointermove', (e) => {
      // Ignore touch/pen input and hide the cursor when motion is disabled.
      if (e.pointerType !== 'mouse' || !ok()) { root.classList.remove('on'); return; }
      // Show the cursor (CSS class 'on').
      root.classList.add('on');
      // Send the pointer's viewport coordinates to the four smoothed setters.
      rx(e.clientX); ry(e.clientY); dx(e.clientX); dy(e.clientY);
      // The element under the pointer, if it is a real DOM element.
      const t = e.target instanceof Element ? e.target : null;
      // Without an element we cannot choose a mode.
      if (!t) return;
      // Over a text input or textarea: shrink to a thin text-caret style cursor.
      if (t.closest('input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input:not([type]), textarea')) setMode('text');
      // Over a draggable board card (but not its inner links/buttons): show DRAG.
      else if (t.closest('[data-drag-id]') && !t.closest('a, button, select')) setMode('drag', 'DRAG');
      // Over a clickable row/card that opens something (but not a nested button): show OPEN.
      else if (t.closest('tr[data-row-href], .recent-item, .stat-card, .pipe-node') && !t.closest('button, select')) setMode('open', 'OPEN');
      // Over any other interactive control: enlarge the ring slightly.
      else if (t.closest('a, button, select, label, summary, [data-action], [role="switch"], .cal-cell')) setMode('link');
      // Anywhere else: default look.
      else setMode('');
    // passive: true promises we never call preventDefault, which keeps scrolling smooth.
    }, { passive: true });
    // On press, make the ring squeeze in then spring back: fromTo with relative values ('-=0.35' / '+=0.35') changes the current scale.
    document.addEventListener('pointerdown', () => { if (ok()) gs.fromTo(ring, { scale: '-=0.35' }, { scale: '+=0.35', duration: 0.35, ease: 'back.out(3)' }); });
    // Hide the cursor when the mouse leaves the browser window.
    document.documentElement.addEventListener('mouseleave', () => root.classList.remove('on'));
  }

  /* ---------- Live ticker ---------- */

  // A signature string of the events last drawn, used to skip re-rendering when nothing changed.
  let tickerSig = '';
  // The running GSAP animation of the scrolling strip (so it can be stopped or slowed).
  let tickerTween = null;

  /**
   * Builds the HTML for one ticker entry.
   * @param {object} e an activity event (from analytics.getActivityEvents, with .xp added by game.js).
   * @returns {string} an HTML string for one item.
   * Why: each event type has its own icon and wording; user text is escaped to prevent HTML injection.
   */
  function tickerItem(e) {
    // Bold company name (escaped because users type it).
    const company = `<b>${esc(e.app.company)}</b>`;
    // Default icon: the "created" event.
    let icon = 'bi-plus-square';
    // Default wording for a created event.
    let text = `${company} added to the hunt`;
    // Status change: use that status's own icon and an arrow to the new status.
    if (e.type === 'status') {
      // Icon looked up from the shared status metadata.
      icon = JT.STATUS_META[e.status].icon;
      // The line reads "Company -> Status".
      text = `${company} <i class="bi bi-arrow-right" aria-hidden="true"></i> ${esc(e.status)}`;
    // Follow-up event.
    } else if (e.type === 'followup') {
      // Check-circle icon.
      icon = 'bi-check2-circle';
      // Wording for a completed follow-up.
      text = `Followed up with ${company}`;
    // Note event.
    } else if (e.type === 'note') {
      // Journal icon.
      icon = 'bi-journal-text';
      // Wording for a logged note.
      text = `Intel logged on ${company}`;
    }
    // Assemble the item: icon, text, the XP earned and a relative time such as "3h ago".
    return `<span class="tk-item"><i class="bi ${icon}" aria-hidden="true"></i>${text}<span class="tk-xp">+${e.xp} XP</span><span class="tk-time">${esc(U.timeAgo(e.at))}</span></span>`;
  }

  /**
   * Renders the ticker strip and starts its endless scroll.
   * @param {object} player the snapshot from game.getPlayer (uses player.events).
   * @returns {void}
   * Why: shows recent XP-earning actions as a live feed; skips work when nothing changed.
   */
  function ticker(player) {
    // The scrolling strip element.
    const track = document.getElementById('ticker-track');
    // Page has no ticker: nothing to do.
    if (!track) return;
    // Only events that earned XP, and only the 14 most recent (events are newest first).
    const events = player.events.filter((e) => e.xp > 0).slice(0, 14);
    // Cheap fingerprint of the events: timestamp + type + xp joined together.
    const sig = events.map((e) => `${e.at}${e.type}${e.xp}`).join('|');
    // Same as last time: leave the running animation alone.
    if (sig === tickerSig) return;
    // Remember the new fingerprint.
    tickerSig = sig;
    // Build the HTML for all items separated by diamond symbols, or a friendly placeholder when the feed is empty.
    const items = events.length
      ? events.map(tickerItem).join('<span class="tk-sep" aria-hidden="true">◆</span>')
      : '<span class="tk-item">Feed is quiet — log an application to go live</span>';
    // Two identical groups are placed side by side so that scrolling by exactly one group's width loops seamlessly. The second copy is hidden from screen readers.
    track.innerHTML = `<div class="ticker-group">${items}<span class="tk-sep" aria-hidden="true">◆</span></div><div class="ticker-group" aria-hidden="true">${items}<span class="tk-sep" aria-hidden="true">◆</span></div>`;
    // Stop any previous animation before starting a new one.
    if (tickerTween) { tickerTween.kill(); tickerTween = null; }
    // Get GSAP.
    const gs = g();
    // Without GSAP or with reduced motion, show a static strip.
    if (!gs || !ok()) { track.style.transform = ''; return; }
    // Wait until the next frame so the browser has laid out the new HTML and widths can be measured.
    requestAnimationFrame(() => {
      // Pixel width of one group.
      const w = track.firstElementChild.getBoundingClientRect().width;
      // Width 0 means it is not visible yet; skip.
      if (!w) return;
      // Move the strip left by one group's width, forever (repeat -1), at constant speed ('none' ease). Duration = width / 48 gives about 48 pixels per second.
      tickerTween = gs.fromTo(track, { x: 0 }, { x: -w, duration: w / 48, ease: 'none', repeat: -1 });
    });
  }

  /**
   * Makes the ticker slow down almost to a stop while the mouse is over it.
   * @returns {void}
   * Why: lets people actually read an item they are interested in.
   */
  function bindTickerHover() {
    // The visible window around the scrolling strip.
    const vp = document.querySelector('.ticker-viewport');
    // No ticker on the page.
    if (!vp) return;
    // Helper that eases the running tween's timeScale (playback speed multiplier) to `to`, if both the tween and GSAP exist.
    const slow = (to) => { if (tickerTween && g()) g().to(tickerTween, { timeScale: to, duration: 0.6, ease: 'power2.out' }); };
    // Mouse enters: slow to 12 percent speed.
    vp.addEventListener('mouseenter', () => slow(0.12));
    // Mouse leaves: back to normal speed.
    vp.addEventListener('mouseleave', () => slow(1));
  }

  /* ---------- Page wipe ---------- */

  // Friendly game-style names shown in the page transition for each route.
  const ROUTE_LABELS = {
    dashboard: 'Mission control', applications: 'Inventory', app: 'Dossier', followups: 'Mission log',
    contacts: 'Party', trophies: 'Trophy room', settings: 'Options',
  };

  // True while a transition is running, so a second one cannot start on top of it.
  let wiping = false;

  /**
   * Plays the shutter page transition and swaps the page content while the screen is covered.
   * @param {string} routeName name of the destination route (for the label).
   * @param {Function} swap callback that actually renders the new page.
   * @returns {void}
   * Why: hides the content swap behind an animation. If animation is not possible, swap() runs immediately so navigation always works.
   */
  function wipe(routeName, swap) {
    // GSAP object.
    const gs = g();
    // The overlay element holding the bars and label.
    const el = document.getElementById('wipe');
    // No GSAP, reduced motion, missing overlay or already wiping: just swap the page without animation.
    if (!gs || !ok() || !el || wiping) { swap(); return; }
    // Mark a transition as in progress.
    wiping = true;
    // The shutter bars.
    const bars = el.querySelectorAll('.wipe-bar');
    // The destination text in the middle.
    const label = el.querySelector('.wipe-label');
    // Set the label to something like "// MISSION CONTROL", falling back to the route name or empty text.
    label.textContent = `// ${(ROUTE_LABELS[routeName] || routeName || '').toUpperCase()}`;
    // Park the bars just below their final position (yPercent 101 = fully off to the bottom).
    gs.set(bars, { y: 0, yPercent: 101 });
    // Make the overlay visible.
    gs.set(el, { display: 'block' });
    // A timeline runs several tweens in sequence; onComplete resets the flag and hides the overlay when everything finishes.
    gs.timeline({ onComplete: () => { wiping = false; gs.set(el, { display: 'none' }); } })
      // Step 1: bars slide up to cover the screen, one after another (stagger).
      .to(bars, { yPercent: 0, duration: 0.36, ease: 'power4.in', stagger: 0.055 })
      // Step 2: label fades in and slides up, starting 0.12s early ('-=0.12'); onStart runs the scramble (text decode) effect.
      .fromTo(label, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.22, ease: 'power2.out', onStart: () => JT.motion.scramble(label, { duration: 320 }) }, '-=0.12')
      // Step 3: while the screen is covered, run the page swap; errors are logged so a failure cannot freeze the timeline.
      .add(() => { try { swap(); } catch (err) { console.error(err); } })
      // Step 4: after a short pause (+=0.12) the label fades out upwards.
      .to(label, { opacity: 0, y: -24, duration: 0.2, ease: 'power2.in' }, '+=0.12')
      // Step 5: bars continue upward off the screen; '<0.05' starts it 0.05s after the previous tween began.
      .to(bars, { yPercent: -101, duration: 0.5, ease: 'power4.out', stagger: 0.055 }, '<0.05');
  }

  /**
   * Initialises the interface effects that need no data (cursor and ticker hover).
   * @returns {void}
   */
  function init() {
    // Start the custom cursor.
    initCursor();
    // Wire up the slow-on-hover behaviour of the ticker.
    bindTickerHover();
  }

  // Publish the public API on the shared JT namespace.
  JT.experience = { init, ticker, wipe, ROUTE_LABELS };
// Invoke the IIFE, creating JT if needed.
})(globalThis.JT = globalThis.JT || {});
