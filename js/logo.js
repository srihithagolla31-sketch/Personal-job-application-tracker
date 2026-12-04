/**
 * logo.js — the animated JobTrack mark.
 *
 * The mark tells the product story: a progress line climbs through three
 * stage checkpoints (applied → assessment → interview) and lands on a gold
 * star (the offer). Animations use the native Web Animations API + SVG SMIL:
 *
 *   intro()   badge springs in → line draws → nodes pop in sync → star spins
 *             in with a shockwave → wordmark letters rise
 *   comet()   a spark travels the path and makes the star twinkle (idle + hover)
 *   hop()     wordmark letters do a little wave (hover)
 *
 * How it fits into the app:
 *  - JT.logo.svg() supplies the SVG markup; app.js calls init() at start-up
 *    and intro() for the boot/loading screen entrance.
 *  - It calls JT.motion.tween (a thin wrapper over element.animate, the Web
 *    Animations API), JT.motion.stagger (animate many elements with a delay
 *    between each), JT.motion.gs (the optional GSAP library), JT.fx.motionOK
 *    (is motion allowed?) and JT.utils.escapeHtml.
 *
 * Key concepts:
 *  - SVG "pathLength=1" normalises a path so strokeDashoffset 1 -> 0 draws
 *    the line from start to end, whatever its real length.
 *  - SMIL is SVG's built-in animation markup (the animateMotion element
 *    moves the comet along the path); GSAP's MotionPathPlugin is preferred
 *    when available and SMIL is the fallback.
 *  - Every animation checks motionOK() first so reduced-motion users get a
 *    static logo.
 */
// IIFE: private scope; JT is the shared app namespace.
(function (JT) {
  // Strict mode turns silent errors into exceptions.
  'use strict';

  // Lazy check for "is motion allowed?" evaluated at call time.
  const ok = () => JT.fx.motionOK();
  // Short alias for the tween helper; rest/spread (...a) forwards all arguments unchanged.
  const T = (...a) => JT.motion.tween(...a);
  // SVG path data for the climbing progress line: M = move to the start, L = draw a line to each following point (x y pairs in a 40x40 box).
  const PATH = 'M9 28 L16.5 20.5 L23 24 L29.5 14';
  // SVG path data for a 5-pointed star (10 vertices) centred on (0,0), so it can be rotated and scaled around its middle.
  const STAR = 'M0 -5.6 L1.44 -1.98 L5.33 -1.73 L2.33 0.76 L3.29 4.53 L0 2.45 L-3.29 4.53 L-2.33 0.76 L-5.33 -1.73 L-1.44 -1.98Z';

  /** Inline SVG markup for the mark (also used in index.html). */
  /**
   * Builds the logo as an SVG string.
   * @param {number} [size] width and height in pixels (default 34).
   * @returns {string} SVG markup ready to insert with innerHTML.
   * Why: inline SVG lets CSS and JavaScript style and animate each part (badge, line, nodes, star, comet).
   */
  // The template literal below is multi-line, so no comments are placed inside it: viewBox keeps the drawing scale-independent; aria-hidden hides the decorative graphic from screen readers; the lg-* classes are the hooks that the animation functions and CSS select; the comet circle contains an animateMotion element that moves it along PATH (begin="indefinite" waits for beginElement() to be called).
  function svg(size = 34) {
    return `<svg class="logo-svg" viewBox="0 0 40 40" width="${size}" height="${size}" aria-hidden="true" focusable="false">
      <rect class="lg-badge" x="1" y="1" width="38" height="38" rx="11"/>
      <path class="lg-base" pathLength="1" d="M7.5 32.5 H32.5"/>
      <path class="lg-path" pathLength="1" d="${PATH}"/>
      <circle class="lg-node" cx="9" cy="28" r="2.7"/>
      <circle class="lg-node" cx="16.5" cy="20.5" r="2.7"/>
      <circle class="lg-node" cx="23" cy="24" r="2.7"/>
      <circle class="lg-ring" cx="29.5" cy="12" r="5"/>
      <g transform="translate(29.5 12)"><path class="lg-star" d="${STAR}"/></g>
      <circle class="lg-comet" r="1.9" cx="0" cy="0"><animateMotion dur="1s" begin="indefinite" fill="freeze" calcMode="spline" keyTimes="0;1" keySplines=".65 0 .35 1" path="${PATH}"/></circle>
    </svg>`;
  }

  /**
   * Plays an expanding, fading ring (shockwave) around the star.
   * @param {Element} root the logo's SVG element.
   * @param {number} [delay] milliseconds to wait before starting.
   * @returns {void}
   */
  function burst(root, delay = 0) {
    // Animate the ring element from small and visible to large and invisible.
    T(root.querySelector('.lg-ring'), [
      // Start: nearly opaque, 30 percent size, thick outline.
      { opacity: 0.95, transform: 'scale(.3)', strokeWidth: '2.5px' },
      // End: transparent, 2.3x size, hair-thin outline, which looks like a ripple spreading out.
      { opacity: 0, transform: 'scale(2.3)', strokeWidth: '0.2px' },
    // fill 'none' means the ring returns to its normal state after the animation.
    ], { duration: 750, delay, ease: 'out', fill: 'none' });
  }

  /**
   * Makes the star pulse and spin slightly, with a shockwave.
   * @param {Element} root the logo's SVG element.
   * @param {number} [delay] milliseconds to wait before starting.
   * @returns {void}
   */
  function twinkle(root, delay = 0) {
    // Keyframes: normal -> 1.45x size and rotated 72 degrees at 35 percent of the time (offset 0.35) -> rotated 72 degrees; 72 degrees is exactly one point of a 5-point star so it looks the same when it ends, and the star also swells.
    T(root.querySelector('.lg-star'), [
      { transform: 'none' }, { transform: 'scale(1.45) rotate(72deg)', offset: 0.35 }, { transform: 'rotate(72deg)' },
    // Run for 700 ms, then return to the resting state.
    ], { duration: 700, delay, ease: 'out', fill: 'none' });
    // Add the ripple at the same time.
    burst(root, delay);
  }

  /** Full entrance timeline. Returns its length in ms (0 if skipped). */
  /**
   * Plays the logo's entrance animation.
   * @param {Element} root the logo's SVG element.
   * @param {{delay?: number, wordmark?: Element}} [options] delay in ms before starting, and an optional wordmark element whose letters should rise in too.
   * @returns {number} total timeline length in ms, or 0 if skipped, so callers can wait for it to finish.
   */
  function intro(root, { delay = 0, wordmark = null } = {}) {
    // Skip if there is no logo or motion is not allowed (returns 0 ms).
    if (!root || !ok()) return 0;
    // Short name for the base delay.
    const d = delay;
    // Badge springs in: starts shrunk to nothing and rotated, ends at its normal state; 'elastic' gives a bouncy overshoot.
    T(root.querySelector('.lg-badge'), [{ transform: 'scale(0) rotate(-40deg)' }, { transform: 'none' }], { duration: 1000, delay: d, ease: 'elastic' });
    // Baseline draws in: strokeDashoffset from 1.2 to 0 reveals the line (path length is normalised to 1).
    T(root.querySelector('.lg-base'), [{ strokeDashoffset: '1.2px' }, { strokeDashoffset: '0px' }], { duration: 500, delay: d + 200, ease: 'out' });
    // Progress line draws in the same way, starting a bit later.
    T(root.querySelector('.lg-path'), [{ strokeDashoffset: '1.2px' }, { strokeDashoffset: '0px' }], { duration: 750, delay: d + 300, ease: 'inOut' });
    // Each checkpoint node pops in, timed (230 ms apart) to appear as the line reaches it.
    root.querySelectorAll('.lg-node').forEach((n, i) => {
      // Grow from scale 0 to normal with a bouncy ease; delay grows with the node's index i.
      T(n, [{ transform: 'scale(0)' }, { transform: 'none' }], { duration: 800, delay: d + 300 + i * 230, ease: 'elastic' });
    });
    // The star spins and scales in after the line has arrived.
    T(root.querySelector('.lg-star'), [
      // Start: invisible, tiny, rotated back.
      { transform: 'scale(0) rotate(-220deg)', opacity: 0 },
      // End: normal size and fully visible.
      { transform: 'none', opacity: 1 },
    ], { duration: 1100, delay: d + 980, ease: 'elastic' });
    // Shockwave as the star lands.
    burst(root, d + 1050);
    // If a wordmark was given, make its letters rise in at the same time.
    if (wordmark) hop(wordmark, { delay: d + 250, entrance: true });
    // Total length (ms) so the caller knows when the intro is finished.
    return d + 1800;
  }

  /**
   * Sends a spark along the progress line and twinkles the star.
   * @param {Element} root the logo's SVG element.
   * @returns {void}
   * Why: a small idle/hover animation that reinforces the "progress to an offer" story. It uses GSAP's MotionPath if available, else SVG SMIL, else just a twinkle.
   */
  function comet(root) {
    // Skip without a logo or when motion is not allowed.
    if (!root || !ok()) return;
    // The spark element.
    const c = root.querySelector('.lg-comet');
    // The GSAP library, if loaded.
    const gsap = JT.motion.gs();
    // Preferred route: GSAP and its MotionPathPlugin (exposed as a window global) are both available.
    if (c && gsap && window.MotionPathPlugin) {
      // The path the spark will follow.
      const path = root.querySelector('.lg-path');
      // Build a timeline: hide the comet, then move it along the path.
      gsap.timeline()
        // Start invisible.
        .set(c, { opacity: 0 })
        // Travel along the path; align/alignOrigin keep the circle centred on it.
        .to(c, { motionPath: { path, align: path, alignOrigin: [0.5, 0.5] }, duration: 1, ease: 'power2.inOut' })
        // At the same time (position 0) fade it in near the start and out near the end using keyframes.
        .to(c, { keyframes: { '0%': { opacity: 0 }, '12%': { opacity: 1 }, '82%': { opacity: 1 }, '100%': { opacity: 0 } }, duration: 1, ease: 'none' }, 0);
      // Make each node swell briefly as the spark passes it.
      root.querySelectorAll('.lg-node').forEach((n, i) => {
        // Grow to 1.6x at 40 percent of the animation then return; delay staggers per node.
        T(n, [{ transform: 'none' }, { transform: 'scale(1.6)', offset: 0.4 }, { transform: 'none' }], { duration: 420, delay: 80 + i * 240, ease: 'out', fill: 'none' });
      });
      // Twinkle the star once the spark nearly reaches it (900 ms).
      twinkle(root, 900);
      // The GSAP route is finished.
      return;
    }
    // Fallback route: the SVG SMIL animateMotion element inside the comet.
    const motion = c && c.querySelector('animateMotion');
    // If SMIL is unsupported, just twinkle the star and stop.
    if (!motion || typeof motion.beginElement !== 'function') { twinkle(root); return; }
    // beginElement() starts the SMIL animation; it can throw in some browsers, in which case we give up quietly.
    try { motion.beginElement(); } catch (_) { return; }
    // Fade the comet in and out over the 1 second trip using the Web Animations API (offsets are fractions of the duration).
    T(c, [{ opacity: 0 }, { opacity: 1, offset: 0.12 }, { opacity: 1, offset: 0.82 }, { opacity: 0 }], { duration: 1000, ease: 'linear', fill: 'none' });
    // Nodes swell as the spark passes (slightly smaller swell than the GSAP version).
    root.querySelectorAll('.lg-node').forEach((n, i) => {
      // Same pattern as above with scale 1.5.
      T(n, [{ transform: 'none' }, { transform: 'scale(1.5)', offset: 0.4 }, { transform: 'none' }], { duration: 420, delay: 80 + i * 240, ease: 'out', fill: 'none' });
    });
    // Finish with the star twinkle.
    twinkle(root, 900);
  }

  /**
   * Makes the wordmark letters rise in (entrance) or do a small wave (hover).
   * @param {Element} wordmark the wordmark element whose letters were split by splitWordmark.
   * @param {{delay?: number, entrance?: boolean}} [options] delay in ms; entrance=true for the first-load rise.
   * @returns {void}
   */
  function hop(wordmark, { delay = 0, entrance = false } = {}) {
    // Skip if there is no wordmark or motion is disabled.
    if (!wordmark || !ok()) return;
    // One span per letter.
    const letters = wordmark.querySelectorAll('.wm-l');
    // Entrance variant.
    if (entrance) {
      // Letters start transparent, pushed down and tilted, then rise to their place with a spring ease, 45 ms apart.
      JT.motion.stagger(letters, [{ opacity: 0, transform: 'translateY(110%) rotate(8deg)' }, { opacity: 1, transform: 'none' }], { each: 45, delay, duration: 700, ease: 'spring' });
    // Hover variant.
    } else {
      // Each letter jumps up 7 pixels and comes back, 40 ms after the previous one, producing a wave.
      JT.motion.stagger(letters, [{ transform: 'none' }, { transform: 'translateY(-7px)', offset: 0.35 }, { transform: 'none' }], { each: 40, delay, duration: 520, ease: 'out', fill: 'none' });
    }
  }

  /** Wraps each wordmark letter so it can be animated individually. */
  /**
   * Splits the wordmark text into one span per letter.
   * @param {Element} el the wordmark element (it contains parts marked with data-wm).
   * @returns {void}
   * Why: you can only animate whole elements, so each letter needs its own element. It runs only once per element.
   */
  function splitWordmark(el) {
    // Nothing to do without an element, or if it was already split (the data-split flag).
    if (!el || el.dataset.split) return;
    // Mark it as split so repeated calls are harmless.
    el.dataset.split = '1';
    // Give screen readers the whole word, since the individual letter spans will be hidden from them.
    el.setAttribute('aria-label', el.textContent.trim());
    // Each part of the wordmark (for example "Job" and "Track") is processed separately.
    el.querySelectorAll('[data-wm]').forEach((part) => {
      // [...string] splits into characters (handles Unicode properly), wraps each in a span (escaped for safety) and joins them back into HTML.
      part.innerHTML = [...part.textContent].map((ch) => `<span class="wm-l">${JT.utils.escapeHtml(ch)}</span>`).join('');
      // Hide the split letters from assistive technology; the aria-label above covers it.
      part.setAttribute('aria-hidden', 'true');
    });
  }

  /**
   * Prepares the header logo: splits wordmarks and adds hover and idle animations.
   * @returns {{mark: (Element|null), wordmark: (Element|null)}} the elements found, so app.js can run intro() on them.
   */
  function init() {
    // The brand link in the header.
    const brand = document.querySelector('.brand');
    // The SVG mark inside it (the `brand &&` guards against a missing element).
    const mark = brand && brand.querySelector('.logo-svg');
    // The text wordmark inside it.
    const wordmark = brand && brand.querySelector('.wordmark');
    // Split the header wordmark into letters.
    splitWordmark(wordmark);
    // Also split the wordmark on the boot (loading) screen.
    splitWordmark(document.querySelector('.boot .wordmark'));

    // Timestamp of the last animation, used to avoid retriggering too quickly.
    let busy = 0;
    // Only attach hover behaviour if the brand exists.
    if (brand) {
      // On mouse enter...
      brand.addEventListener('mouseenter', () => {
        // Current time in milliseconds.
        const now = Date.now();
        // Ignore if an animation started less than 1.3 seconds ago.
        if (now - busy < 1300) return;
        // Record the start time.
        busy = now;
        // Run the spark animation.
        comet(mark);
        // Make the letters wave, starting 60 ms later.
        hop(wordmark, { delay: 60 });
      });
    }
    // Idle heartbeat: a spark runs the path every so often while the tab is visible.
    // Every 9 seconds, if the tab is visible (document.hidden is false) and nothing animated in the last 4 seconds, play the spark.
    setInterval(() => { if (!document.hidden && Date.now() - busy > 4000) comet(mark); }, 9000);
    // Return the elements for the caller.
    return { mark, wordmark };
  }

  // Publish the public API on the shared JT namespace.
  JT.logo = { svg, intro, comet, hop, twinkle, init };
// Invoke the IIFE, creating JT if needed.
})(globalThis.JT = globalThis.JT || {});
