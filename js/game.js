/**
 * game.js: the progression layer. XP, level, streak and quest progress are
 * DERIVED from the application records (never stored), so they can't drift
 * out of sync with the data. Only "achievement unlocked at" timestamps and the
 * last-seen level are persisted, purely to know when to celebrate.
 *
 * Anti-farming: status XP is awarded once per status per application, notes
 * cap at 5 per application, and each daily quest pays out once per day.
 *
 * How it fits into the app:
 *  - Called by app.js and views.js to render the XP bar, level/rank, daily
 *    quests, streak and the trophy room, and to detect level-ups to celebrate.
 *  - Calls JT.analytics (activity events, stats, contacts), JT.applications
 *    (hasReached) and JT.utils (date maths). Persistence of unlock times is
 *    done by the caller through JT.storage.saveGame.
 *
 * Key concepts:
 *  - Events: every action (created, status change, follow-up, note) becomes a
 *    timestamped event; XP is a simple function of the event list.
 *  - Level curve: the XP needed grows quadratically, so each level costs more.
 *  - Streaks: consecutive calendar days with at least one activity.
 *  - Achievements: each has a progress function returning [current, target].
 */
// IIFE: private scope; JT is the shared namespace object.
(function (JT) {
  // Strict mode for safer JavaScript.
  'use strict';

  // Alias for the shared utility module (date helpers).
  const U = JT.utils;

  // All the XP amounts in one table so game balance can be tuned in one place.
  const XP_RULES = {
    // XP for logging a new application.
    created: 10,
    // XP for completing a follow-up.
    followup: 15,
    // XP for writing a note.
    note: 5,
    // Only the first 5 notes per application earn XP (anti-farming).
    notesCapPerApp: 5,
    // XP for finishing one daily quest.
    quest: 20,
    // XP for reaching each status, once per application; bigger rewards for harder milestones.
    status: { Interested: 0, Applied: 15, Assessment: 25, Interview: 40, Offer: 120, Rejected: 10, Withdrawn: 0 },
  };

  // Rank titles as [minimum level, name] pairs, ordered from lowest to highest.
  const RANKS = [
    [1, 'Rookie'], [2, 'Scout'], [3, 'Applicant'], [4, 'Contender'], [5, 'Challenger'],
    [6, 'Interview Ace'], [8, 'Closer'], [10, 'Career Legend'],
  ];

  /** Cumulative XP needed to reach `level` (L1 = 0, L2 = 100, L3 = 300, L4 = 600 …). */
  // Formula 50 * level * (level - 1): quadratic growth, so L2 = 100, L3 = 300, L4 = 600.
  const xpForLevel = (level) => 50 * level * (level - 1);
  // Inverse of the formula above, solved with the quadratic formula: level = (1 + sqrt(1 + 0.08 * xp)) / 2. Math.max(0, xp) ignores negatives, floor rounds down to a whole level, and the outer max keeps the level at least 1.
  const levelFromXp = (xp) => Math.max(1, Math.floor((1 + Math.sqrt(1 + (0.08 * Math.max(0, xp)))) / 2));
  // Walk the RANKS list with reduce; each rank whose minimum level is met replaces the running answer, so the last one satisfied wins. The initial value is the lowest rank's name.
  const rankFor = (level) => RANKS.reduce((r, [min, name]) => (level >= min ? name : r), RANKS[0][1]);

  // The three daily quests. `count` takes one day's events and returns how many qualifying events happened; `target` is how many are needed.
  const DAILY_QUESTS = [
    // Quest: log one new application today (counts 'created' events).
    { id: 'log', title: 'Log a new application', icon: 'bi-plus-square', target: 1, count: (evs) => evs.filter((e) => e.type === 'created').length },
    // Quest: change two statuses today; `!e.initial` excludes the automatic first status of a new record.
    { id: 'move', title: 'Update 2 application statuses', icon: 'bi-arrow-up-right-square', target: 2, count: (evs) => evs.filter((e) => e.type === 'status' && !e.initial).length },
    // Quest: complete one follow-up today.
    { id: 'follow', title: 'Complete a follow-up', icon: 'bi-check2-square', target: 1, count: (evs) => evs.filter((e) => e.type === 'followup').length },
  ];

  /**
   * Calculates progress on each daily quest for one day.
   * @param {object[]} dayEvents the activity events that happened on that day.
   * @returns {object[]} each quest plus { current, done }, with current capped at the target.
   */
  function questProgress(dayEvents) {
    // Build a result per quest.
    return DAILY_QUESTS.map((q) => {
      // Cap the count at the target so the progress bar never exceeds 100 percent.
      const current = Math.min(q.count(dayEvents), q.target);
      // Copy the quest definition and add the progress fields.
      return { ...q, current, done: current >= q.target };
    });
  }

  /**
   * Works out the current and best activity streaks.
   * @param {string[]} dates activity dates as 'YYYY-MM-DD' (duplicates allowed).
   * @param {string} today today as 'YYYY-MM-DD'.
   * @returns {{current: number, best: number, activeToday: boolean}} current streak length, best ever, and whether today already counts.
   * Why: streaks reward consistent daily use of the tracker.
   */
  function computeStreaks(dates, today) {
    // A Set removes duplicate days and gives fast membership checks.
    const set = new Set(dates);
    // Length of the streak that is still alive.
    let current = 0;
    // Start counting back from today if active today; otherwise from yesterday, so the streak is not lost until a whole day has been missed.
    let cursor = set.has(today) ? today : U.addDays(today, -1);
    // Keep stepping back one day at a time while each day has activity.
    while (set.has(cursor)) { current += 1; cursor = U.addDays(cursor, -1); }
    // Longest streak ever seen.
    let best = 0;
    // Length of the run being measured right now.
    let run = 0;
    // The previous date in the sorted walk.
    let prev = null;
    // Sort the unique dates ascending (ISO strings sort chronologically) and walk them in order.
    [...set].sort().forEach((d) => {
      // If this date is exactly 1 day after the previous, extend the run; otherwise start a new run of 1.
      run = prev && U.diffDays(prev, d) === 1 ? run + 1 : 1;
      // Remember the longest run.
      best = Math.max(best, run);
      // Move the "previous" pointer.
      prev = d;
    });
    // `best` is at least `current` (covers the case where the live streak is the longest).
    return { current, best: Math.max(best, current), activeToday: set.has(today) };
  }

  /** Full player snapshot derived from the records. */
  /**
   * Builds the full player state from the application records.
   * @param {object[]} apps all application records.
   * @param {string} [today] today as 'YYYY-MM-DD'.
   * @returns {object} xp, level, rank, level bounds, progress percent, XP breakdown, quests, streak, events and today's XP.
   * Why: nothing about the player is stored, so recalculating here guarantees it always matches the data.
   */
  function getPlayer(apps, today = U.todayISO()) {
    // All activity events, newest first.
    const events = JT.analytics.getActivityEvents(apps);
    // Oldest first, so XP rules like "first time reaching a status" apply in true time order. The spread copies before reversing, since reverse() mutates.
    const ascending = [...events].reverse();
    // Remembers which "application:status" pairs already paid out XP.
    const seenStatus = new Set();
    // Counts notes per application for the cap.
    const notesPerApp = {};
    // XP totals per category for the breakdown display.
    const breakdown = { applications: 0, progress: 0, followups: 0, notes: 0, quests: 0 };

    // Award XP to each event in chronological order.
    ascending.forEach((e) => {
      // XP for this event; 0 unless a rule below applies.
      let xp = 0;
      // New application: flat XP, added to its breakdown bucket.
      if (e.type === 'created') { xp = XP_RULES.created; breakdown.applications += xp; }
      // Status change: only pays the first time an application reaches that status.
      if (e.type === 'status') {
        // Unique key combining application id and status.
        const key = `${e.app.id}:${e.status}`;
        // Pay out only if not seen before; `|| 0` covers unknown statuses.
        if (!seenStatus.has(key)) { seenStatus.add(key); xp = XP_RULES.status[e.status] || 0; breakdown.progress += xp; }
      }
      // Follow-up completion: flat XP.
      if (e.type === 'followup') { xp = XP_RULES.followup; breakdown.followups += xp; }
      // Notes are capped per application.
      if (e.type === 'note') {
        // Increment this application's note counter.
        notesPerApp[e.app.id] = (notesPerApp[e.app.id] || 0) + 1;
        // Only the first few notes earn XP.
        if (notesPerApp[e.app.id] <= XP_RULES.notesCapPerApp) { xp = XP_RULES.note; breakdown.notes += xp; }
      }
      // Store the XP on the event so the live ticker can show "+N XP".
      e.xp = xp;
    });

    // Group events by calendar day, needed for daily quests.
    const byDay = {};
    // `x = x || []` creates the day's array on first use, then push adds the event.
    events.forEach((e) => { (byDay[e.date] = byDay[e.date] || []).push(e); });
    // Total quests finished across all days.
    let questsCompleted = 0;
    // For each day, count the quests that day completed (each quest pays once per day).
    Object.values(byDay).forEach((dayEvents) => {
      questsCompleted += questProgress(dayEvents).filter((q) => q.done).length;
    });
    // Convert quests completed into XP.
    breakdown.quests = questsCompleted * XP_RULES.quest;

    // Total XP: add up all the breakdown buckets.
    const xp = Object.values(breakdown).reduce((s, v) => s + v, 0);
    // Level that XP corresponds to.
    const level = levelFromXp(xp);
    // XP at which the current level began.
    const floor = xpForLevel(level);
    // XP needed for the next level.
    const next = xpForLevel(level + 1);
    // Dates with real activity; the initial status entry is excluded because it duplicates the "created" event.
    const activityDates = events.filter((e) => !(e.type === 'status' && e.initial)).map((e) => e.date);

    // Return the snapshot.
    return {
      // Total XP.
      xp,
      // Current level.
      level,
      // Rank title for that level.
      rank: rankFor(level),
      // Start XP of this level.
      floor,
      // Start XP of the next level.
      next,
      // XP earned within the current level.
      intoLevel: xp - floor,
      // Total XP width of the current level.
      levelSpan: next - floor,
      // Percentage progress through the level for the XP bar.
      progress: Math.round(((xp - floor) / (next - floor)) * 100),
      // Per-category XP.
      breakdown,
      // Number of quests completed all-time.
      questsCompleted,
      // Quest progress for today (an empty list if no activity today).
      quests: questProgress(byDay[today] || []),
      // Current and best streak.
      streak: computeStreaks(activityDates, today),
      // The events, now each carrying its XP.
      events,
      // XP earned today: the events' XP plus the bonus for quests finished today.
      todayXp: (byDay[today] || []).reduce((s, e) => s + (e.xp || 0), 0)
        + questProgress(byDay[today] || []).filter((q) => q.done).length * XP_RULES.quest,
    };
  }

  // Display names for the achievement tiers.
  const TIERS = { bronze: 'Bronze', silver: 'Silver', gold: 'Gold' };

  // Achievement catalogue. Each `progress` function receives a context object `c` and returns [current, target]; the badge is earned once current reaches target.
  const ACHIEVEMENTS = [
    // Earned by having at least 1 application.
    { id: 'first_step', title: 'First Step', desc: 'Log your first application.', icon: 'bi-flag', tier: 'bronze', progress: (c) => [c.apps.length, 1] },
    // Earned at 5 applications.
    { id: 'momentum', title: 'Momentum', desc: 'Track 5 applications.', icon: 'bi-lightning-charge', tier: 'bronze', progress: (c) => [c.apps.length, 5] },
    // Earned at 15 applications.
    { id: 'pipeline', title: 'Pipeline Builder', desc: 'Track 15 applications.', icon: 'bi-diagram-3', tier: 'silver', progress: (c) => [c.apps.length, 15] },
    // Earned when one application has reached the Assessment stage.
    { id: 'test_ready', title: 'Test Ready', desc: 'Reach an assessment stage.', icon: 'bi-code-slash', tier: 'bronze', progress: (c) => [c.reached('Assessment'), 1] },
    // Earned on the first interview.
    { id: 'face_time', title: 'Face Time', desc: 'Land your first interview.', icon: 'bi-camera-video', tier: 'silver', progress: (c) => [c.reached('Interview'), 1] },
    // Earned at 3 interviews.
    { id: 'hat_trick', title: 'Hat Trick', desc: 'Reach the interview stage 3 times.', icon: 'bi-stars', tier: 'gold', progress: (c) => [c.reached('Interview'), 3] },
    // Earned on the first offer.
    { id: 'offer', title: 'Offer Unlocked', desc: 'Receive a job offer.', icon: 'bi-trophy', tier: 'gold', progress: (c) => [c.reached('Offer'), 1] },
    // Earned on the first completed follow-up.
    { id: 'follow_through', title: 'Follow Through', desc: 'Complete your first follow-up.', icon: 'bi-reply', tier: 'bronze', progress: (c) => [c.followups, 1] },
    // Earned at 10 completed follow-ups.
    { id: 'relentless', title: 'Relentless', desc: 'Complete 10 follow-ups.', icon: 'bi-arrow-repeat', tier: 'gold', progress: (c) => [c.followups, 10] },
    // Earned at 3 distinct recruiter contacts.
    { id: 'networker', title: 'Networker', desc: 'Save 3 recruiter contacts.', icon: 'bi-person-lines-fill', tier: 'silver', progress: (c) => [c.contacts, 3] },
    // Earned with a best streak of 3 days.
    { id: 'on_fire', title: 'On Fire', desc: 'Keep a 3-day activity streak.', icon: 'bi-fire', tier: 'bronze', progress: (c) => [c.player.streak.best, 3] },
    // Earned with a best streak of 7 days.
    { id: 'unstoppable', title: 'Unstoppable', desc: 'Keep a 7-day activity streak.', icon: 'bi-rocket-takeoff', tier: 'silver', progress: (c) => [c.player.streak.best, 7] },
    // Earned at 3 rejections (resilience badge).
    { id: 'thick_skin', title: 'Thick Skin', desc: 'Log 3 rejections and keep going.', icon: 'bi-shield-check', tier: 'silver', progress: (c) => [c.reached('Rejected'), 3] },
    // Earned by applying to 3 different job types; a Set counts unique values.
    { id: 'wide_net', title: 'Wide Net', desc: 'Apply across 3 job types.', icon: 'bi-grid-3x3-gap', tier: 'bronze', progress: (c) => [new Set(c.apps.map((a) => a.jobType)).size, 3] },
    // Earned at 10 timestamped notes.
    { id: 'note_taker', title: 'Note Taker', desc: 'Write 10 timestamped notes.', icon: 'bi-journal-text', tier: 'bronze', progress: (c) => [c.notes, 10] },
    {
      id: 'caught_up', title: 'All Caught Up', desc: 'Have 3+ follow-ups scheduled with none overdue.', icon: 'bi-check2-all', tier: 'silver',
      // Progress counts upcoming follow-ups (max 3) but only if nothing is overdue; otherwise 0.
      progress: (c) => [c.stats.overdue === 0 ? Math.min(c.stats.upcoming, 3) : 0, 3],
    },
  ];

  /**
   * Evaluates every achievement. `unlockedStore` is { id: timestamp } of
   * achievements already earned. Once earned, a badge stays earned.
   * @param {object[]} apps all application records.
   * @param {object} player the snapshot from getPlayer.
   * @param {Object<string, string>} [unlockedStore] previously saved unlock timestamps.
   * @param {string} [today] today as 'YYYY-MM-DD'.
   * @returns {object[]} each achievement plus current, target, pct, unlocked, earnedNow and unlockedAt.
   */
  function evaluateAchievements(apps, player, unlockedStore = {}, today = U.todayISO()) {
    // Dashboard stats (counts of overdue/upcoming and so on) used by some achievements.
    const stats = JT.analytics.getApplicationStats(apps, today);
    // Context object handed to every achievement's progress function.
    const ctx = {
      // The raw records.
      apps,
      // The stats object.
      stats,
      // The player snapshot (for streaks).
      player,
      // Helper: how many applications have ever reached a status.
      reached: (s) => apps.filter((a) => JT.applications.hasReached(a, s)).length,
      // Total completed follow-ups: add up each application's log length.
      followups: apps.reduce((s, a) => s + a.followUpLog.length, 0),
      // Total notes written across all applications.
      notes: apps.reduce((s, a) => s + a.notesLog.length, 0),
      // Number of unique recruiter contacts.
      contacts: JT.analytics.getContacts(apps).length,
    };
    // Evaluate each achievement.
    return ACHIEVEMENTS.map((a) => {
      // Array destructuring: the function returns [current, target].
      const [current, target] = a.progress(ctx);
      // True if the condition is met right now.
      const earnedNow = current >= target;
      // Return the definition plus computed progress.
      return {
        // Copy id, title, icon and so on.
        ...a,
        // Progress value capped at the target.
        current: Math.min(current, target),
        // Goal value.
        target,
        // Percentage for the progress bar.
        pct: Math.round((Math.min(current, target) / target) * 100),
        // Stays unlocked if it was ever saved as earned, even if the data later changes (for example a record is deleted).
        unlocked: earnedNow || Boolean(unlockedStore[a.id]),
        // Whether the condition is met at this moment (used by the caller to detect newly earned badges).
        earnedNow,
        // When it was first unlocked, or null.
        unlockedAt: unlockedStore[a.id] || null,
      };
    });
  }

  // Publish the public API on the shared JT namespace.
  JT.game = { XP_RULES, RANKS, TIERS, DAILY_QUESTS, ACHIEVEMENTS, xpForLevel, levelFromXp, rankFor, computeStreaks, getPlayer, evaluateAchievements };
// Invoke the IIFE, creating JT if needed.
})(globalThis.JT = globalThis.JT || {});
