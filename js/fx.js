/*
 * ============================================================================
 * FILE OVERVIEW: js/fx.js  (JT.fx, the "feedback effects" helper)
 * ============================================================================
 * Purpose:
 *   Small, optional feedback helpers: a few synthesised sound cues, a "shake"
 *   animation for invalid input, and a plain-text number setter. It also owns
 *   the single source of truth for "is motion allowed?" (motionOK).
 *
 * How it fits into the app:
 *   - Loaded as a plain <script> before the other modules, so JT.fx exists
 *     when they run.
 *   - Called by: js/motion.js (asks JT.fx.motionOK() before every animation),
 *     and by app.js / views.js for sounds, shaking invalid fields and
 *     count-up numbers. app.js calls JT.fx.configure() once it has loaded the
 *     user's saved settings (sound on/off, reduce motion on/off).
 *   - Calls: only browser APIs (matchMedia, Web Audio API). It depends on no
 *     other JT module, which keeps it safe to load first.
 *
 * Key concepts:
 *   - IIFE + a shared global namespace "JT" (see the wrapper at the bottom).
 *   - prefers-reduced-motion: an OS accessibility setting we must respect.
 *   - Web Audio API: sounds are generated from sine-wave oscillators, so no
 *     audio files need to be downloaded.
 */
/**
 * fx.js: optional sound cues and small feedback helpers.
 * Sounds are off by default; everything respects prefers-reduced-motion.
 */
// IIFE (Immediately Invoked Function Expression): the function below is defined and run at once.
// Everything declared inside stays private to this file; only what we attach to JT is public.
// The argument at the very bottom is the shared JT object that gets passed in as "JT".
(function (JT) {
  // Strict mode turns silent mistakes (e.g. assigning to an undeclared variable) into real errors.
  'use strict';

  // Runtime settings for this module. Both flags start off/false and are overwritten by configure().
  // "const" is fine because we mutate the object's properties, we never reassign the variable.
  const cfg = { reduceMotion: false, sound: false };
  // Lazily created Web Audio context. Browsers only allow audio after a user gesture, so we
  // wait until the first sound is requested instead of creating it at page load.
  let audioCtx = null;

  /**
   * Merge new settings (e.g. { sound: true }) into the module's config.
   * @param {Object} next - partial settings object; unknown keys are copied too.
   * @returns {void}
   * Why: app.js loads saved user settings from localStorage and pushes them in here.
   */
  // Object.assign copies every property of "next" onto "cfg", overwriting existing keys in place.
  function configure(next) { Object.assign(cfg, next); }

  /**
   * Tells callers whether animation is allowed right now.
   * @returns {boolean} true if neither the in-app setting nor the OS asks to reduce motion.
   * Why: accessibility. People with vestibular issues can turn motion off, and we must honour it.
   */
  function motionOK() {
    // Ask the browser if the OS-level "reduce motion" preference is on. The typeof guard stops a
    // crash in environments without matchMedia (like the Node test runner). "&&" short-circuits.
    const sys = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    // Motion is OK only if BOTH the in-app toggle and the OS preference say "don't reduce".
    return !cfg.reduceMotion && !sys;
  }

  /** Numbers are shown directly; animated count-ups were removed. */
  /**
   * Numbers are shown directly; animated count-ups were removed.
   * @param {HTMLElement} el - element whose text becomes the number.
   * @param {number|string} to - the value to display.
   * @returns {void}
   * Why: the name is kept so existing callers keep working after the animation was removed.
   */
  function countUp(el, to) {
    // Template literal builds the text. Number(to) || 0 turns NaN/undefined into 0.
    // el.dataset.suffix reads the HTML attribute data-suffix (e.g. "%"); "|| ''" means none.
    el.textContent = `${Number(to) || 0}${el.dataset.suffix || ''}`;
  }

  /** Floating "+XP" chips and confetti were removed; XP feedback now lives in toasts and the level chip. */
  // Intentionally empty no-op functions: callers elsewhere still call them, so they must exist.
  function floatText() {}
  // Same as above: kept as an empty stub so call sites don't throw "is not a function".
  function confetti() {}

  // Lookup table of sound "recipes". Each entry is a list of notes.
  // A note is [frequency in Hz, duration in seconds]; notes play one after another as a melody.
  const SOUNDS = {
    // Short two-note rising chirp when XP is earned.
    xp: [[880, 0.06], [1320, 0.08]],
    // Four-note ascending arpeggio for a level-up.
    level: [[523, 0.1], [659, 0.1], [784, 0.1], [1047, 0.22]],
    // Three-note fanfare when an achievement unlocks.
    achieve: [[784, 0.09], [988, 0.09], [1319, 0.2]],
    // Two falling low notes signal an error.
    error: [[220, 0.09], [165, 0.14]],
    // A single very short high click for UI ticks.
    tick: [[1400, 0.03]],
    // Longer five-note rising tune for a job offer.
    offer: [[659, 0.1], [784, 0.1], [988, 0.1], [1319, 0.1], [1568, 0.25]],
  };

  /**
   * Plays one of the named sound cues from SOUNDS.
   * @param {string} name - key in SOUNDS ('xp', 'level', 'achieve', 'error', 'tick', 'offer').
   * @returns {void}
   * Why: gives gamified feedback without shipping audio files; does nothing unless enabled.
   */
  function sound(name) {
    // Guard clause: bail out if sound is switched off or the name is unknown.
    if (!cfg.sound || !SOUNDS[name]) return;
    // try/catch: audio can fail (old browser, blocked autoplay); a missed beep must not break the app.
    try {
      // "a || b" reuses the existing context if there is one; otherwise create it.
      // Safari used the prefixed name webkitAudioContext, hence the fallback.
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      // "t" is the scheduled start time (in audio-clock seconds) of the next note.
      let t = audioCtx.currentTime;
      // Loop over the notes; ([freq, dur]) is array destructuring of each [frequency, duration] pair.
      SOUNDS[name].forEach(([freq, dur]) => {
        // Oscillator = the tone generator.
        const osc = audioCtx.createOscillator();
        // Gain node = a volume knob, used to fade the note in and out so it doesn't click.
        const gain = audioCtx.createGain();
        // A sine wave is the smoothest, softest tone.
        osc.type = 'sine';
        // Set the pitch at time t.
        osc.frequency.setValueAtTime(freq, t);
        // Start almost silent (exponential ramps cannot start at exactly 0).
        gain.gain.setValueAtTime(0.0001, t);
        // Quickly ramp up to a quiet volume over 10 ms (the "attack").
        gain.gain.exponentialRampToValueAtTime(0.045, t + 0.01);
        // Fade back to silence by the end of the note (the "release").
        gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        // Wire the audio graph: oscillator -> gain -> speakers. connect() returns its target, so it chains.
        osc.connect(gain).connect(audioCtx.destination);
        // Schedule the tone to begin at time t.
        osc.start(t);
        // Stop slightly after the fade finishes so the sound is fully silent when it is cut.
        osc.stop(t + dur + 0.02);
        // Start the next note at 90% of this one's length so notes overlap slightly and sound smooth.
        t += dur * 0.9;
      });
      // "_" is the conventional name for an unused error variable; we deliberately ignore failures.
    } catch (_) { /* audio not available */ }
  }

  /**
   * Plays a quick CSS shake animation on an element (used on invalid form fields).
   * @param {HTMLElement} el - the element to shake; null is tolerated.
   * @returns {void}
   * Why: visual cue that input was rejected, skipped when motion is not allowed.
   */
  function shake(el) {
    // Bail out if there is no element or the user does not want motion.
    if (!el || !motionOK()) return;
    // Remove the class first so that adding it again re-triggers the animation.
    el.classList.remove('fx-shake');
    // Reading offsetWidth forces the browser to recalculate layout (a "reflow"), so it registers
    // the removal before we re-add the class. "void" discards the value; we only want the side effect.
    void el.offsetWidth; // restart animation
    // Add the class; the CSS rule for .fx-shake (in the stylesheet) performs the actual animation.
    el.classList.add('fx-shake');
  }

  // Publish the public API on the shared JT namespace using object shorthand ({ a } means { a: a }).
  JT.fx = { configure, motionOK, countUp, floatText, confetti, sound, shake };
  // Run the IIFE now. "globalThis" is the global object (window in browsers).
  // "globalThis.JT = globalThis.JT || {}" reuses an existing JT if another script made it, else creates {};
  // an assignment expression evaluates to the assigned value, so that object is what gets passed in as JT.
})(globalThis.JT = globalThis.JT || {});
