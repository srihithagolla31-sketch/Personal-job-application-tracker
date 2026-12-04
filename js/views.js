/*
 * ===== File overview (for walkthroughs) =====
 * Purpose: the "view" layer. Every function here takes data (an application, a list, or a
 * 'ctx' context object) and returns an HTML string. Nothing here touches the DOM, storage or
 * the network, so each view is a pure function: same input gives the same markup.
 *
 * Where it fits in the app:
 *   - app.js (the controller) builds a context object (apps, today, settings, ui state, player
 *     stats...), calls a view such as JT.views.dashboard(ctx) and assigns the returned string
 *     to an element's innerHTML.
 *   - This file reads data helpers from other modules: JT.followUps (follow-up states),
 *     JT.analytics (funnel, heatmap, contacts), JT.filters (search and sort), JT.game (XP and
 *     achievements), JT.applications (status helpers), JT.storage, JT.auth and JT.utils.
 *   - Clicks are NOT wired here. Buttons carry data-action / data-id attributes and app.js
 *     handles them with event delegation (one listener on a parent element reads
 *     event.target.closest('[data-action]')).
 *
 * Key concepts:
 *   - Template literals (backtick strings) with ${...} placeholders build the HTML. Comments
 *     are never placed inside a template literal because they would show up in the page, so
 *     they sit above the statement and describe it.
 *   - Security: every piece of user-typed text is passed through esc() (escapeHtml) so
 *     something like <script> in a company name is displayed as text, not executed (XSS defence).
 *   - Accessibility: aria-label, role, aria-hidden and visually-hidden spans make the markup
 *     usable with screen readers; decorative icons are aria-hidden.
 *   - data-flip and data-bar attributes are hooks for the animation code (motion.js): FLIP
 *     animations move items smoothly and data-bar values are animated from 0 to the target.
 *   - The file is an IIFE (Immediately Invoked Function Expression) in strict mode, exporting
 *     its public functions on the shared JT namespace as JT.views.
 */
/**
 * views.js: pure HTML renderers. Each view receives a context object and
 * returns markup; all user text goes through escapeHtml.
 */
// IIFE: this function is defined and called straight away (see the last line) with the shared JT namespace object, so all helpers below stay private unless exported.
(function (JT) {
  // Strict mode: JavaScript reports silent mistakes as real errors.
  'use strict';

  // Alias for the shared utilities (date formatting, hashing, initials, escaping) from utils.js.
  const U = JT.utils;
  // esc is a short name for escapeHtml: it converts & < > " ' into safe entities so user text cannot inject HTML or scripts.
  const esc = U.escapeHtml;
  // Arrow function that returns JT.followUps lazily. It is a function (not a constant) because follow-ups.js may load after this file, so we look it up at call time instead of at load time.
  const FU = () => JT.followUps;

  /* ---------- Small components ---------- */

  /**
   * Small coloured badge showing an application status with its icon.
   * @param {string} status - one of JT.STATUSES (for example 'Applied').
   * @param {string} [cls] - extra CSS classes, for example 'sm'.
   * @returns {string} HTML for the badge.
   * Why it exists: statuses appear in many places (tables, boards, details) and should look identical.
   */
  function statusBadge(status, cls = '') {
    // Look up the display metadata (tone colour class and icon) for this status; fall back to 'Interested' if the status is unknown (|| gives a default).
    const m = JT.STATUS_META[status] || JT.STATUS_META.Interested;
    // Return the badge markup: a span with the tone class, a Bootstrap icon (aria-hidden because it is decorative) and the status text, escaped with esc().
    return `<span class="status-badge s-${m.tone} ${cls}"><i class="bi ${m.icon}" aria-hidden="true"></i><span>${esc(status)}</span></span>`;
  }

  /**
   * Pill showing the follow-up date and its state (overdue, today, upcoming, done...).
   * @param {Object} app - application record.
   * @param {string} today - today's date 'YYYY-MM-DD'.
   * @param {{long?: boolean}} [options] - long = always show the text label (destructuring with a default).
   * @returns {string} HTML for the pill.
   */
  function followPill(app, today, { long = false } = {}) {
    // Ask follow-ups.js for this application's state: 'none', 'overdue', 'today', 'upcoming', 'completed' or 'inactive'.
    const st = FU().getFollowUpState(app, today);
    // No follow-up scheduled: return a simple grey 'Not set' pill straight away (early return).
    if (st === 'none') return '<span class="fu-pill fu-none" title="No follow-up scheduled">Not set</span>';
    // Metadata for this state: tone class, icon and a readable label.
    const m = FU().STATE_META[st];
    // Show the text label if requested, or when the state is urgent (overdue or today); otherwise the label is hidden visually but kept for screen readers.
    const showLabel = long || st === 'overdue' || st === 'today';
    // Build the pill: the title attribute is a tooltip with label, full date and relative time ('in 3 days'); the inner span shows the short date; a nested template literal chooses a visible label or a visually-hidden one for screen readers.
    return `<span class="fu-pill fu-${m.tone}" title="${esc(m.label)} · ${esc(U.formatDate(app.followUpDate))} (${esc(U.relativeDays(app.followUpDate, today))})">
      <i class="bi ${m.icon}" aria-hidden="true"></i><span>${esc(U.formatDate(app.followUpDate, { short: true }))}</span>${showLabel ? `<span class="fu-label">${esc(m.label)}</span>` : `<span class="visually-hidden">${esc(m.label)}</span>`}</span>`;
  }

  /**
   * Round coloured avatar showing a company's initials.
   * @param {string} company - company name.
   * @param {string} [size] - CSS size class such as 'sm', 'lg' or ''.
   * @returns {string} HTML for the avatar.
   */
  function monogram(company, size = '') {
    // Hash the company name into a number from 0 to 5 so each company always gets the same colour (consistent across renders).
    const tone = U.hashIndex(company, 6);
    // Return the avatar span with the colour class t-N, size class and escaped initials; aria-hidden because the company name is already read elsewhere.
    return `<span class="mono-avatar t-${tone} ${size}" aria-hidden="true">${esc(U.initials(company))}</span>`;
  }

  /**
   * Small tag showing High / Medium / Low priority with an arrow icon.
   * @param {string} p - priority value.
   * @returns {string} HTML for the tag.
   */
  function priorityTag(p) {
    // Get the icon and tone for this priority, defaulting to Medium for unknown values.
    const m = JT.PRIORITY_META[p] || JT.PRIORITY_META.Medium;
    // Return the tag markup with an icon and the escaped priority text.
    return `<span class="prio prio-${m.tone}"><i class="bi ${m.icon}" aria-hidden="true"></i>${esc(p)}</span>`;
  }

  /**
   * Friendly placeholder block shown when a list has nothing to display.
   * @param {{icon?: string, title: string, text: string, action?: string}} options - destructured with defaults: icon class, heading, message, and optional raw HTML for a button.
   * @returns {string} HTML for the empty state.
   * Why it exists: avoids blank screens and tells the user what to do next. 'action' is trusted HTML written in this file, so it is not escaped.
   */
  function emptyState({ icon = 'bi-inbox', title, text, action = '' }) {
    // Return the placeholder: an icon, an escaped heading and paragraph, then the optional action markup (a template literal that spans two lines).
    return `<div class="empty-state"><div class="empty-icon"><i class="bi ${icon}" aria-hidden="true"></i></div>
      <h3>${esc(title)}</h3><p>${esc(text)}</p>${action}</div>`;
  }

  /**
   * A dropdown to change an application's status directly from a list row or card.
   * @param {Object} app - application record.
   * @param {string} [cls] - extra CSS classes.
   * @returns {string} HTML for the select element.
   * Why it exists: the data-action="status-change" attribute lets app.js catch the change event with event delegation.
   */
  function statusSelect(app, cls = '') {
    // Metadata for the current status, used to colour the select box.
    const m = JT.STATUS_META[app.status];
    // Return the select element. data-action tells app.js what to do and data-id says which application; aria-label names it for screen readers. The options are built on the next line.
    return `<select class="form-select form-select-sm status-select s-${m.tone} ${cls}" data-action="status-change" data-id="${esc(app.id)}" aria-label="Update status for ${esc(app.company)}">
      ${JT.STATUSES.map((s) => `<option value="${s}" ${s === app.status ? 'selected' : ''}>${s}</option>`).join('')}
    </select>`;
  }

  /**
   * Circular XP/level ring drawn with SVG.
   * @param {Object} player - player stats from game.js (level, progress percent).
   * @param {number} [size] - diameter in pixels (default 92).
   * @returns {string} HTML containing an SVG.
   * Why it exists: a visual indicator of progress to the next level.
   */
  function levelRing(player, size = 92) {
    // Radius of the circle: half the size minus 7px so the stroke fits inside the SVG.
    const r = (size / 2) - 7;
    // Circumference of the circle (2 x pi x r); the length of the stroke if fully drawn.
    const c = 2 * Math.PI * r;
    // Stroke offset for the progress arc: the unfilled fraction of the circumference. The animation code later animates from full offset to this value.
    const off = c * (1 - player.progress / 100);
    // Return the ring: a wrapper div with an accessible label (role=img), an SVG with a grey track circle and a coloured fill circle (starting fully hidden via stroke-dashoffset, with data-offset holding the real target), and a text block showing the level number. toFixed(1) limits decimals.
    return `<div class="level-ring" style="width:${size}px;height:${size}px" aria-label="Level ${player.level}, ${player.progress}% to next level" role="img">
      <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-track"/>
        <circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fill" stroke-dasharray="${c.toFixed(1)}" stroke-dashoffset="${c.toFixed(1)}" data-bar="ring-${size}" data-offset="${off.toFixed(1)}"/>
      </svg>
      <div class="ring-text"><span class="lv-label">LV</span><span class="lv-num">${player.level}</span></div>
    </div>`;
  }

  /**
   * Horizontal XP progress bar with an optional caption.
   * @param {Object} player - player stats (progress percent, intoLevel, levelSpan, next, xp, level).
   * @param {boolean} [label] - show the 'x / y XP' caption (default true).
   * @returns {string} HTML for the bar.
   */
  function xpBar(player, label = true) {
    // Return the bar: role=progressbar with aria-value attributes for assistive tech; the fill starts at width 0% and data-width holds the target that motion.js animates to; the caption (a nested ternary template) shows XP in this level and XP still needed, or nothing when label is false.
    return `<div class="xpbar" role="progressbar" aria-label="Experience toward level ${player.level + 1}" aria-valuemin="0" aria-valuemax="${player.levelSpan}" aria-valuenow="${player.intoLevel}">
        <div class="xpbar-fill" style="width:0%" data-bar="xp" data-width="${player.progress}%"></div><div class="xpbar-ticks" aria-hidden="true"></div></div>
      ${label ? `<div class="d-flex justify-content-between xp-caption"><span>${player.intoLevel} / ${player.levelSpan} XP</span><span>${player.next - player.xp} XP to LV ${player.level + 1}</span></div>` : ''}`;
  }

  /* ---------- Dashboard ---------- */

  /**
   * Picks the single most useful suggestion for the dashboard 'Suggested next step' card.
   * @param {Object[]} apps - all applications.
   * @param {string} today - today's date 'YYYY-MM-DD'.
   * @returns {Object} { icon, tone, text, href|action, cta }: what to say and where the button goes.
   * Why it exists: gives the user one clear priority. Rules run in order and the first match wins: overdue follow-up, interview within 7 days, follow-up due today, upcoming deadline, otherwise 'all caught up'.
   */
  function nextBestMove(apps, today) {
    // Get follow-ups whose date has passed and are not completed.
    const overdue = FU().getOverdueFollowUps(apps, today);
    // If there is at least one overdue follow-up...
    if (overdue.length) {
      // ...take the first (most urgent) one.
      const a = overdue[0];
      // Return a suggestion object: text contains a little trusted HTML (<b>), user data is escaped, and href is a hash route (#/app/id) with encodeURIComponent making the id URL-safe.
      return { icon: 'bi-exclamation-triangle', tone: 'danger', text: `Follow up with <b>${esc(a.company)}</b>. It was due ${esc(U.relativeDays(a.followUpDate, today))}.`, href: `#/app/${encodeURIComponent(a.id)}`, cta: 'Review' };
    }
    // Find the next interview: keep open (not closed) apps with an interview date today or later and within 7 days (filter with an arrow function)...
    const interview = apps.filter((a) => a.interviewDate && a.interviewDate >= today && !JT.applications.isClosed(a) && U.diffDays(today, a.interviewDate) <= 7)
      // ...sort by date, earliest first, and take the first element ([0], which is undefined when none match).
      .sort((a, b) => a.interviewDate.localeCompare(b.interviewDate))[0];
    // If an interview is coming up...
    if (interview) {
      // ...suggest preparing for it, showing relative and absolute dates.
      return { icon: 'bi-camera-video', tone: 'interview', text: `Prepare for your <b>${esc(interview.company)}</b> interview ${esc(U.relativeDays(interview.interviewDate, today))} (${esc(U.formatDate(interview.interviewDate))}).`, href: `#/app/${encodeURIComponent(interview.id)}`, cta: 'Prep' };
    }
    // Find the first upcoming follow-up that is due exactly today (find returns the first match or undefined).
    const dueToday = FU().getUpcomingFollowUps(apps, today).find((a) => a.followUpDate === today);
    // If there is one...
    if (dueToday) {
      // ...suggest opening it.
      return { icon: 'bi-alarm', tone: 'warning', text: `Follow-up with <b>${esc(dueToday.company)}</b> is due today.`, href: `#/app/${encodeURIComponent(dueToday.id)}`, cta: 'Open' };
    }
    // Find Interested (not yet applied) apps with a deadline in the next 7 days, sorted so the earliest deadline is first, and take the first.
    const deadline = apps.filter((a) => a.status === 'Interested' && a.deadline && a.deadline >= today && U.diffDays(today, a.deadline) <= 7)
      .sort((a, b) => a.deadline.localeCompare(b.deadline))[0];
    // If one exists...
    if (deadline) {
      // ...suggest applying before the deadline.
      return { icon: 'bi-hourglass-split', tone: 'warning', text: `Apply to <b>${esc(deadline.company)}</b> before the deadline ${esc(U.relativeDays(deadline.deadline, today))}.`, href: `#/app/${encodeURIComponent(deadline.id)}`, cta: 'Open' };
    }
    // Fallback when nothing is urgent: a friendly message and a button that triggers the add-application action instead of a link (note the escaped apostrophe in the string).
    return { icon: 'bi-check2-circle', tone: 'success', text: 'You\'re all caught up. Nothing needs your attention right now.', action: 'add-app', cta: 'Add application' };
  }

  /**
   * One summary tile in the dashboard stat strip (a link to a filtered list).
   * @param {{label: string, value: number, tone: string, sub: string, href: string, suffix?: string}} options - destructured argument.
   * @returns {string} HTML for the card.
   */
  function statCard({ label, value, tone, sub, href, suffix = '' }) {
    // Return an anchor tile: href makes it clickable; data-count and data-suffix are read by motion.js to animate a count-up; the label is escaped, 'sub' is pre-built HTML text from the caller.
    return `<a class="stat-card tone-${tone}" href="${href}">
        <span class="stat-label">${esc(label)}</span>
        <span class="stat-value" data-count="${value}" data-suffix="${suffix}">${value}${suffix}</span>
        <span class="stat-sub">${sub}</span>
      </a>`;
  }

  /**
   * The hiring pipeline: one node per stage with counts and conversion percentages, plus chips for closed outcomes.
   * @param {Object[]} apps - all applications.
   * @returns {string} HTML for the pipeline.
   */
  function pipelineTrack(apps) {
    // Ask analytics.js for the funnel: for each pipeline stage, how many are there now ('current') and how many ever reached it ('reached').
    const funnel = JT.analytics.getFunnel(apps);
    // Count Rejected and Withdrawn apps: map each status name to an object { s, n }, where n is the filtered count.
    const closed = ['Rejected', 'Withdrawn'].map((s) => ({ s, n: apps.filter((a) => a.status === s).length }));
    // Return the pipeline: a list wrapper, then (inside the template) funnel.map builds one link per stage. For each stage it looks up display metadata, finds the previous stage's reached-count, and computes a conversion percentage (rounded) only from the third stage onwards when the previous count is non-zero. Each node is an anchor to the filtered applications list, shows an optional connector with the percentage, an icon, the current count (animated via data-count), the label and 'reached' total. Finally the closed chips are mapped from the 'closed' array. The blocks are joined with .join('') because map returns an array and we need one string.
    return `<div class="pipeline" role="list">
      ${funnel.map((f, i) => {
        const m = JT.STATUS_META[f.stage];
        const prev = i > 0 ? funnel[i - 1].reached : 0;
        const conv = i > 1 && prev ? Math.round((f.reached / prev) * 100) : null;
        return `<a role="listitem" class="pipe-node s-${m.tone}" href="#/applications?status=${f.stage}" aria-label="${f.stage}: ${f.current} now, ${f.reached} reached">
          ${i > 0 ? `<span class="pipe-link" aria-hidden="true">${conv !== null ? `<span class="pipe-conv">${conv}%</span>` : ''}</span>` : ''}
          <span class="pipe-dot"><i class="bi ${m.icon}" aria-hidden="true"></i></span>
          <span class="pipe-count" data-count="${f.current}">${f.current}</span>
          <span class="pipe-label">${f.stage}</span>
          <span class="pipe-reached">${f.reached} reached</span>
        </a>`;
      }).join('')}
      <div class="pipe-closed" role="listitem">
        ${closed.map((c) => `<a class="closed-chip s-${JT.STATUS_META[c.s].tone}" href="#/applications?status=${c.s}"><i class="bi ${JT.STATUS_META[c.s].icon}" aria-hidden="true"></i>${c.s} <b>${c.n}</b></a>`).join('')}
      </div>
    </div>`;
  }

  /**
   * One row in a follow-up list (company, role, pill and action buttons).
   * @param {Object} app - application record.
   * @param {string} today - today's date.
   * @param {{compact?: boolean}} [options] - compact hides the note and the 'reschedule' button (used on the dashboard).
   * @returns {string} HTML for an li element.
   */
  function followRow(app, today, { compact = false } = {}) {
    // State of this follow-up, used for a CSS class on the row.
    const st = FU().getFollowUpState(app, today);
    // Return the list item: data-flip gives motion.js a key to animate reordering; it contains an avatar, a link to the application, job title plus an optional italic follow-up note (hidden when compact), the pill, and three buttons (complete, snooze 3 days, reschedule) that carry data-action and data-id for event delegation in app.js.
    return `<li class="fu-row fu-row-${st}" data-flip="fu-${esc(app.id)}">
      ${monogram(app.company, 'sm')}
      <div class="min-w-0 flex-grow-1">
        <a class="row-title" href="#/app/${encodeURIComponent(app.id)}">${esc(app.company)}</a>
        <div class="row-sub text-truncate">${esc(app.jobTitle)}${app.followUpNote && !compact ? ` · <span class="fst-italic">${esc(app.followUpNote)}</span>` : ''}</div>
      </div>
      ${followPill(app, today, { long: !compact })}
      <div class="row-actions">
        <button class="btn btn-icon btn-sm btn-ok" data-action="complete-followup" data-id="${esc(app.id)}" aria-label="Mark follow-up complete for ${esc(app.company)}" title="Mark follow-up complete"><i class="bi bi-check-lg"></i></button>
        <button class="btn btn-icon btn-sm" data-action="snooze" data-days="3" data-id="${esc(app.id)}" aria-label="Reschedule ${esc(app.company)} follow-up by 3 days" title="Snooze 3 days"><i class="bi bi-clock-history"></i></button>
        ${compact ? '' : `<button class="btn btn-icon btn-sm" data-action="schedule-followup" data-id="${esc(app.id)}" aria-label="Pick a new follow-up date for ${esc(app.company)}" title="Reschedule"><i class="bi bi-calendar2-week"></i></button>`}
      </div>
    </li>`;
  }

  /**
   * GitHub-style activity heatmap of the last 18 weeks.
   * @param {Object} player - player stats; player.events is the list of XP events.
   * @param {string} today - today's date.
   * @returns {string} HTML for the heatmap and legend.
   */
  function heatmap(player, today) {
    // Get the heatmap data (weeks, cells with activity level, month labels, total) for the last 18 weeks.
    const hm = JT.analytics.getHeatmap(player.events, today, 18);
    // Will hold one HTML string per week column.
    const cols = [];
    // Loop once per week; 'w' is the week index. (+= 1 is used instead of ++ by style.)
    for (let w = 0; w < hm.weeks; w += 1) {
      // Take this week's 7 cells with slice, and map each to a small span: the class encodes the activity level, 'future' and 'is-today' are added conditionally, and the tooltip shows the count with singular/plural text and the date. join('') makes one string.
      const cells = hm.cells.slice(w * 7, w * 7 + 7).map((c) => `<span class="hm-cell l${c.level}${c.future ? ' future' : ''}${c.date === today ? ' is-today' : ''}" title="${c.count} ${c.count === 1 ? 'activity' : 'activities'} · ${U.formatDate(c.date)}"></span>`).join('');
      // Wrap the cells in a column with a month label and add it to the cols array.
      cols.push(`<div class="hm-col"><span class="hm-month">${hm.months[w]}</span>${cells}</div>`);
    }
    // Return the heatmap: day-of-week labels on the left, the grid of week columns (an accessible image with a summary label), and a legend with the totals and five sample cells from Less to More.
    return `<div class="heatmap-wrap"><div class="hm-days" aria-hidden="true"><span></span><span>Mon</span><span></span><span>Wed</span><span></span><span>Fri</span><span></span><span></span></div>
      <div class="heatmap" role="img" aria-label="${hm.total} activities in the last ${hm.weeks} weeks">${cols.join('')}</div></div>
      <div class="hm-legend"><span>${hm.total} actions in ${hm.weeks} weeks</span><span class="ms-auto">Less</span>${[0, 1, 2, 3, 4].map((l) => `<span class="hm-cell l${l}"></span>`).join('')}<span>More</span></div>`;
  }

  /**
   * A trophy/achievement card, locked or unlocked.
   * @param {Object} a - achievement (id, title, desc, tier, unlocked, icon, progress values).
   * @param {{mini?: boolean}} [options] - mini shows a compact version.
   * @returns {string} HTML for the card.
   */
  function achievementTile(a, { mini = false } = {}) {
    // Return the card: classes show locked/unlocked and tier; data-flip is the animation key; the title tooltip combines title and description. Inside: a badge icon (a lock when locked), the title with an optional tier tag, the description, then either an 'Unlocked' line with the date, or (when locked) a progress bar and 'current / target' text. Nested ternaries choose between these.
    return `<div class="ach ${a.unlocked ? 'unlocked' : 'locked'} tier-${a.tier} ${mini ? 'mini' : ''}" data-flip="ach-${a.id}${mini ? '-mini' : ''}" title="${esc(a.title)}: ${esc(a.desc)}">
      <div class="ach-badge"><i class="bi ${a.unlocked ? a.icon : 'bi-lock-fill'}" aria-hidden="true"></i></div>
      <div class="ach-body min-w-0">
        <div class="ach-title">${esc(a.title)} ${a.unlocked ? `<span class="tier-tag">${JT.game.TIERS[a.tier]}</span>` : ''}</div>
        <div class="ach-desc">${esc(a.desc)}</div>
        ${a.unlocked ? (mini ? '' : `<div class="ach-meta"><i class="bi bi-check-circle-fill" aria-hidden="true"></i> Unlocked${a.unlockedAt ? ` · ${esc(U.formatDate(U.localDateOf(a.unlockedAt)))}` : ''}</div>`)
          : `<div class="ach-progress" role="progressbar" aria-label="${esc(a.title)} progress" aria-valuemin="0" aria-valuemax="${a.target}" aria-valuenow="${a.current}"><span style="width:${a.pct}%"></span></div><div class="ach-meta">${a.current} / ${a.target}</div>`}
      </div></div>`;
  }

  /**
   * Builds the whole Dashboard page.
   * @param {Object} ctx - context: apps, today, player, stats, achievements, displayName.
   * @returns {string} HTML for the page.
   * Why it exists: the home screen summarising progress, follow-ups, activity and trophies.
   */
  function dashboard(ctx) {
    // Object destructuring: pull the needed properties out of ctx into local constants.
    const { apps, today, player, stats, achievements, displayName } = ctx;
    // If the user has no applications yet...
    if (!apps.length) {
      // ...return a welcome/empty state with buttons to add an application or load sample data (the data-action values are handled in app.js).
      return `<div class="page-head"><div><h1>Dashboard</h1><p class="page-sub">Welcome, ${esc(displayName)}.</p></div></div>
      <section class="panel hero-empty text-center">
        <div class="empty-icon big"><i class="bi bi-briefcase" aria-hidden="true"></i></div>
        <h2 class="h4 mt-3">No applications yet</h2>
        <p class="text-muted mx-auto" style="max-width:480px">Add the first job or internship you've applied to. You can track its status, follow-ups and recruiter contact from here.</p>
        <div class="d-flex gap-2 justify-content-center flex-wrap mt-3">
          <button class="btn btn-primary" data-action="add-app"><i class="bi bi-plus-lg" aria-hidden="true"></i> Add application</button>
          <button class="btn btn-outline-secondary" data-action="reset-demo">Load sample data</button>
        </div></section>`;
    }

    // The single recommended next step.
    const move = nextBestMove(apps, today);
    // All overdue follow-ups.
    const overdue = FU().getOverdueFollowUps(apps, today);
    // All upcoming follow-ups.
    const upcoming = FU().getUpcomingFollowUps(apps, today);
    // Combine overdue first then upcoming using spread, and keep only the first 6 for the dashboard.
    const fuList = [...overdue, ...upcoming].slice(0, 6);
    // The 5 most recently updated applications.
    const recent = JT.analytics.getRecentlyUpdated(apps, 5);
    // Unlocked achievements, newest first (compare unlock times as strings, newest first by swapping b and a).
    const unlocked = achievements.filter((a) => a.unlocked).sort((a, b) => String(b.unlockedAt).localeCompare(String(a.unlockedAt)));
    // The two locked achievements closest to completion: sort by percent descending and take two.
    const nextUp = achievements.filter((a) => !a.unlocked).sort((a, b) => b.pct - a.pct).slice(0, 2);

    // Return the full page markup. It contains: a header with a welcome message; a 'Progress' section with the level ring, rank, XP text, XP bar, streak box and the next-step card (link or button depending on whether move.href exists); a 'Daily quests' panel built by mapping player.quests into list items with progress bars; a stat strip of six statCard tiles; the pipeline; a follow-ups panel (list or empty state, with an overdue count badge); a recently updated list; an activity heatmap panel; and a trophies panel with mini badges and the next two achievements. Helper functions above are called inside ${...} placeholders and their results are inserted.
    return `
    <div class="page-head">
      <div><h1>Dashboard</h1><p class="page-sub">Welcome back, ${esc(displayName)}. Here is where your search stands on ${esc(U.formatDate(today))}.</p></div>
    </div>
    <section class="row g-3 mb-3" aria-label="Progress">
      <div class="col-xl-8">
        <div class="panel player-card h-100">
          <div class="d-flex gap-3 align-items-center flex-wrap flex-sm-nowrap">
            ${levelRing(player)}
            <div class="flex-grow-1 min-w-0">
              <p class="eyebrow mb-1">Your progress</p>
              <h2 class="h4 mb-1 text-truncate">${esc(player.rank)}</h2>
              <p class="text-muted mb-2 small">${player.xp.toLocaleString()} XP total${player.todayXp ? ` · <span class="text-xp">+${player.todayXp} today</span>` : ''}</p>
              ${xpBar(player)}
            </div>
            <a class="streak-box ${player.streak.activeToday ? 'lit' : ''}" href="#/trophies" aria-label="${player.streak.current} day streak${player.streak.activeToday ? '' : ', log activity today to keep it'}">
              <i class="bi bi-fire" aria-hidden="true"></i><b>${player.streak.current}</b><span>day streak</span>
            </a>
          </div>
          <div class="next-move tone-${move.tone} mt-3">
            <span class="nm-icon"><i class="bi ${move.icon}" aria-hidden="true"></i></span>
            <div class="flex-grow-1 min-w-0"><span class="eyebrow">Suggested next step</span><p class="mb-0">${move.text}</p></div>
            ${move.href ? `<a class="btn btn-sm btn-outline-primary" href="${move.href}">${move.cta}</a>` : `<button class="btn btn-sm btn-outline-primary" data-action="${move.action}">${move.cta}</button>`}
          </div>
        </div>
      </div>
      <div class="col-xl-4">
        <div class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Daily quests</h2><span class="small text-muted">+${JT.game.XP_RULES.quest} XP each</span></div>
          <ul class="quest-list">
            ${player.quests.map((q) => `<li class="quest ${q.done ? 'done' : ''}" data-flip="quest-${q.id}">
              <span class="quest-check"><i class="bi ${q.done ? 'bi-check-lg' : q.icon}" aria-hidden="true"></i></span>
              <div class="flex-grow-1 min-w-0"><div class="quest-title">${esc(q.title)}</div>
                <div class="quest-bar"><span style="width:${(q.current / q.target) * 100}%"></span></div></div>
              <span class="quest-count tnum">${q.current}/${q.target}</span>
              <span class="visually-hidden">${q.done ? 'Completed' : 'In progress'}</span>
            </li>`).join('')}
          </ul>
          <p class="small text-muted mb-0 mt-2">Quests reset at midnight.</p>
        </div>
      </div>
    </section>

    <section class="panel stat-strip mb-3" aria-label="Summary metrics">
      ${statCard({ label: 'Total applications', value: stats.total, tone: 'primary', sub: `${stats.updatedThisWeek} updated this week`, href: '#/applications' })}
      ${statCard({ label: 'Active', value: stats.active, tone: 'info', sub: `${stats.responseRate}% response rate`, href: '#/applications?status=active' })}
      ${statCard({ label: 'Interviews', value: stats.interviews, tone: 'xp', sub: `${stats.interviewRate}% interview rate`, href: '#/applications?status=Interview' })}
      ${statCard({ label: 'Offers', value: stats.offers, tone: 'success', sub: stats.offers ? `${stats.offers === 1 ? '1 offer' : `${stats.offers} offers`} received` : 'None yet', href: '#/applications?status=Offer' })}
      ${statCard({ label: 'Rejected', value: stats.rejected, tone: 'danger', sub: `${stats.withdrawn} withdrawn`, href: '#/applications?status=Rejected' })}
      ${statCard({ label: 'Overdue follow-ups', value: stats.overdue, tone: stats.overdue ? 'warning' : 'muted', sub: `${stats.upcoming} upcoming`, href: '#/followups' })}
    </section>

    <section class="panel mb-3" aria-labelledby="pipe-title">
      <div class="panel-head"><h2 class="panel-title" id="pipe-title">Pipeline</h2>
        <span class="small text-muted d-none d-md-inline">Select a stage to filter. Percentages show conversion from the previous stage.</span></div>
      ${pipelineTrack(apps)}
    </section>

    <section class="row g-3 mb-3">
      <div class="col-lg-7">
        <div class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Follow-ups
            ${overdue.length ? `<span class="count-badge danger">${overdue.length} overdue</span>` : ''}</h2>
            <a class="small" href="#/followups">View all <i class="bi bi-arrow-right" aria-hidden="true"></i></a></div>
          ${fuList.length ? `<ul class="fu-list">${fuList.map((a) => followRow(a, today, { compact: true })).join('')}</ul>`
            : emptyState({ icon: 'bi-check2-all', title: 'No follow-ups due', text: 'Nothing needs your attention right now. Schedule a follow-up from any application.' })}
        </div>
      </div>
      <div class="col-lg-5">
        <div class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Recently updated</h2>
            <a class="small" href="#/applications">View all <i class="bi bi-arrow-right" aria-hidden="true"></i></a></div>
          <ul class="recent-list">
            ${recent.map((a) => `<li data-flip="recent-${esc(a.id)}"><a href="#/app/${encodeURIComponent(a.id)}" class="recent-item">
              ${monogram(a.company, 'sm')}
              <span class="min-w-0 flex-grow-1"><span class="row-title d-block text-truncate">${esc(a.company)}</span><span class="row-sub d-block text-truncate">${esc(a.jobTitle)}</span></span>
              <span class="text-end">${statusBadge(a.status, 'sm')}<span class="row-time d-block">${esc(U.timeAgo(a.updatedAt))}</span></span>
            </a></li>`).join('')}
          </ul>
        </div>
      </div>
    </section>

    <section class="row g-3">
      <div class="col-lg-8">
        <div class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Activity</h2>
            <span class="small text-muted">Best streak: ${player.streak.best} ${player.streak.best === 1 ? 'day' : 'days'}</span></div>
          ${heatmap(player, today)}
        </div>
      </div>
      <div class="col-lg-4">
        <div class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Trophies <span class="count-badge">${unlocked.length}/${achievements.length}</span></h2>
            <a class="small" href="#/trophies">View all <i class="bi bi-arrow-right" aria-hidden="true"></i></a></div>
          <div class="badge-strip mb-3">${unlocked.slice(0, 6).map((a) => `<span class="mini-badge tier-${a.tier}" title="${esc(a.title)}"><i class="bi ${a.icon}" aria-hidden="true"></i><span class="visually-hidden">${esc(a.title)}</span></span>`).join('') || '<span class="small text-muted">No trophies yet. They unlock as you make progress.</span>'}</div>
          <p class="eyebrow mb-2">Next up</p>
          ${nextUp.map((a) => achievementTile(a, { mini: true })).join('') || '<p class="small text-muted mb-0">You have unlocked every trophy.</p>'}
        </div>
      </div>
    </section>`;
  }

  /* ---------- Applications ---------- */

  /**
   * Builds the Applications page shell: header, search/filter toolbar and status chips.
   * @param {Object} ctx - context with apps, ui (current filters) and settings (view mode, sort).
   * @returns {string} HTML. The results list itself is filled in separately by results() into the #results div, so typing in the search box does not rebuild the toolbar.
   */
  function applicationsShell(ctx) {
    // Destructure the needed parts of ctx.
    const { apps, ui, settings } = ctx;
    // Shortcut for the current filter values (query, status, jobType, priority).
    const f = ui.filters;
    // Count apps per status: map each status to [status, count] pairs, then Object.fromEntries turns the pairs into an object like { Applied: 3 }.
    const counts = Object.fromEntries(JT.STATUSES.map((s) => [s, apps.filter((a) => a.status === s).length]));
    // Count apps in an active status.
    const active = apps.filter((a) => JT.ACTIVE_STATUSES.includes(a.status)).length;
    // Local helper that builds one status filter chip button: it is highlighted when selected, gets a status colour (except for 'all' and 'active'), exposes aria-pressed for accessibility, and shows an optional icon, label and count. data-action/data-value are read by app.js.
    const chip = (value, label, n, icon = '') => `<button type="button" class="chip ${f.status === value ? 'on' : ''} ${value !== 'all' && value !== 'active' ? `s-${JT.STATUS_META[value].tone}` : ''}" data-action="filter-status" data-value="${value}" aria-pressed="${f.status === value}">${icon ? `<i class="bi ${icon}" aria-hidden="true"></i>` : ''}${label}<span class="chip-n">${n}</span></button>`;
    // Local helper that builds <option> tags for a list and marks the current value as selected.
    const opt = (list, val) => list.map((v) => `<option value="${v}" ${val === v ? 'selected' : ''}>${v}</option>`).join('');

    // Return the page: header with List/Board toggle buttons (active class and aria-pressed follow settings.listView) and an Export CSV button; a search toolbar with a text input pre-filled with the escaped query, job-type and priority selects, a sort select built from JT.filters.SORTS and a Clear button; a row of chips (All, Active, then each status); and empty placeholders for the result count and the results list that app.js fills in.
    return `
    <div class="page-head">
      <div><h1>Applications</h1><p class="page-sub">Every job and internship you are tracking.</p></div>
      <div class="d-flex gap-2 flex-wrap">
        <div class="btn-group view-toggle" role="group" aria-label="Choose layout">
          <button class="btn btn-sm ${settings.listView === 'table' ? 'active' : ''}" data-action="set-view" data-view="table" aria-pressed="${settings.listView === 'table'}"><i class="bi bi-list-ul" aria-hidden="true"></i> List</button>
          <button class="btn btn-sm ${settings.listView === 'board' ? 'active' : ''}" data-action="set-view" data-view="board" aria-pressed="${settings.listView === 'board'}"><i class="bi bi-kanban" aria-hidden="true"></i> Board</button>
        </div>
        <button class="btn btn-sm btn-outline-secondary" data-action="export-csv"><i class="bi bi-download" aria-hidden="true"></i> Export CSV</button>
      </div>
    </div>

    <div class="panel toolbar mb-3" role="search">
      <div class="row g-2 align-items-center">
        <div class="col-12 col-lg-5">
          <label class="visually-hidden" for="search-input">Search applications</label>
          <div class="search-box"><i class="bi bi-search" aria-hidden="true"></i>
            <input id="search-input" type="search" class="form-control" placeholder="Search company, role or recruiter…" value="${esc(f.query)}" autocomplete="off" data-filter="query">
            <kbd class="d-none d-md-inline">/</kbd></div>
        </div>
        <div class="col-6 col-md-3 col-lg-2">
          <label class="visually-hidden" for="filter-type">Job type</label>
          <select id="filter-type" class="form-select" data-filter="jobType"><option value="all">All types</option>${opt(JT.JOB_TYPES, f.jobType)}</select>
        </div>
        <div class="col-6 col-md-3 col-lg-2">
          <label class="visually-hidden" for="filter-priority">Priority</label>
          <select id="filter-priority" class="form-select" data-filter="priority"><option value="all">Any priority</option>${opt(JT.PRIORITIES, f.priority)}</select>
        </div>
        <div class="col-8 col-md-4 col-lg-2">
          <label class="visually-hidden" for="sort-select">Sort by</label>
          <select id="sort-select" class="form-select" data-filter="sort">${Object.entries(JT.filters.SORTS).map(([k, s]) => `<option value="${k}" ${settings.sort === k ? 'selected' : ''}>Sort: ${s.label}</option>`).join('')}</select>
        </div>
        <div class="col-4 col-md-2 col-lg-1 d-grid">
          <button class="btn btn-outline-secondary" data-action="clear-filters" title="Clear all filters"><i class="bi bi-x-circle" aria-hidden="true"></i><span class="d-lg-none"> Clear</span><span class="visually-hidden"> filters</span></button>
        </div>
      </div>
      <div class="chip-row mt-2" role="group" aria-label="Filter by status">
        ${chip('all', 'All', apps.length)}${chip('active', 'Active', active)}
        ${JT.STATUSES.map((s) => chip(s, s, counts[s], JT.STATUS_META[s].icon)).join('')}
      </div>
    </div>
    <p class="results-count" id="results-count" aria-live="polite"></p>
    <div id="results"></div>`;
  }

  /**
   * Desktop table view of applications (hidden on small screens).
   * @param {Object[]} list - applications already filtered and sorted.
   * @param {string} today - today's date.
   * @returns {string} HTML containing a table plus a card list for mobile.
   */
  function applicationsTable(list, today) {
    // Return a responsive pair: a Bootstrap table shown only on large screens (d-none d-lg-block) with a screen-reader caption and column headers, one row per application (clickable via data-row-href, with company avatar and link, job title and type, applied date, status dropdown, priority tag, follow-up pill and view/edit/delete icon buttons); plus a card list shown only below large screens that reuses applicationCard().
    return `<div class="panel p-0 d-none d-lg-block"><div class="table-responsive">
      <table class="table app-table align-middle mb-0">
        <caption class="visually-hidden">Job applications</caption>
        <thead><tr><th scope="col">Company</th><th scope="col">Job title</th><th scope="col">Applied</th><th scope="col">Status</th><th scope="col">Priority</th><th scope="col">Follow-up</th><th scope="col" class="text-end">Actions</th></tr></thead>
        <tbody>
        ${list.map((a) => `<tr data-row-href="#/app/${encodeURIComponent(a.id)}" data-flip="row-${esc(a.id)}">
          <td><div class="d-flex align-items-center gap-2">${monogram(a.company, 'sm')}<div class="min-w-0"><a class="row-title" href="#/app/${encodeURIComponent(a.id)}">${esc(a.company)}</a><div class="row-sub">${esc(a.location || 'No location')}</div></div></div></td>
          <td><div class="fw-medium">${esc(a.jobTitle)}</div><div class="row-sub">${esc(a.jobType)}</div></td>
          <td class="small text-nowrap">${esc(U.formatDate(a.applicationDate, { short: true }))}</td>
          <td style="min-width:150px">${statusSelect(a)}</td>
          <td>${priorityTag(a.priority)}</td>
          <td class="text-nowrap">${followPill(a, today)}</td>
          <td class="text-end text-nowrap">
            <a class="btn btn-icon btn-sm" href="#/app/${encodeURIComponent(a.id)}" aria-label="View application ${esc(a.company)}" title="View application"><i class="bi bi-eye"></i></a>
            <button class="btn btn-icon btn-sm" data-action="edit-app" data-id="${esc(a.id)}" aria-label="Edit ${esc(a.company)}" title="Edit"><i class="bi bi-pencil"></i></button>
            <button class="btn btn-icon btn-sm btn-danger-soft" data-action="delete-app" data-id="${esc(a.id)}" aria-label="Delete ${esc(a.company)}" title="Delete"><i class="bi bi-trash3"></i></button>
          </td></tr>`).join('')}
        </tbody></table></div></div>
      <div class="d-lg-none card-list">${list.map((a) => applicationCard(a, today)).join('')}</div>`;
  }

  /**
   * Mobile card version of one application row.
   * @param {Object} a - application record.
   * @param {string} today - today's date.
   * @returns {string} HTML for the card.
   */
  function applicationCard(a, today) {
    // Return an article card with avatar, company link, job title and type, priority tag, a small definition list (applied date and follow-up pill) and a row with the status select and edit/delete buttons.
    return `<article class="app-card panel" data-flip="card-${esc(a.id)}">
      <div class="d-flex gap-2 align-items-start">
        ${monogram(a.company)}
        <div class="min-w-0 flex-grow-1">
          <a class="row-title stretched-link-off" href="#/app/${encodeURIComponent(a.id)}">${esc(a.company)}</a>
          <div class="row-sub">${esc(a.jobTitle)} · ${esc(a.jobType)}</div>
        </div>
        ${priorityTag(a.priority)}
      </div>
      <dl class="app-card-meta">
        <div><dt>Applied</dt><dd>${esc(U.formatDate(a.applicationDate, { short: true }))}</dd></div>
        <div><dt>Follow-up</dt><dd>${followPill(a, today)}</dd></div>
      </dl>
      <div class="d-flex gap-2 align-items-center">
        <div class="flex-grow-1">${statusSelect(a)}</div>
        <button class="btn btn-icon btn-sm" data-action="edit-app" data-id="${esc(a.id)}" aria-label="Edit ${esc(a.company)}"><i class="bi bi-pencil"></i></button>
        <button class="btn btn-icon btn-sm btn-danger-soft" data-action="delete-app" data-id="${esc(a.id)}" aria-label="Delete ${esc(a.company)}"><i class="bi bi-trash3"></i></button>
      </div></article>`;
  }

  /**
   * Kanban board: one column per status with draggable cards.
   * @param {Object[]} list - applications already filtered and sorted.
   * @param {string} today - today's date.
   * @returns {string} HTML for the board.
   * Why it exists: dragging a card to another column changes its status (drag events are handled in app.js using data-drag-id and data-drop-status).
   */
  function board(list, today) {
    // Return a hint paragraph and the board wrapper. Inside, JT.STATUSES.map builds one column per status: it filters the apps for that status, looks up its colour metadata, then returns a section (the drop target, labelled for screen readers) with a header badge and count, and a body of draggable article cards (each with avatar, company link, title, priority, follow-up pill and a status select). If a column has no cards, the '||' falls back to a 'Drop here' placeholder.
    return `<p class="small text-muted mb-2 d-none d-md-block">Drag cards between columns to change their status, or use the status menu on each card.</p>
    <div class="board" role="list">
      ${JT.STATUSES.map((s) => {
        const items = list.filter((a) => a.status === s);
        const m = JT.STATUS_META[s];
        return `<section class="board-col s-${m.tone}" data-drop-status="${s}" role="listitem" aria-label="${s} column, ${items.length} applications">
          <header class="board-col-head">${statusBadge(s)}<span class="chip-n">${items.length}</span></header>
          <div class="board-col-body">
            ${items.map((a) => `<article class="board-card" draggable="true" data-drag-id="${esc(a.id)}" data-flip="board-${esc(a.id)}">
              <div class="d-flex gap-2 align-items-center mb-1">${monogram(a.company, 'xs')}<a class="row-title text-truncate" href="#/app/${encodeURIComponent(a.id)}">${esc(a.company)}</a></div>
              <div class="row-sub mb-2">${esc(a.jobTitle)}</div>
              <div class="d-flex justify-content-between align-items-center gap-1 flex-wrap">${priorityTag(a.priority)}${followPill(a, today)}</div>
              <div class="mt-2">${statusSelect(a, 'board-status')}</div>
            </article>`).join('') || '<div class="board-empty">Drop here</div>'}
          </div></section>`;
      }).join('')}
    </div>`;
  }

  /**
   * Decides what to show in the results area of the Applications page.
   * @param {Object} ctx - context with apps, ui, settings and today.
   * @returns {string} HTML: empty state, 'no match' state, the board or the table.
   */
  function results(ctx) {
    // Destructure the needed context values.
    const { apps, ui, settings, today } = ctx;
    // No applications at all: show a first-time empty state with an Add button.
    if (!apps.length) {
      return emptyState({ icon: 'bi-inbox', title: 'No applications yet', text: 'Add your first application to start tracking its status and follow-ups.', action: '<button class="btn btn-primary" data-action="add-app"><i class="bi bi-plus-lg" aria-hidden="true"></i> Add application</button>' });
    }
    // True when the user has chosen the board layout.
    const boardMode = settings.listView === 'board';
    // On the board every column is a status, so the status filter is overridden to 'all' (spread copies the filters, then status is replaced); otherwise use the filters as they are.
    const filters = boardMode ? { ...ui.filters, status: 'all' } : ui.filters;
    // Filter the apps by the active filters, then sort them, using the helpers in filters.js.
    const list = JT.filters.sortApplications(JT.filters.filterApplications(apps, filters), settings.sort);
    // Applications exist but none match the filters...
    if (!list.length) {
      // ...show a 'no applications found' message with a Clear filters button.
      return emptyState({ icon: 'bi-search', title: 'No applications found', text: 'No applications match your search. Try another company name or change the filters.', action: '<button class="btn btn-outline-secondary" data-action="clear-filters">Clear filters</button>' });
    }
    // Choose the layout: board or table (ternary operator).
    return boardMode ? board(list, today) : applicationsTable(list, today);
  }

  /**
   * Text above the results, such as 'Showing 3 of 12 applications (filtered)'.
   * @param {Object} ctx - context with apps, ui and settings.
   * @returns {string} HTML string (contains <b>).
   */
  function resultsCount(ctx) {
    // Destructure context.
    const { apps, ui, settings } = ctx;
    // Same board/table rule as results(): ignore the status filter on the board.
    const filters = settings.listView === 'board' ? { ...ui.filters, status: 'all' } : ui.filters;
    // Count the applications that pass the filters.
    const n = JT.filters.filterApplications(apps, filters).length;
    // Return the sentence; '(filtered)' is added only when some filter is active.
    return `Showing <b>${n}</b> of ${apps.length} applications${JT.filters.hasActiveFilters(filters) ? ' (filtered)' : ''}`;
  }

  /* ---------- Application details ---------- */

  /**
   * Clickable stage stepper on the details page (Interested to Offer) plus Reject/Withdraw buttons.
   * @param {Object} app - application record.
   * @returns {string} HTML for an ordered list and an action row.
   * Why it exists: shows how far the application has progressed and lets the user move it by clicking a stage.
   */
  function stepper(app) {
    // Is the application closed (Rejected or Withdrawn)?
    const closed = JT.applications.isClosed(app);
    // Index of the current status within the pipeline list (-1 when closed, because closed statuses are not in PIPELINE).
    const currentIdx = JT.PIPELINE.indexOf(app.status);
    // Highest stage index the application ever reached: map each stage to its index if reached (else -1), then Math.max(...array) spreads the array into arguments and picks the largest.
    const reachedIdx = Math.max(...JT.PIPELINE.map((s, i) => (JT.applications.hasReached(app, s) ? i : -1)));
    // Return the stepper. Inside, JT.PIPELINE.map builds one step per stage: it starts as 'todo', becomes 'done' for stages before the current one (or up to the furthest reached stage when closed), and 'current' for the current stage. Each step is a button with data-action="set-status" so app.js can change the status, aria-current marks the active step, and the dot shows a check icon when done. Below it: either a banner explaining the application is closed, or Mark rejected / Withdraw buttons.
    return `<ol class="stepper ${closed ? 'is-closed' : ''}" aria-label="Application stage">
      ${JT.PIPELINE.map((s, i) => {
        const m = JT.STATUS_META[s];
        let cls = 'todo';
        if (!closed && i < currentIdx) cls = 'done';
        if (closed && i <= reachedIdx) cls = 'done';
        if (i === currentIdx) cls = 'current';
        return `<li class="step ${cls} s-${m.tone}"><button type="button" data-action="set-status" data-id="${esc(app.id)}" data-status="${s}" ${i === currentIdx ? 'aria-current="step"' : ''} aria-label="Set status to ${s}${cls === 'done' ? ' (passed)' : ''}">
          <span class="step-dot"><i class="bi ${cls === 'done' ? 'bi-check-lg' : m.icon}" aria-hidden="true"></i></span><span class="step-label">${s}</span></button></li>`;
      }).join('')}
    </ol>
    <div class="d-flex gap-2 flex-wrap mt-3 align-items-center">
      ${closed ? `<span class="closed-banner s-${JT.STATUS_META[app.status].tone}">${statusBadge(app.status)} <span>This application is closed. Pick any stage above to reopen it.</span></span>`
        : `<button class="btn btn-sm btn-outline-danger" data-action="set-status" data-id="${esc(app.id)}" data-status="Rejected"><i class="bi bi-x-octagon" aria-hidden="true"></i> Mark rejected</button>
           <button class="btn btn-sm btn-outline-secondary" data-action="set-status" data-id="${esc(app.id)}" data-status="Withdrawn"><i class="bi bi-box-arrow-left" aria-hidden="true"></i> Withdraw</button>`}
    </div>`;
  }

  /**
   * Chronological history of an application (newest first).
   * @param {Object} app - application record.
   * @returns {string} HTML for an ordered list.
   * Why it exists: combines creation, status changes, completed follow-ups and notes into one story.
   */
  function timeline(app) {
    // Array that collects timeline entries as plain objects: { at, icon, tone, text }.
    const items = [];
    // First entry: when the application was added.
    items.push({ at: app.createdAt, icon: 'bi-plus-circle', tone: 'primary', text: 'Application added to tracker' });
    // Add an entry for every status change; h is the history item and i its index.
    app.statusHistory.forEach((h, i) => {
      // Skip the very first entry when it is 'Interested' because 'Application added' already covers it (return inside forEach acts like continue).
      if (i === 0 && h.status === 'Interested') return;
      // Look up the icon and tone for that status.
      const m = JT.STATUS_META[h.status];
      // Push the entry; the first history item reads 'Started as ...', later ones 'Status changed to ...'.
      items.push({ at: h.at, icon: m.icon, tone: m.tone, text: i === 0 ? `Started as <b>${h.status}</b>` : `Status changed to <b>${h.status}</b>` });
    });
    // Add one entry per completed follow-up, with an optional italic note (the text is escaped with esc).
    app.followUpLog.forEach((f) => items.push({ at: f.completedAt, icon: 'bi-check2-circle', tone: 'offer', text: `Follow-up for ${esc(U.formatDate(f.date))} completed${f.note ? `: <i>${esc(f.note)}</i>` : ''}` }));
    // Add one entry per note ('Note added'; the note text itself is not exposed here).
    app.notesLog.forEach((n) => items.push({ at: n.at, icon: 'bi-journal-text', tone: 'interested', text: 'Note added' }));
    // Sort newest first: compare timestamp strings with localeCompare, swapping b and a to reverse the order.
    items.sort((a, b) => b.at.localeCompare(a.at));
    // Return the list: each item has a data-flip key, a coloured icon dot, the text and a <time> element whose datetime attribute is machine readable and whose content is a formatted date and time.
    return `<ol class="timeline">${items.map((it) => `<li class="tl-item" data-flip="tl-${esc(it.at)}-${it.icon}"><span class="tl-dot s-${it.tone}"><i class="bi ${it.icon}" aria-hidden="true"></i></span>
      <div><div class="tl-text">${it.text}</div><time class="tl-time" datetime="${esc(it.at)}">${esc(U.formatDateTime(it.at))}</time></div></li>`).join('')}</ol>`;
  }

  /**
   * Builds the whole application details page.
   * @param {Object} ctx - context with app (may be null/undefined) and today.
   * @returns {string} HTML for the page.
   */
  function details(ctx) {
    // Destructure the application and today's date from ctx.
    const { app, today } = ctx;
    // If the application was not found (deleted or a stale link)...
    if (!app) {
      // ...return a friendly 'Application not found' panel with a link back to the list.
      return `<div class="panel">${emptyState({ icon: 'bi-question-octagon', title: 'Application not found', text: 'This application no longer exists. It may have been deleted, or the link is out of date.', action: '<a class="btn btn-primary" href="#/applications">Back to applications</a>' })}</div>`;
    }
    // Follow-up state for this application (none, overdue, today, upcoming, completed, inactive).
    const st = FU().getFollowUpState(app, today);
    // Display metadata (label, icon, tone) for that state.
    const fm = FU().STATE_META[st];
    // Shortcut for the recruiter object.
    const r = app.recruiter;
    // Does the app have any recruiter details? (This local constant shadows nothing; it simply names the result.)
    const hasContact = JT.applications.hasContact(app);
    // Local helper that renders one label/value row of the details grid; if the value is empty it shows a muted 'Not added'.
    const field = (label, value, icon) => `<div class="kv"><dt><i class="bi ${icon}" aria-hidden="true"></i> ${label}</dt><dd>${value || '<span class="text-muted">Not added</span>'}</dd></div>`;

    // Return the page. Sections in order: breadcrumb navigation; a hero panel with avatar, job title, company, badges (status, priority, type, optional location, id) and buttons (optional job posting link opening in a new tab with rel="noopener noreferrer" for safety, Edit, Delete) plus the stepper; a left column with Job details (applied date, deadline and interview with relative days, salary, link, last updated), Notes (main notes with newlines converted to <br> after escaping, an add-note form, and a reversed list of notes with delete buttons) and History (the timeline); and a right column with the Follow-up card (schedule button when none, otherwise the date, status message, overdue alert, note and action buttons like complete, snooze, reschedule, clear, and a collapsible list of completed follow-ups) and the Recruiter contact card (name, mailto and tel links with copy buttons and Edit/Clear, or an Add contact prompt). Every user-supplied value is passed through esc().
    return `
    <nav aria-label="breadcrumb" class="mb-2"><ol class="breadcrumb small"><li class="breadcrumb-item"><a href="#/applications">Applications</a></li><li class="breadcrumb-item active" aria-current="page">${esc(app.company)}</li></ol></nav>
    <div class="panel detail-hero mb-3">
      <div class="d-flex gap-3 align-items-start flex-wrap">
        ${monogram(app.company, 'lg')}
        <div class="flex-grow-1 min-w-0">
          <h1 class="h3 mb-1">${esc(app.jobTitle)}</h1>
          <p class="mb-2 fs-5">${esc(app.company)}</p>
          <div class="d-flex gap-2 flex-wrap align-items-center">${statusBadge(app.status)}${priorityTag(app.priority)}
            <span class="tag"><i class="bi bi-briefcase" aria-hidden="true"></i>${esc(app.jobType)}</span>
            ${app.location ? `<span class="tag"><i class="bi bi-geo-alt" aria-hidden="true"></i>${esc(app.location)}</span>` : ''}
            <span class="tag tnum">${esc(app.id)}</span></div>
        </div>
        <div class="d-flex gap-2 flex-wrap">
          ${app.jobUrl ? `<a class="btn btn-outline-secondary" href="${esc(app.jobUrl)}" target="_blank" rel="noopener noreferrer"><i class="bi bi-box-arrow-up-right" aria-hidden="true"></i> Job posting</a>` : ''}
          <button class="btn btn-primary" data-action="edit-app" data-id="${esc(app.id)}"><i class="bi bi-pencil" aria-hidden="true"></i> Edit</button>
          <button class="btn btn-outline-danger" data-action="delete-app" data-id="${esc(app.id)}"><i class="bi bi-trash3" aria-hidden="true"></i> Delete</button>
        </div>
      </div>
      <h2 class="h5 mt-4 mb-3">Status</h2>
      ${stepper(app)}
    </div>

    <div class="row g-3">
      <div class="col-lg-8 d-flex flex-column gap-3">
        <section class="panel" aria-labelledby="jd-title">
          <div class="panel-head"><h2 class="panel-title" id="jd-title">Job details</h2></div>
          <dl class="kv-grid">
            ${field('Applied on', esc(U.formatDate(app.applicationDate)), 'bi-calendar-check')}
            ${field('Deadline', app.deadline ? `${esc(U.formatDate(app.deadline))} <span class="text-muted small">(${esc(U.relativeDays(app.deadline, today))})</span>` : '', 'bi-hourglass-split')}
            ${field('Interview', app.interviewDate ? `${esc(U.formatDate(app.interviewDate))} <span class="text-muted small">(${esc(U.relativeDays(app.interviewDate, today))})</span>` : '', 'bi-camera-video')}
            ${field('Salary / stipend', esc(app.salary), 'bi-cash-coin')}
            ${field('Job link', app.jobUrl ? `<a href="${esc(app.jobUrl)}" target="_blank" rel="noopener noreferrer" class="text-break">${esc(app.jobUrl)}</a>` : '', 'bi-link-45deg')}
            ${field('Last updated', esc(U.formatDateTime(app.updatedAt)), 'bi-arrow-repeat')}
          </dl>
        </section>

        <section class="panel" aria-labelledby="notes-title">
          <div class="panel-head"><h2 class="panel-title" id="notes-title">Notes</h2><span class="small text-muted">+${JT.game.XP_RULES.note} XP per note</span></div>
          ${app.notes ? `<p class="notes-main">${esc(app.notes).replace(/\n/g, '<br>')}</p>` : ''}
          <form class="note-form" data-form="note" data-id="${esc(app.id)}">
            <label for="note-input" class="visually-hidden">Add a timestamped note</label>
            <div class="input-group"><input id="note-input" name="note" class="form-control" maxlength="1000" placeholder="Add a timestamped note, for example interview prep or feedback" autocomplete="off">
            <button class="btn btn-outline-secondary" type="submit">Add note</button></div>
          </form>
          <ul class="note-list">
            ${[...app.notesLog].reverse().map((n) => `<li class="note-item" data-flip="note-${esc(n.id)}"><div class="flex-grow-1 min-w-0"><p class="mb-1">${esc(n.text)}</p><time class="tl-time" datetime="${esc(n.at)}">${esc(U.formatDateTime(n.at))}</time></div>
              <button class="btn btn-icon btn-sm" data-action="delete-note" data-id="${esc(app.id)}" data-note="${esc(n.id)}" aria-label="Delete note"><i class="bi bi-x-lg"></i></button></li>`).join('')
              || (app.notes ? '' : '<li class="text-muted small">No notes yet.</li>')}
          </ul>
        </section>

        <section class="panel" aria-labelledby="hist-title">
          <div class="panel-head"><h2 class="panel-title" id="hist-title">History</h2></div>
          ${timeline(app)}
        </section>
      </div>

      <aside class="col-lg-4 d-flex flex-column gap-3" aria-label="Follow-up and contact">
        <section class="panel fu-card fu-card-${st}" aria-labelledby="fu-title">
          <div class="panel-head"><h2 class="panel-title" id="fu-title">Follow-up</h2>${st !== 'none' ? `<span class="fu-pill fu-${fm.tone}"><i class="bi ${fm.icon}" aria-hidden="true"></i><span class="fu-label">${fm.label}</span></span>` : ''}</div>
          ${st === 'none' ? `<p class="text-muted small">No follow-up scheduled. Set a date so this application shows up when it needs attention.</p>
              <button class="btn btn-primary w-100" data-action="schedule-followup" data-id="${esc(app.id)}"><i class="bi bi-calendar-plus" aria-hidden="true"></i> Schedule follow-up</button>`
            : `<p class="fu-date">${esc(U.formatDate(app.followUpDate))}</p>
              <p class="small text-muted mb-2">${st === 'completed' ? 'Completed. Schedule another when you need to check in again.' : esc(U.relativeDays(app.followUpDate, today).replace(/^./, (c) => c.toUpperCase()))}</p>
              ${st === 'overdue' ? '<div class="alert alert-overdue small" role="alert"><i class="bi bi-exclamation-triangle-fill" aria-hidden="true"></i> This follow-up is overdue. Review the application and decide whether to contact the company or reschedule it.</div>' : ''}
              ${st === 'inactive' ? '<p class="small text-muted">This application is closed, so the follow-up is hidden from active lists.</p>' : ''}
              ${app.followUpNote ? `<p class="fu-note"><i class="bi bi-chat-left-text" aria-hidden="true"></i> ${esc(app.followUpNote)}</p>` : ''}
              <div class="d-grid gap-2">
                ${['overdue', 'today', 'upcoming'].includes(st) ? `<button class="btn btn-success" data-action="complete-followup" data-id="${esc(app.id)}"><i class="bi bi-check2-circle" aria-hidden="true"></i> Mark follow-up complete <span class="xp-hint">+${JT.game.XP_RULES.followup} XP</span></button>` : ''}
                <div class="d-flex gap-2">
                  <button class="btn btn-outline-secondary flex-fill" data-action="snooze" data-days="3" data-id="${esc(app.id)}">+3 days</button>
                  <button class="btn btn-outline-secondary flex-fill" data-action="snooze" data-days="7" data-id="${esc(app.id)}">+1 week</button>
                </div>
                <button class="btn btn-outline-primary" data-action="schedule-followup" data-id="${esc(app.id)}"><i class="bi bi-calendar2-week" aria-hidden="true"></i> ${st === 'completed' ? 'Schedule another' : 'Pick a date'}</button>
                <button class="btn btn-link btn-sm text-muted" data-action="clear-followup" data-id="${esc(app.id)}">Clear follow-up</button>
              </div>`}
          ${app.followUpLog.length ? `<details class="mt-3"><summary class="small">Completed follow-ups (${app.followUpLog.length})</summary><ul class="small list-unstyled mt-2 mb-0">${[...app.followUpLog].reverse().map((f) => `<li class="mb-1"><i class="bi bi-check2 text-success" aria-hidden="true"></i> ${esc(U.formatDate(f.date))}${f.note ? `: ${esc(f.note)}` : ''}</li>`).join('')}</ul></details>` : ''}
        </section>

        <section class="panel" aria-labelledby="ct-title">
          <div class="panel-head"><h2 class="panel-title" id="ct-title">Recruiter contact</h2></div>
          ${hasContact ? `<div class="contact-block">
              <div class="d-flex align-items-center gap-2 mb-2"><span class="mono-avatar t-1 sm" aria-hidden="true">${esc(U.initials(r.name || r.email))}</span><b>${esc(r.name || 'Unnamed contact')}</b></div>
              ${r.email ? `<div class="contact-line"><i class="bi bi-envelope" aria-hidden="true"></i><a href="mailto:${esc(r.email)}" class="text-break">${esc(r.email)}</a><button class="btn btn-icon btn-sm ms-auto" data-action="copy" data-text="${esc(r.email)}" aria-label="Copy email"><i class="bi bi-clipboard"></i></button></div>` : ''}
              ${r.phone ? `<div class="contact-line"><i class="bi bi-telephone" aria-hidden="true"></i><a href="tel:${esc(r.phone.replace(/[^\d+]/g, ''))}">${esc(r.phone)}</a><button class="btn btn-icon btn-sm ms-auto" data-action="copy" data-text="${esc(r.phone)}" aria-label="Copy phone number"><i class="bi bi-clipboard"></i></button></div>` : ''}
              <div class="d-flex gap-2 mt-3"><button class="btn btn-sm btn-outline-primary flex-fill" data-action="edit-app" data-id="${esc(app.id)}" data-focus="recruiterName"><i class="bi bi-pencil" aria-hidden="true"></i> Edit</button>
              <button class="btn btn-sm btn-outline-secondary flex-fill" data-action="clear-contact" data-id="${esc(app.id)}"><i class="bi bi-eraser" aria-hidden="true"></i> Clear</button></div></div>`
            : `<p class="text-muted small">No recruiter details yet. Many postings don’t list one, so add it when you find a contact.</p>
              <button class="btn btn-outline-primary w-100" data-action="edit-app" data-id="${esc(app.id)}" data-focus="recruiterName"><i class="bi bi-person-plus" aria-hidden="true"></i> Add contact</button>`}
        </section>
      </aside>
    </div>`;
  }

  /* ---------- Follow-ups ---------- */

  /**
   * Month calendar showing follow-ups as coloured dots.
   * @param {Object} ctx - context with apps, today, ui (calMonth, calSelected) and settings.
   * @returns {string} HTML for the calendar and the selected day's list.
   */
  function calendar(ctx) {
    // Destructure context.
    const { apps, today, ui, settings } = ctx;
    // The month being shown as 'YYYY-MM': the saved UI month, or this month (first 7 characters of today).
    const month = ui.calMonth || today.slice(0, 7);
    // Split 'YYYY-MM' on '-' and convert both parts to numbers (array destructuring: y = year, m = month).
    const [y, m] = month.split('-').map(Number);
    // Date object for the first day of that month (JavaScript months start at 0, hence m - 1).
    const first = new Date(y, m - 1, 1);
    // Number of days in the month: day 0 of the next month is the last day of this month.
    const daysInMonth = new Date(y, m, 0).getDate();
    // How many empty cells come before day 1, so weeks start on Monday (getDay() gives Sunday = 0, so shift by 6 and use modulo 7).
    const lead = (first.getDay() + 6) % 7;
    // Get follow-ups grouped by date, optionally including closed applications depending on the setting.
    const map = FU().getFollowUpsByDate(apps, today, { includeClosed: settings.showClosedFollowUps });
    // Array that collects the HTML of every grid cell.
    const cells = [];
    // Add empty padding cells for the days before the 1st (a for loop that runs 'lead' times).
    for (let i = 0; i < lead; i += 1) cells.push('<span class="cal-cell pad" aria-hidden="true"></span>');
    // Loop through each day of the month.
    for (let d = 1; d <= daysInMonth; d += 1) {
      // Build the ISO date 'YYYY-MM-DD'; padStart(2, '0') turns 5 into '05'.
      const iso = `${month}-${String(d).padStart(2, '0')}`;
      // Follow-ups on that date, or an empty array if none (|| gives a default).
      const items = map[iso] || [];
      // Unique follow-up states on that date: map to states, put them in a Set to remove duplicates, spread back into an array. Used to show one dot per state.
      const tones = [...new Set(items.map((x) => x.state))];
      // Add a day button: classes mark today, the selected day and days with items; data-action="cal-day" and data-date let app.js select it by event delegation; the aria-label reads the date and follow-up count for screen readers; the day number and coloured dots are inside.
      cells.push(`<button type="button" class="cal-cell ${iso === today ? 'is-today' : ''} ${ui.calSelected === iso ? 'is-selected' : ''} ${items.length ? 'has-items' : ''}" data-action="cal-day" data-date="${iso}" aria-label="${U.formatDate(iso)}${items.length ? `, ${items.length} follow-up${items.length > 1 ? 's' : ''}` : ''}" aria-pressed="${ui.calSelected === iso}">
        <span>${d}</span>${items.length ? `<span class="cal-dots">${tones.map((t) => `<i class="dot fu-${t}"></i>`).join('')}</span>` : ''}</button>`);
    }
    // Follow-ups on the selected day (or an empty list when no day is selected).
    const selItems = ui.calSelected ? (map[ui.calSelected] || []) : [];
    // Return the calendar: header with previous/next month buttons and the month name, a grid with weekday letters then all cells, a colour legend, and (only when a day is selected) a panel listing that day's follow-ups or a 'Nothing scheduled' message.
    return `<div class="cal">
      <div class="cal-head"><button class="btn btn-icon btn-sm" data-action="cal-prev" aria-label="Previous month"><i class="bi bi-chevron-left"></i></button>
        <b>${U.MONTHS[m - 1]} ${y}</b><button class="btn btn-icon btn-sm" data-action="cal-next" aria-label="Next month"><i class="bi bi-chevron-right"></i></button></div>
      <div class="cal-grid">${['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d) => `<span class="cal-dow" aria-hidden="true">${d}</span>`).join('')}${cells.join('')}</div>
      <div class="cal-legend small"><span><i class="dot fu-overdue"></i> Overdue</span><span><i class="dot fu-upcoming"></i> Upcoming</span><span><i class="dot fu-completed"></i> Done</span></div>
      ${ui.calSelected ? `<div class="cal-selected mt-3"><p class="eyebrow mb-2">${U.formatDate(ui.calSelected)}</p>${selItems.length ? `<ul class="list-unstyled mb-0">${selItems.map((x) => `<li class="mb-2"><a href="#/app/${encodeURIComponent(x.app.id)}" class="d-flex gap-2 align-items-center">${monogram(x.app.company, 'xs')}<span class="text-truncate">${esc(x.app.company)}</span><span class="ms-auto">${followPill(x.app, today)}</span></a></li>`).join('')}</ul>` : '<p class="small text-muted mb-0">Nothing scheduled on this day.</p>'}</div>` : ''}
    </div>`;
  }

  /**
   * Builds the Follow-ups page: overdue, upcoming and completed groups plus a calendar.
   * @param {Object} ctx - context with apps, today, settings (and ui for the calendar).
   * @returns {string} HTML for the page.
   */
  function followUpsPage(ctx) {
    // Destructure context.
    const { apps, today, settings } = ctx;
    // Options object telling follow-up helpers whether to include closed applications (from the settings toggle).
    const opts = { includeClosed: settings.showClosedFollowUps };
    // Overdue follow-ups.
    const overdue = FU().getOverdueFollowUps(apps, today, opts);
    // Due-today and upcoming follow-ups.
    const upcoming = FU().getUpcomingFollowUps(apps, today, opts);
    // Completed follow-ups, limited to the 12 most recent with slice(0, 12).
    const done = FU().getCompletedFollowUps(apps).slice(0, 12);
    // Local helper that renders one panel group: a title with a count badge (red when overdue and not empty), then either a list of followRow items or a muted empty message.
    const group = (title, icon, tone, list, emptyText) => `<section class="panel fu-group fu-group-${tone}" aria-label="${title}">
      <div class="panel-head"><h2 class="panel-title">${title} <span class="count-badge ${tone === 'overdue' && list.length ? 'danger' : ''}">${list.length}</span></h2></div>
      ${list.length ? `<ul class="fu-list">${list.map((a) => followRow(a, today)).join('')}</ul>` : `<p class="text-muted small mb-0">${emptyText}</p>`}
    </section>`;

    // Return the page: header with a 'Include rejected and withdrawn' switch (data-setting is handled in app.js; checked follows the setting); an empty-state panel when nothing is overdue or upcoming; the Overdue and Due today groups built by group(); a Completed panel with links and dates; and a side column with the calendar from calendar(ctx).
    return `
    <div class="page-head">
      <div><h1>Follow-ups</h1><p class="page-sub">Check-ins you have scheduled with companies and recruiters.</p></div>
      <div class="form-check form-switch m-0">
        <input class="form-check-input" type="checkbox" role="switch" id="show-closed" data-setting="showClosedFollowUps" ${settings.showClosedFollowUps ? 'checked' : ''}>
        <label class="form-check-label small" for="show-closed">Include rejected &amp; withdrawn</label>
      </div>
    </div>
    ${!overdue.length && !upcoming.length ? `<div class="panel mb-3">${emptyState({ icon: 'bi-check2-all', title: 'No follow-ups due', text: 'There are no upcoming or overdue follow-ups. Open an application to schedule one.', action: '<a class="btn btn-outline-primary" href="#/applications">Browse applications</a>' })}</div>` : ''}
    <div class="row g-3">
      <div class="col-lg-8 d-flex flex-column gap-3">
        ${group('Overdue', 'bi-exclamation-triangle', 'overdue', overdue, 'Nothing is overdue.')}
        ${group('Due today & upcoming', 'bi-calendar-event', 'upcoming', upcoming, 'No upcoming follow-ups scheduled.')}
        <section class="panel fu-group" aria-label="Completed">
          <div class="panel-head"><h2 class="panel-title">Completed <span class="count-badge">${FU().getCompletedFollowUps(apps).length}</span></h2></div>
          ${done.length ? `<ul class="done-list">${done.map((d) => `<li data-flip="done-${esc(d.app.id)}-${esc(d.completedAt)}"><i class="bi bi-check2-circle text-success" aria-hidden="true"></i>
            <a href="#/app/${encodeURIComponent(d.app.id)}" class="fw-medium">${esc(d.app.company)}</a><span class="text-muted small text-truncate">${esc(d.app.jobTitle)}${d.note ? ` · ${esc(d.note)}` : ''}</span>
            <span class="ms-auto small text-muted text-nowrap">Done ${esc(U.formatDate(U.localDateOf(d.completedAt), { short: true }))}</span></li>`).join('')}</ul>`
            : '<p class="text-muted small mb-0">Completed follow-ups will appear here.</p>'}
        </section>
      </div>
      <div class="col-lg-4"><section class="panel" aria-label="Follow-up calendar"><div class="panel-head"><h2 class="panel-title">Calendar</h2></div>${calendar(ctx)}</section></div>
    </div>`;
  }

  /* ---------- Contacts ---------- */

  /**
   * Builds the Contacts page listing every recruiter saved on applications.
   * @param {Object} ctx - context with apps and ui (contactQuery is the search text).
   * @returns {string} HTML for the page.
   */
  function contactsPage(ctx) {
    // Destructure context.
    const { apps, ui } = ctx;
    // All unique contacts across applications (analytics.js groups them and lists their applications).
    const all = JT.analytics.getContacts(apps);
    // Normalised search text: lowercase and trimmed.
    const q = ui.contactQuery.toLowerCase().trim();
    // If there is a search text, keep contacts whose name, email or company names contain it (case-insensitive substring match via includes); otherwise show all.
    const list = q ? all.filter((c) => `${c.name} ${c.email} ${c.apps.map((a) => a.company).join(' ')}`.toLowerCase().includes(q)) : all;
    // Return the page: header with a search input (value escaped; data-contact-search lets app.js listen to it), a help note, then one of three states chosen by chained ternaries: no contacts at all, no matches for the search, or a grid of contact cards (avatar from initials, name, application count with singular/plural, mailto/tel links with copy button, and tags linking to each application with its status badge). The tel: link strips everything except digits and + using a regular expression.
    return `
    <div class="page-head"><div><h1>Contacts</h1><p class="page-sub">Recruiters saved on your applications.</p></div>
      <div class="search-box" style="min-width:min(320px,100%)"><i class="bi bi-search" aria-hidden="true"></i><label class="visually-hidden" for="contact-search">Search contacts</label>
      <input id="contact-search" type="search" class="form-control" placeholder="Search name, email or company…" value="${esc(ui.contactQuery)}" data-contact-search autocomplete="off"></div></div>
    <p class="small text-muted">Contacts are stored on each application. To change one, edit the application it belongs to.</p>
    ${!all.length ? `<div class="panel">${emptyState({ icon: 'bi-person-lines-fill', title: 'No recruiter contacts yet', text: 'Add recruiter details to an application and they’ll show up here.' })}</div>`
      : !list.length ? `<div class="panel">${emptyState({ icon: 'bi-search', title: 'No contacts match', text: 'Try another name, email or company.' })}</div>`
      : `<div class="row g-3">${list.map((c) => `<div class="col-md-6 col-xl-4"><article class="panel contact-card h-100">
          <div class="d-flex align-items-center gap-2 mb-2"><span class="mono-avatar t-${U.hashIndex(c.key, 6)}" aria-hidden="true">${esc(U.initials(c.name || c.email))}</span><div class="min-w-0"><b class="d-block text-truncate">${esc(c.name || 'Unnamed contact')}</b><span class="small text-muted">${c.apps.length} application${c.apps.length > 1 ? 's' : ''}</span></div></div>
          ${c.email ? `<div class="contact-line"><i class="bi bi-envelope" aria-hidden="true"></i><a href="mailto:${esc(c.email)}" class="text-break">${esc(c.email)}</a><button class="btn btn-icon btn-sm ms-auto" data-action="copy" data-text="${esc(c.email)}" aria-label="Copy email ${esc(c.email)}"><i class="bi bi-clipboard"></i></button></div>` : ''}
          ${c.phone ? `<div class="contact-line"><i class="bi bi-telephone" aria-hidden="true"></i><a href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${esc(c.phone)}</a></div>` : ''}
          <div class="mt-2 d-flex flex-wrap gap-1">${c.apps.map((a) => `<a class="tag tag-link" href="#/app/${encodeURIComponent(a.id)}">${esc(a.company)} ${statusBadge(a.status, 'xs')}</a>`).join('')}</div>
        </article></div>`).join('')}</div>`}`;
  }

  /* ---------- Trophies ---------- */

  /**
   * Builds the Trophies page: rank, XP breakdown, achievements and XP log.
   * @param {Object} ctx - context with player and achievements.
   * @returns {string} HTML for the page.
   */
  function trophiesPage(ctx) {
    // Destructure context.
    const { player, achievements } = ctx;
    // How many achievements are unlocked.
    const unlocked = achievements.filter((a) => a.unlocked).length;
    // Shortcut for the XP breakdown by category.
    const b = player.breakdown;
    // Rows for the breakdown list: each is [label, xp value, icon].
    const rows = [
      ['Applications logged', b.applications, 'bi-plus-square'], ['Stage progress', b.progress, 'bi-signpost-split'],
      ['Follow-ups completed', b.followups, 'bi-check2-square'], ['Notes written', b.notes, 'bi-journal-text'], ['Daily quests', b.quests, 'bi-list-check'],
    ];
    // The 10 most recent XP events that actually earned XP (filter then slice).
    const recent = player.events.filter((e) => e.xp > 0).slice(0, 10);
    // Helper that turns an XP event into readable HTML: it builds an object with one template per event type and then picks the right one with [e.type] (a lookup-table idiom instead of if/else).
    const evText = (e) => ({
      created: `Logged <b>${esc(e.app.company)}</b>`,
      status: `<b>${esc(e.app.company)}</b> → ${esc(e.status)}`,
      followup: `Followed up with <b>${esc(e.app.company)}</b>`,
      note: `Note on <b>${esc(e.app.company)}</b>`,
    }[e.type]);
    // Shortcut for the XP rules (points per action), shown in the 'How XP works' text.
    const R = JT.game.XP_RULES;

    // Return the page: a rank card (level ring, rank, XP, bar and mini stats for streak, best streak, quests done, trophies); an XP breakdown list where each bar width is the percentage of total XP (guarded against division by zero); a collapsible 'How XP works' explanation using the rule values; the achievement grid sorted unlocked first then by progress; and the recent XP log (or a placeholder when empty).
    return `
    <div class="page-head"><div><h1>Trophies</h1><p class="page-sub">Your level, XP and achievements.</p></div></div>
    <div class="row g-3 mb-3">
      <div class="col-lg-5">
        <section class="panel h-100 player-card">
          <div class="d-flex gap-3 align-items-center mb-3">${levelRing(player, 108)}
            <div><p class="eyebrow mb-1">Current rank</p><h2 class="h4 mb-0">${esc(player.rank)}</h2><p class="text-muted mb-0">${player.xp.toLocaleString()} XP</p></div></div>
          ${xpBar(player)}
          <div class="mini-stats mt-3">
            <div><b>${player.streak.current}</b><span>Streak</span></div><div><b>${player.streak.best}</b><span>Best streak</span></div>
            <div><b>${player.questsCompleted}</b><span>Quests done</span></div><div><b>${unlocked}/${achievements.length}</b><span>Trophies</span></div>
          </div>
        </section>
      </div>
      <div class="col-lg-7">
        <section class="panel h-100">
          <div class="panel-head"><h2 class="panel-title">Where your XP comes from</h2></div>
          <ul class="xp-breakdown">${rows.map(([label, v, icon]) => `<li><i class="bi ${icon}" aria-hidden="true"></i><span>${label}</span>
            <span class="xpb-bar"><span style="width:${player.xp ? Math.round((v / player.xp) * 100) : 0}%"></span></span><b class="tnum">${v}</b></li>`).join('')}</ul>
          <details class="mt-2"><summary class="small">How XP works</summary>
            <ul class="small text-muted mt-2 mb-0">
              <li>Log an application: +${R.created} XP</li>
              <li>First time an application reaches a stage: Applied +${R.status.Applied}, Assessment +${R.status.Assessment}, Interview +${R.status.Interview}, Offer +${R.status.Offer}, Rejected +${R.status.Rejected}</li>
              <li>Complete a follow-up: +${R.followup} XP. Timestamped note: +${R.note} XP (max ${R.notesCapPerApp} per application)</li>
              <li>Each daily quest: +${R.quest} XP. Levels follow 50·L·(L−1) cumulative XP.</li>
              <li>XP is calculated from your records, so it always matches your real progress.</li>
            </ul></details>
        </section>
      </div>
    </div>
    <section class="panel mb-3" aria-labelledby="ach-title">
      <div class="panel-head"><h2 class="panel-title" id="ach-title">Achievements <span class="count-badge">${unlocked}/${achievements.length}</span></h2></div>
      <div class="ach-grid">${[...achievements].sort((a, b) => Number(b.unlocked) - Number(a.unlocked) || b.pct - a.pct).map((a) => achievementTile(a)).join('')}</div>
    </section>
    <section class="panel" aria-labelledby="log-title">
      <div class="panel-head"><h2 class="panel-title" id="log-title">XP log</h2></div>
      ${recent.length ? `<ul class="xp-log">${recent.map((e) => `<li><span class="mono small text-muted">${esc(U.timeAgo(e.at))}</span><span class="flex-grow-1 min-w-0 text-truncate">${evText(e)}</span><b class="tnum text-xp">+${e.xp}</b></li>`).join('')}</ul>` : '<p class="text-muted small mb-0">No XP earned yet.</p>'}
    </section>`;
  }

  /* ---------- Settings ---------- */

  /**
   * Builds the Settings page.
   * @param {Object} ctx - context with settings and apps.
   * @returns {string} HTML for the page.
   */
  function settingsPage(ctx) {
    // Destructure context.
    const { settings, apps } = ctx;
    // Size of saved data in kilobytes with one decimal: bytes from storage.js divided by 1024, formatted with toFixed(1).
    const kb = (JT.storage.usageBytes() / 1024).toFixed(1);
    // Local helper that renders a toggle switch row; 'key' is the setting name used for the id and data-setting attribute, and checked reflects the current value (settings[key] uses bracket notation).
    const sw = (key, label, hint) => `<div class="form-check form-switch setting-row">
      <input class="form-check-input" type="checkbox" role="switch" id="set-${key}" data-setting="${key}" ${settings[key] ? 'checked' : ''}>
      <label class="form-check-label" for="set-${key}"><b>${label}</b><span class="d-block small text-muted">${hint}</span></label></div>`;
    // Return the page: the account panel (from accountPanel), profile form with a display name input and three toggles (particle background, sound, reduce motion), a keyboard shortcuts table, a Your data panel (record count and size, export CSV/JSON, import with a hidden file input, danger zone for loading sample data or deleting all), and an About panel with honest limitations (localStorage only, no sync, preview sign-in).
    return `
    <div class="page-head"><div><h1>Settings</h1><p class="page-sub">Account, display preferences and your data.</p></div></div>
    <div class="row g-3">
      <div class="col-lg-6 d-flex flex-column gap-3">
        ${accountPanel()}
        <section class="panel" aria-labelledby="pf-title"><div class="panel-head"><h2 class="panel-title" id="pf-title">Profile &amp; display</h2></div>
          <form data-form="profile" class="mb-3"><label for="player-name" class="form-label">Display name</label>
            <div class="input-group"><input id="player-name" name="playerName" class="form-control" maxlength="40" value="${esc(settings.playerName)}"><button class="btn btn-outline-primary" type="submit">Save</button></div></form>
          ${sw('liveBg', 'Particle background', 'The 3D particle scene behind the app. It changes shape on each screen and reacts to clicks and XP')}
          ${sw('sound', 'Sound effects', 'Play a short tone for XP, level-ups and trophies')}
          ${sw('reduceMotion', 'Reduce motion', 'Turn off transitions and animations')}
        </section>
        <section class="panel" aria-labelledby="kb-title"><div class="panel-head"><h2 class="panel-title" id="kb-title">Keyboard shortcuts</h2></div>
          ${shortcutsTable()}</section>
      </div>
      <div class="col-lg-6 d-flex flex-column gap-3">
        <section class="panel" aria-labelledby="data-title"><div class="panel-head"><h2 class="panel-title" id="data-title">Your data</h2><span class="small text-muted">${apps.length} records · ${kb} KB</span></div>
          <p class="small text-muted">Everything is saved in this browser’s localStorage. Export a backup before clearing browser data.</p>
          <div class="d-flex flex-wrap gap-2 mb-3">
            <button class="btn btn-outline-primary" data-action="export-csv"><i class="bi bi-filetype-csv" aria-hidden="true"></i> Export CSV</button>
            <button class="btn btn-outline-primary" data-action="export-json"><i class="bi bi-filetype-json" aria-hidden="true"></i> Backup JSON</button>
            <button class="btn btn-outline-secondary" data-action="import"><i class="bi bi-upload" aria-hidden="true"></i> Import CSV / JSON</button>
            <input type="file" id="import-file" accept=".csv,.json,text/csv,application/json" class="d-none" aria-label="Choose a CSV or JSON file to import">
          </div>
          <div class="danger-zone"><p class="fw-medium mb-1">Replace or delete data</p><p class="small text-muted">These actions can't be undone from the tracker.</p>
            <div class="d-flex flex-wrap gap-2">
              <button class="btn btn-outline-warning" data-action="reset-demo"><i class="bi bi-arrow-counterclockwise" aria-hidden="true"></i> Load sample data</button>
              <button class="btn btn-outline-danger" data-action="clear-all"><i class="bi bi-trash3" aria-hidden="true"></i> Delete all applications</button></div></div>
        </section>
        <section class="panel" aria-labelledby="about-title"><div class="panel-head"><h2 class="panel-title" id="about-title">About JobTrack</h2></div>
          <p class="small">A personal job and internship application tracker (PRD PST_PD_044). It uses HTML, CSS, Bootstrap 5 and vanilla JavaScript, and has no tracking.</p>
          <ul class="small text-muted mb-0">
            <li>Records are stored only in this browser and don’t sync between devices.</li>
            <li>Clearing browser data removes saved applications, so export a backup first.</li>
            <li>Reminders are in-app indicators, not email or push notifications.</li>
            <li>Sign-in is a frontend preview until an authentication server is connected. There are no cloud backups.</li>
            <li>Demo companies, contacts and links are fictional sample data.</li>
          </ul></section>
      </div>
    </div>`;
  }

  /**
   * Account panel in Settings showing the signed-in user.
   * @returns {string} HTML, or '' when nobody is signed in.
   * Why it exists: shows who is signed in and a Sign out button, with a warning when running in preview mode.
   */
  function accountPanel() {
    // Get the current user from the auth module.
    const user = JT.auth.getUser();
    // No user: render nothing.
    if (!user) return '';
    // Preview mode is on when the app is not connected to a real production auth server.
    const preview = !JT.auth.isProduction();
    // Return the panel: avatar initials, name (or 'Signed in'), escaped email, a preview-mode tag and warning text shown only when in preview, and a Sign out button.
    return `<section class="panel" aria-labelledby="acct-title">
      <div class="panel-head"><h2 class="panel-title" id="acct-title">Account</h2>${preview ? '<span class="tag">Preview mode</span>' : ''}</div>
      <div class="account-row mb-3"><span class="user-btn" aria-hidden="true">${esc(U.initials(user.name || user.email))}</span>
        <div class="min-w-0"><b class="d-block text-truncate">${esc(user.name || 'Signed in')}</b><span class="small text-muted text-break">${esc(user.email)}</span></div></div>
      ${preview ? '<p class="small text-muted">No authentication server is connected yet. Your account is stored only in this browser and does not provide real security. Application data is not separated per account.</p>' : ''}
      <button class="btn btn-outline-secondary" data-action="sign-out"><i class="bi bi-box-arrow-right" aria-hidden="true"></i> Sign out</button>
    </section>`;
  }

  /**
   * Keyboard shortcuts reference table.
   * @returns {string} HTML for a table.
   * Why it exists: documents the shortcuts handled in app.js.
   */
  function shortcutsTable() {
    // List of shortcuts as [keys array, description] pairs (nested arrays).
    const rows = [
      [['Ctrl', 'K'], 'Command palette'], [['N'], 'Add application'], [['/'], 'Search applications'],
      [['G', 'D'], 'Go to dashboard'], [['G', 'A'], 'Go to applications'], [['G', 'F'], 'Go to follow-ups'],
      [['G', 'C'], 'Go to contacts'], [['G', 'T'], 'Go to trophies'], [['G', 'S'], 'Go to settings'],
      [['B'], 'Toggle list / board'], [['?'], 'Show shortcuts'], [['Ctrl', 'Enter'], 'Save the open form'],
    ];
    // Return a table: for each row, array destructuring splits [keys, label]; each key becomes a <kbd> element and keys are joined with spaces.
    return `<table class="table table-sm shortcuts mb-0"><tbody>${rows.map(([keys, label]) => `<tr><td class="text-nowrap">${keys.map((k) => `<kbd>${k}</kbd>`).join(' ')}</td><td>${label}</td></tr>`).join('')}</tbody></table>`;
  }

  /* ---------- HUD ---------- */

  /**
   * Compact heads-up display in the top bar: level, mini progress bar and streak.
   * @param {Object} player - player stats.
   * @returns {string} HTML spans.
   * Why it exists: shows progress on every screen; a visually-hidden sentence gives screen readers the full information.
   */
  function hud(player) {
    // Return the spans: level text, a progress bar sized by player.progress (hidden on small screens with d-none d-lg-flex), the streak flame with its count (class 'lit' when active today), and a screen-reader-only summary.
    return `<span class="hud-level" aria-hidden="true">Level ${player.level}</span>
      <span class="hud-mid d-none d-lg-flex" aria-hidden="true"><span class="hud-bar"><span style="width:${player.progress}%"></span></span></span>
      <span class="hud-streak ${player.streak.activeToday ? 'lit' : ''}" aria-hidden="true" title="Day streak"><i class="bi bi-fire"></i>${player.streak.current}</span>
      <span class="visually-hidden">Level ${player.level}, ${esc(player.rank)}, ${player.progress}% to next level, ${player.streak.current} day streak. Open trophies.</span>`;
  }

  // Export the public API on the shared JT namespace so app.js can call JT.views.dashboard(ctx) and friends. Small helpers like statCard and followRow stay private to this file.
  JT.views = {
    statusBadge, followPill, monogram, priorityTag, emptyState, levelRing, xpBar, achievementTile,
    dashboard, applicationsShell, results, resultsCount, details, followUpsPage, contactsPage, trophiesPage,
    settingsPage, shortcutsTable, hud,
  };
// End of the IIFE: it is invoked immediately with the shared JT object, creating an empty one if no earlier script did.
})(globalThis.JT = globalThis.JT || {});
