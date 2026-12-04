/*
 * ============================================================================
 * FILE OVERVIEW: js/motion.js  (JT.motion, small UI transitions)
 * ============================================================================
 * Purpose:
 *   A tiny animation toolkit built on the browser's native Web Animations API
 *   (element.animate). It provides: a page fade-in, "FLIP" row-sliding when a
 *   list is sorted or filtered, progress bar / ring fill, a flash highlight,
 *   and toast fade in/out.
 *
 * How it fits into the app:
 *   - Called by: app.js and views.js (render a screen -> pageEnter / bars /
 *     capture + flip around list re-renders, toasts -> toastIn / toastOut,
 *     edits -> flash). background.js uses gs() to get the GSAP library.
 *   - Calls: JT.fx.motionOK() before every animation so reduced-motion users
 *     get no movement (so fx.js must be loaded first).
 *
 * Key concepts:
 *   - Web Animations API: el.animate(keyframes, options) returns an Animation.
 *   - FLIP (First, Last, Invert, Play): measure positions before, measure
 *     after, then animate from the old position to the new one.
 *   - Many functions are deliberate no-ops: old decorative effects were
 *     removed, but call sites remain, so the names must still exist.
 */
/**
 * motion.js: small, restrained transitions using the native Web Animations API.
 * The public API matches the previous engine so callers stay unchanged.
 * Decorative UI effects (scroll reveals, magnetic buttons, tilt, XP orbs,
 * text scrambles, sliding nav ink) are intentionally no-ops. gs() exposes the
 * GSAP core, which only the particle scene (background.js) uses.
 * Everything is skipped when the user prefers reduced motion.
 */
// IIFE: runs immediately and keeps its variables private; the JT namespace object is passed in at the bottom.
(function (JT) {
  // Strict mode: turns silent mistakes into thrown errors.
  'use strict';

  // Arrow function shortcut: "is animation allowed?". Evaluated lazily on each call so it
  // follows setting changes, and it reads JT.fx at call time (not load time).
  const ok = () => JT.fx.motionOK();
  // Named easing curves (CSS cubic-bezier strings). "out" decelerates (good for entering things);
  // "in" accelerates (good for things leaving). Note: "in" and "out" are fine as object keys.
  const EASE = { out: 'cubic-bezier(.2, .8, .2, 1)', in: 'cubic-bezier(.4, 0, 1, 1)' };

  /**
   * Thin wrapper around element.animate() with sensible defaults.
   * @param {HTMLElement} el - element to animate.
   * @param {Object[]} keyframes - array of CSS property snapshots, e.g. [{opacity:0},{opacity:1}].
   * @param {Object} [opts] - { duration (ms), delay (ms), ease ('out'|'in'|any CSS easing), fill }.
   * @returns {Animation|null} the running Animation, or null if nothing was animated.
   * Why: one place that checks support and reduced-motion, so callers stay short and safe.
   */
  // The second parameter is destructured with defaults: callers may omit any option.
  // The trailing "= {}" lets callers omit the whole options object.
  function tween(el, keyframes, { duration = 180, delay = 0, ease = 'out', fill = 'none' } = {}) {
    // Skip if no element, the browser lacks the Web Animations API, or motion is disabled.
    if (!el || !el.animate || !ok()) return null;
    // Start the animation. EASE[ease] maps names to curves; "|| ease" lets callers pass a raw CSS easing.
    return el.animate(keyframes, { duration, delay, easing: EASE[ease] || ease, fill });
  }

  /** Short fade when a new screen is shown. */
  /**
   * Short fade when a new screen is shown.
   * @param {HTMLElement} root - the container whose content just changed.
   * @returns {void}
   * Why: a gentle 160 ms fade makes view switches feel smoother than an instant swap.
   */
  function pageEnter(root) {
    // Animate opacity from invisible to fully visible.
    tween(root, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
  }

  /* ---------- FLIP: rows glide to their new place on sort/filter ---------- */

  /**
   * FLIP step 1 ("First"): record the on-screen position of every [data-flip] element.
   * @param {HTMLElement} root - container holding elements marked with data-flip="<unique id>".
   * @returns {{map: Map<string, DOMRect>}} snapshot object; map is empty if motion is off.
   * Why: we need the "before" positions so flip() can animate from them after a re-render.
   */
  function capture(root) {
    // A Map keyed by the data-flip id; wrapped in an object so callers can pass it around.
    const snap = { map: new Map() };
    // Return an empty snapshot if there is no root or animation is disabled (flip() then does nothing).
    if (!root || !ok()) return snap;
    // For each flippable element, store its bounding box (position and size on screen) under its id.
    // el.dataset.flip reads the data-flip attribute.
    root.querySelectorAll('[data-flip]').forEach((el) => snap.map.set(el.dataset.flip, el.getBoundingClientRect()));
    // Hand the snapshot back to the caller.
    return snap;
  }

  /**
   * FLIP steps 2-4 ("Last, Invert, Play"): after the DOM re-rendered, slide each element
   * from where it used to be to where it is now.
   * @param {HTMLElement} root - the same container passed to capture().
   * @param {{map: Map}} before - the snapshot returned by capture().
   * @returns {void}
   * Why: rows glide smoothly to new positions on sort/filter instead of jumping.
   */
  function flip(root, before) {
    // Nothing to do without a root, a snapshot, any recorded elements, or when motion is disabled.
    if (!root || !before || !before.map.size || !ok()) return;
    // Visit every flippable element in its new position.
    root.querySelectorAll('[data-flip]').forEach((el) => {
      // Look up where this same element (matched by id) was before.
      const prev = before.map.get(el.dataset.flip);
      // A brand-new element has no previous position, so skip it.
      if (!prev) return;
      // Measure the new position ("Last").
      const now = el.getBoundingClientRect();
      // How far it moved horizontally. Positive means it was further right before.
      const dx = prev.left - now.left;
      // How far it moved vertically.
      const dy = prev.top - now.top;
      // Ignore moves smaller than 1px; animating them would be pointless.
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
      // "Invert" then "Play": start translated back to the old spot and animate to its natural place.
      // The template literal injects the numbers into the CSS transform string.
      tween(el, [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 220 });
    });
  }

  /* ---------- Progress bars and rings: set their final value ---------- */

  /**
   * Applies the final value of progress bars and ring charts from data attributes.
   * @param {HTMLElement} root - container to scan.
   * @returns {void}
   * Why: views render markup with data-width / data-offset; this sets the real CSS value so
   * the stylesheet's transition (if any) plays. Rendering them via data-* avoids inline style in templates.
   */
  function bars(root) {
    // Horizontal bars: copy data-width (e.g. "60%") into the element's inline width style.
    root.querySelectorAll('[data-width]').forEach((el) => { el.style.width = el.dataset.width; });
    // SVG rings: copy data-offset into strokeDashoffset, which controls how much of the circle is drawn.
    root.querySelectorAll('[data-offset]').forEach((el) => { el.style.strokeDashoffset = el.dataset.offset; });
  }

  /* ---------- Feedback ---------- */

  /** Briefly highlight the element the user just changed. */
  /**
   * Briefly highlight the element the user just changed.
   * @param {HTMLElement} el - element to highlight; null is tolerated.
   * @returns {void}
   * Why: shows the user which row was affected after an edit or status change.
   */
  function flash(el) {
    // Nothing to flash.
    if (!el) return;
    // The CSS class .flash-row defines the highlight animation.
    el.classList.add('flash-row');
    // Remove the class after 900 ms (a little longer than the animation) so it can be triggered again.
    setTimeout(() => el.classList.remove('flash-row'), 900);
  }

  /**
   * Fades and slides a toast notification into view.
   * @param {HTMLElement} el - the toast element.
   * @returns {void}
   */
  function toastIn(el) {
    // Start transparent and 6px lower, end fully visible at its natural position.
    tween(el, [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 160 });
  }

  /**
   * Fades a toast out, then runs a callback (usually removing it from the DOM).
   * @param {HTMLElement} el - the toast element.
   * @param {Function} done - called when the fade ends (or immediately if no animation ran).
   * @returns {void}
   * Why: callers must be able to remove the element even when motion is disabled.
   */
  function toastOut(el, done) {
    // fill: 'forwards' keeps the final (invisible) state so the toast doesn't flicker back before removal.
    const anim = tween(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 140, ease: 'in', fill: 'forwards' });
    // If an animation is running, call done when it finishes; otherwise (motion off) call done right away.
    if (anim) anim.onfinish = done; else done();
  }

  /** Decorative effects that were removed. Kept as no-ops so call sites stay valid. */
  /**
   * Formerly flew XP orbs between two elements; now just fires the arrival callback.
   * @param {*} _from - unused (leading underscore marks "intentionally unused").
   * @param {*} _to - unused.
   * @param {Object} [opts] - { onArrive }: optional function to call.
   * @returns {void}
   * Why: callers rely on onArrive to apply the reward (e.g. update XP), so it must still run.
   */
  // Destructuring with a default {}: "{ onArrive } = {}" pulls out onArrive and tolerates a missing options object.
  function orbs(_from, _to, { onArrive } = {}) { if (onArrive) onArrive(); }
  // A reusable do-nothing function; it fills the slots of removed effects below.
  const noop = () => {};

  // Publish the public API on the shared JT namespace.
  JT.motion = {
    // Real functions (shorthand properties) plus the EASE table.
    EASE, tween, pageEnter, capture, flip, bars, flash, toastIn, toastOut, orbs,
    // gs() returns the GSAP library if it was loaded on the page (window.gsap) else null; the typeof check
    // avoids errors outside a browser. has() always says false: no GSAP-powered effects remain.
    // The rest are no-op stubs so existing calls like JT.motion.modalIn(el) don't crash.
    gs: () => (typeof window !== 'undefined' && window.gsap) || null, has: () => false, pulse: noop, modalIn: noop, navInk: noop, scramble: noop,
    // More removed effects kept as no-ops (init does nothing now).
    stagger: noop, splitWords: noop, revealBlock: noop, resetReveals: noop, init: noop,
  };
  // Run the IIFE, passing the existing shared JT object (or creating an empty one on first use).
})(globalThis.JT = globalThis.JT || {});
