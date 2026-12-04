/**
 * storage.js: the only module that touches localStorage.
 * Every read is validated and every write is wrapped so a full or blocked
 * storage never crashes the app (PRD §10.5).
 *
 * How it fits into the app:
 *  - Called by app.js (boot, every save after a change), by the settings and
 *    game screens, and by io.js (it reads DATA_VERSION when exporting JSON).
 *  - Calls JT.applications (to build sample data and to normalise/validate
 *    records loaded from disk) and JT.filters (to check a saved sort key).
 *
 * Key concepts:
 *  - localStorage only stores strings, so objects go through JSON.stringify
 *    on the way in and JSON.parse on the way out.
 *  - localStorage can throw (private mode, quota full, blocked by the
 *    browser), so every access is wrapped in try/catch and returns a small
 *    { ok, ... } result object instead of throwing.
 *  - Data read back is never trusted: it is type-checked and falls back to
 *    safe defaults so a hand-edited or corrupted value cannot break the UI.
 *  - This file is an IIFE (immediately invoked function expression): the
 *    function is defined and called in one go so its variables stay private,
 *    and only what is attached to the shared JT namespace is public.
 */
// IIFE: wraps everything in a function scope so names like KEYS do not leak onto the global object. JT is passed in as the shared app namespace.
(function (JT) {
  // Strict mode turns silent mistakes (such as assigning to an undeclared variable) into real errors.
  'use strict';

  // The exact localStorage key names, kept in one object so a typo can never create a second, different key.
  const KEYS = {
    // Key holding the JSON array of all job applications.
    apps: 'jobtracker_applications',
    // Key holding the user's preferences (name, sound, view mode, and so on).
    settings: 'jobtracker_settings',
    // Key recording which data format version the stored data uses.
    version: 'jobtracker_data_version',
    // Key holding game progress (achievement unlock times and last seen level).
    game: 'jobtracker_game',
    // Key where a copy of unreadable application data is parked so it is never silently lost.
    corrupt: 'jobtracker_applications_corrupt_backup',
  };
  // Current data format version as a string; written alongside seeded data so future code can migrate old formats.
  const DATA_VERSION = '2';

  // The settings a brand new user gets; also the fallback for any missing or invalid saved value.
  const DEFAULT_SETTINGS = {
    // Display name shown in the game/profile areas.
    playerName: 'Player One',
    // Whether sound effects are on (off by default so the app is quiet).
    sound: false,
    // Whether to tone down animations for users who prefer less motion.
    reduceMotion: false,
    // Which layout the applications list uses: 'table' or 'board'.
    listView: 'table',
    // Which sort order is applied to the applications list.
    sort: 'updated',
    // Whether closed (rejected/withdrawn) applications still show their follow-ups.
    showClosedFollowUps: false,
    // Whether the animated canvas background is enabled.
    liveBg: true,
  };

  /**
   * Reads one raw string from localStorage without ever throwing.
   * @param {string} key localStorage key to read.
   * @returns {{ok: boolean, value?: (string|null), error?: Error}} ok=true with the stored string
   *   (or null if the key does not exist), or ok=false with the error if storage is blocked.
   * Why: callers can tell "key missing" (value null) apart from "storage unavailable" (ok false).
   */
  function safeGet(key) {
    // try/catch because accessing localStorage can throw a SecurityError when storage is blocked; the catch converts that into a result object.
    try { return { ok: true, value: localStorage.getItem(key) }; } catch (error) { return { ok: false, error }; }
  }

  /**
   * Writes one string to localStorage without ever throwing.
   * @param {string} key localStorage key to write.
   * @param {string} value string to store (callers JSON.stringify objects first).
   * @returns {{ok: boolean, error?: Error}} ok=false if the write failed (for example quota exceeded).
   * Why: lets the UI show a "could not save" message instead of crashing.
   */
  function safeSet(key, value) {
    // setItem throws when the quota is full or storage is blocked, so the try/catch turns that into { ok: false }.
    try { localStorage.setItem(key, value); return { ok: true }; } catch (error) { return { ok: false, error }; }
  }

  /**
   * Deletes one key from localStorage and swallows any error.
   * @param {string} key localStorage key to remove.
   * @returns {void}
   * Why: removal is best effort; if storage is blocked there is nothing useful to do.
   */
  function safeRemove(key) {
    // Try the removal; the empty catch (with a comment so it is clearly intentional) ignores failures.
    try { localStorage.removeItem(key); } catch (_) { /* ignore */ }
  }

  /**
   * Returns { apps, status, invalid } where status is one of:
   *  ok | seeded | partial | corrupt | unavailable
   *
   * Loads the saved applications, validating them. The status tells app.js
   * whether to show a warning banner (partial / corrupt / unavailable).
   * @returns {{apps: object[], status: string, invalid: number}} the records, a status code and how many saved records were rejected.
   */
  function loadApplications() {
    // Try to read the raw JSON string for the applications key.
    const read = safeGet(KEYS.apps);
    // ok=false means localStorage itself is blocked, so we cannot persist anything.
    if (!read.ok) {
      // Fall back to in-memory sample data and flag the status as 'unavailable' so the UI can warn the user.
      return { apps: JT.applications.buildSampleApplications(), status: 'unavailable', invalid: 0 };
    }
    // null means the key has never been written: this is a first visit.
    if (read.value === null) {
      // Build demo data so a new user sees a populated dashboard.
      const apps = JT.applications.buildSampleApplications();
      // Persist the samples straight away so they survive a reload.
      saveApplications(apps);
      // Record the data format version for future migrations.
      safeSet(KEYS.version, DATA_VERSION);
      // Report 'seeded' so the UI can say these are sample records.
      return { apps, status: 'seeded', invalid: 0 };
    }
    // Will hold the decoded JSON value.
    let parsed;
    // JSON.parse throws on malformed text, so guard it.
    try {
      // Turn the stored string back into JavaScript values.
      parsed = JSON.parse(read.value);
    } catch (_) {
      // The text was not valid JSON: keep a backup copy of it so the user's data is not destroyed.
      safeSet(KEYS.corrupt, read.value);
      // Start with an empty list and report 'corrupt'.
      return { apps: [], status: 'corrupt', invalid: 0 };
    }
    // Valid JSON but not an array (for example an object or a number) is also unusable as an application list.
    if (!Array.isArray(parsed)) {
      // Back it up the same way as other corrupt data.
      safeSet(KEYS.corrupt, read.value);
      // Return an empty list with the 'corrupt' status.
      return { apps: [], status: 'corrupt', invalid: 0 };
    }
    // Validate and clean each record; invalid ones are dropped and counted. Destructuring pulls out the two fields we need.
    const { records, invalid } = JT.applications.normalizeAll(parsed);
    // If any record was rejected report 'partial' (some data lost) otherwise 'ok'.
    return { apps: records, status: invalid ? 'partial' : 'ok', invalid };
  }

  /**
   * Saves the whole applications array to localStorage as JSON.
   * @param {object[]} apps the full list of application records.
   * @returns {{ok: boolean, error?: Error}} the result from safeSet so callers can detect a failed save.
   */
  function saveApplications(apps) {
    // Serialise the array to a string (localStorage only holds strings) and write it safely.
    return safeSet(KEYS.apps, JSON.stringify(apps));
  }

  /**
   * Loads user settings, validating every field and filling gaps with defaults.
   * @returns {object} a complete settings object (same shape as DEFAULT_SETTINGS).
   * Why: stored settings may be missing, outdated or tampered with, so each field is checked individually.
   */
  function loadSettings() {
    // Read the raw settings string.
    const read = safeGet(KEYS.settings);
    // Start with an empty object so the field checks below simply find nothing if reading fails.
    let parsed = {};
    // Only try to parse if the read worked and the string is non-empty.
    if (read.ok && read.value) {
      // `|| {}` handles JSON 'null'; the catch handles malformed JSON. Either way we end with an object.
      try { parsed = JSON.parse(read.value) || {}; } catch (_) { parsed = {}; }
    }
    // Copy the defaults with the spread operator so we never mutate DEFAULT_SETTINGS itself.
    const s = { ...DEFAULT_SETTINGS };
    // Accept the name only if it is a non-blank string; trim whitespace and cap at 40 characters.
    if (typeof parsed.playerName === 'string' && parsed.playerName.trim()) s.playerName = parsed.playerName.trim().slice(0, 40);
    // Booleans must really be booleans, otherwise the default stays.
    if (typeof parsed.sound === 'boolean') s.sound = parsed.sound;
    // Same type check for the reduced motion flag.
    if (typeof parsed.reduceMotion === 'boolean') s.reduceMotion = parsed.reduceMotion;
    // Only the two known layouts are allowed.
    if (['table', 'board'].includes(parsed.listView)) s.listView = parsed.listView;
    // The sort key must exist in the list of known sorts (defined in filters.js).
    if (parsed.sort && JT.filters.SORTS[parsed.sort]) s.sort = parsed.sort;
    // Type check for the closed-follow-ups toggle.
    if (typeof parsed.showClosedFollowUps === 'boolean') s.showClosedFollowUps = parsed.showClosedFollowUps;
    // Type check for the animated background toggle.
    if (typeof parsed.liveBg === 'boolean') s.liveBg = parsed.liveBg;
    // Return the cleaned, complete settings object.
    return s;
  }

  /**
   * Saves the settings object to localStorage.
   * @param {object} settings the settings to persist.
   * @returns {{ok: boolean, error?: Error}} the safeSet result.
   */
  // Arrow function form: stringify the settings and store them using the safe wrapper.
  const saveSettings = (settings) => safeSet(KEYS.settings, JSON.stringify(settings));

  /**
   * Loads saved game progress (achievement unlock times and last seen level).
   * @returns {({unlocked: object, lastLevel: number}|null)} the validated data, or null if nothing usable is stored.
   * Why: only these two small facts are persisted; XP and level are recomputed from the records (see game.js).
   */
  function loadGame() {
    // Read the raw game string.
    const read = safeGet(KEYS.game);
    // Nothing stored or storage blocked: tell the caller there is no saved game.
    if (!read.ok || !read.value) return null;
    // JSON.parse may throw so keep it inside try.
    try {
      // Decode the stored JSON.
      const g = JSON.parse(read.value);
      // Build a clean object, never returning the raw parsed value.
      return {
        // unlocked must be a plain object (not an array); otherwise start with an empty object. `g &&` avoids reading a property of null.
        unlocked: g && typeof g.unlocked === 'object' && !Array.isArray(g.unlocked) ? g.unlocked : {},
        // lastLevel must be a whole number; otherwise default to level 1.
        lastLevel: Number.isInteger(g && g.lastLevel) ? g.lastLevel : 1,
      };
    } catch (_) {
      // Malformed JSON: behave as if there was no saved game.
      return null;
    }
  }

  /**
   * Saves game progress to localStorage.
   * @param {{unlocked: object, lastLevel: number}} game the progress to persist.
   * @returns {{ok: boolean, error?: Error}} the safeSet result.
   */
  // Stringify and store using the safe wrapper.
  const saveGame = (game) => safeSet(KEYS.game, JSON.stringify(game));

  /**
   * Replaces all data with the demo sample set (used by the "reset to sample data" setting).
   * @returns {{apps: object[], result: {ok: boolean}}} the new records and the save result.
   */
  function resetToSample() {
    // Generate a fresh set of demo applications.
    const apps = JT.applications.buildSampleApplications();
    // Forget saved game progress so achievements restart.
    safeRemove(KEYS.game);
    // Discard any parked corrupt backup since the user chose to start over.
    safeRemove(KEYS.corrupt);
    // Stamp the current data version.
    safeSet(KEYS.version, DATA_VERSION);
    // Save the samples and return both the records and whether saving worked.
    return { apps, result: saveApplications(apps) };
  }

  /**
   * Wipes all applications and game progress (used by "clear all data").
   * @returns {{ok: boolean}} the save result of writing an empty list.
   */
  function clearAll() {
    // Remove game progress.
    safeRemove(KEYS.game);
    // Remove any corrupt backup.
    safeRemove(KEYS.corrupt);
    // Write an empty array rather than deleting the key, so the next load does not re-seed sample data.
    return saveApplications([]);
  }

  /**
   * Estimates how many bytes of localStorage the app uses.
   * @returns {number} approximate bytes across all of the app's keys.
   * Why: shown in settings so users can see how much of the browser's storage quota they use.
   */
  function usageBytes() {
    // Running total.
    let total = 0;
    // Loop over every key name the app owns.
    Object.values(KEYS).forEach((k) => {
      // Read that key's stored string.
      const r = safeGet(k);
      // Strings are stored as UTF-16, 2 bytes per character, and the key name counts too.
      if (r.ok && r.value) total += (k.length + r.value.length) * 2; // UTF-16
    });
    // Return the estimate.
    return total;
  }

  // Publish the public API on the shared JT namespace so other scripts can call JT.storage.xxx.
  JT.storage = {
    KEYS, DATA_VERSION, DEFAULT_SETTINGS, loadApplications, saveApplications, loadSettings, saveSettings,
    loadGame, saveGame, resetToSample, clearAll, usageBytes,
  };
// The IIFE is invoked here: reuse the existing global JT object or create an empty one (globalThis works in browsers and Node), then pass it in.
})(globalThis.JT = globalThis.JT || {});
