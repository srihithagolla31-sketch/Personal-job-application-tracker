/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * How these tests work: Node's built-in test runner (node:test) plus the strict
 * assert module; 'npm test' runs 'node --test'. No dependencies are installed.
 *
 * How browser code is tested in Node: the app's scripts are plain browser files
 * that attach themselves to a shared global object, JT (each is an IIFE that
 * writes to globalThis.JT). In Node we just require() them in dependency order;
 * running them fills globalThis.JT, and we pull the modules out of it. These are
 * 'pure logic' modules (no DOM), so no browser is needed. Time is controlled by
 * passing fixed TODAY / NOW values instead of reading the real clock, which keeps
 * tests repeatable on any day.
 *
 * What is covered: creating, validating, updating, filtering and sorting
 * applications; follow-up states; date helpers; dashboard statistics; repairing
 * bad stored data; CSV export/import; and the XP / level / streak / achievement
 * rules. The TC-xx labels refer to test cases in the project's requirements
 * document (PRD).
 */
/**
 * Unit tests for the pure logic modules. Run with:  npm test
 * (uses Node's built-in test runner, no dependencies).
 * Test IDs map to PRD §17.3 where applicable.
 */
// node:test provides test(name, fn), which registers one test case.
const test = require('node:test');
// Strict assert module: equal uses ===, deepEqual compares structure, throws checks an error is raised, match checks a string against a regex.
const assert = require('node:assert/strict');

// Load every logic module in dependency order. require() runs each file, whose IIFE adds itself to globalThis.JT. The template literal builds '../js/<name>.js'; forEach runs for the side effects.
['utils', 'applications', 'form-validation', 'follow-ups', 'filters', 'analytics', 'game', 'io'].forEach((m) => require(`../js/${m}.js`));
// The shared JT namespace the modules filled in.
const JT = globalThis.JT;
// Destructuring: pick each module off JT and give it a short alias, e.g. utils becomes U, applications becomes A, validation becomes VAL.
const { utils: U, applications: A, followUps: FU, filters: F, analytics: AN, game: G, io: IO, validation: VAL } = JT;

// A fixed 'today' as an ISO date string so results never depend on the real date.
const TODAY = '2026-11-16';
// The same moment as a Date object. Month 10 means November because JavaScript months start at 0.
const NOW = new Date(2026, 10, 16, 12, 0, 0);
// Test data factory: returns a minimal valid application form; 'over' lets each test override fields (object spread, later keys win).
const valid = (over = {}) => ({ company: 'Acme', jobTitle: 'Intern', applicationDate: '2026-11-10', status: 'Applied', ...over });

// TC-01: creating an application from valid form data.
test('TC-01 add a valid application', () => {
  // Create a record, with recruiter details, using the fixed NOW.
  const rec = A.createApplication(valid({ recruiterName: 'Jane', recruiterEmail: 'jane@example.com' }), NOW);
  // The id should start with 'APP-' (assert.match checks against the regex).
  assert.match(rec.id, /^APP-/);
  // The company is saved.
  assert.equal(rec.company, 'Acme');
  // Status is kept.
  assert.equal(rec.status, 'Applied');
  // Recruiter fields are grouped into one object, with the phone defaulting to empty.
  assert.deepEqual(rec.recruiter, { name: 'Jane', email: 'jane@example.com', phone: '' });
  // A status history with one entry is started.
  assert.equal(rec.statusHistory.length, 1);
  // No follow-up has been completed yet.
  assert.equal(rec.followUpCompleted, false);
});

// TC-02: required fields.
test('TC-02 submitting without a company name is rejected', () => {
  // A blank (spaces only) company must make createApplication throw an error mentioning 'company name'.
  assert.throws(() => A.createApplication(valid({ company: '   ' })), /company name/);
  // The validator should flag all three empty required fields.
  const errors = VAL.validateApplication(valid({ company: '', jobTitle: '', applicationDate: '' }), TODAY);
  // Compare the sorted list of invalid field names.
  assert.deepEqual(Object.keys(errors).sort(), ['applicationDate', 'company', 'jobTitle']);
});

// Validation of bad URL, email, phone and impossible dates.
test('validation catches bad URL, email, phone and impossible dates', () => {
  // Feed several bad values at once, including a javascript: URL (unsafe) and 30 February (does not exist).
  const e = VAL.validateApplication(valid({ jobUrl: 'javascript:alert(1)', recruiterEmail: 'nope', recruiterPhone: '12', deadline: '2026-02-30' }), TODAY);
  // Each bad field must have an error message.
  assert.ok(e.jobUrl && e.recruiterEmail && e.recruiterPhone && e.deadline);
  // A follow-up date earlier than the application date is rejected.
  assert.ok(VAL.validateApplication(valid({ followUpDate: '2026-11-01' }), TODAY).followUpDate, 'follow-up before applied date');
  // Valid URL and phone produce no errors at all.
  assert.deepEqual(VAL.validateApplication(valid({ jobUrl: 'https://example.com/j/1', recruiterPhone: '+91 98450 00000' }), TODAY), {});
});

// TC-03: changing the status records history.
test('TC-03 status change Applied → Interview is saved with history', () => {
  // Create an Applied record.
  const rec = A.createApplication(valid(), NOW);
  // Update its status to Interview on a later date; the result is a new list and [next] takes its first item.
  const [next] = A.updateApplicationStatus([rec], rec.id, 'Interview', new Date(2026, 10, 17));
  // Status is updated.
  assert.equal(next.status, 'Interview');
  // History shows both statuses in order (map extracts each status).
  assert.deepEqual(next.statusHistory.map((h) => h.status), ['Applied', 'Interview']);
  // An unknown status ('Hired') must be rejected.
  assert.throws(() => A.updateApplicationStatus([rec], rec.id, 'Hired'), /Invalid application status/);
});

// Editing keeps the id and resets follow-up completion when the date changes.
test('edit keeps id, records status change, and resets completion when follow-up date changes', () => {
  // Start with a list holding one record that has a follow-up date ('let' because it is reassigned).
  let apps = [A.createApplication(valid({ followUpDate: '2026-11-12' }), NOW)];
  // Remember its id.
  const id = apps[0].id;
  // Mark the follow-up complete.
  apps = FU.completeFollowUp(apps, id, NOW);
  // It is complete.
  assert.equal(apps[0].followUpCompleted, true);
  // Edit: convert the record back to form data, change the date and status, and save.
  apps = A.updateApplication(apps, id, { ...A.toFormData(apps[0]), followUpDate: '2026-11-20', status: 'Assessment' }, NOW);
  // The id is unchanged.
  assert.equal(apps[0].id, id);
  // A new follow-up date means it is not complete any more.
  assert.equal(apps[0].followUpCompleted, false);
  // The last status-history entry is the new status ('at(-1)' means last item).
  assert.equal(apps[0].statusHistory.at(-1).status, 'Assessment');
});

// TC-04 / TC-05: search and status filter.
test('TC-04 / TC-05 search and status filter', () => {
  // Two sample applications.
  const apps = [
    // One is called Nova Systems with status Offer.
    A.createApplication(valid({ company: 'Nova Systems', jobTitle: 'Frontend Intern', status: 'Offer' })),
    // The other is Acme with a named recruiter.
    A.createApplication(valid({ company: 'Acme', jobTitle: 'Data Analyst', recruiterName: 'Meera Iyer' })),
  ];
  // Search is case-insensitive and matches company names.
  assert.deepEqual(F.filterApplications(apps, { query: 'nova' }).map((a) => a.company), ['Nova Systems']);
  // Search also matches the recruiter name.
  assert.deepEqual(F.filterApplications(apps, { query: 'meera' }).map((a) => a.company), ['Acme']);
  // Status filter returns only matching records.
  assert.deepEqual(F.filterApplications(apps, { status: 'Offer' }).map((a) => a.company), ['Nova Systems']);
  // A search with no matches returns an empty list (TC-11).
  assert.equal(F.filterApplications(apps, { query: 'zzz' }).length, 0); // TC-11
});

// Filters sanitised from a messy object (such as one read from the URL).
test('sanitizeFilters keeps valid filters and drops invalid ones', () => {
  // 'jobType: Pirate' is not a real option; the function returns the cleaned filters and a list of invalid keys.
  const { filters, invalid } = F.sanitizeFilters({ status: 'Offer', jobType: 'Pirate', priority: 'High' });
  // A valid status is kept.
  assert.equal(filters.status, 'Offer');
  // An invalid job type falls back to 'all'.
  assert.equal(filters.jobType, 'all');
  // A valid priority is kept.
  assert.equal(filters.priority, 'High');
  // The invalid key is reported.
  assert.deepEqual(invalid, ['jobType']);
});

// Sorting by follow-up date.
test('sort by follow-up date puts unscheduled last', () => {
  // Three records; one has no follow-up date.
  const apps = [
    // No date.
    A.createApplication(valid({ company: 'B', followUpDate: '' })),
    // Latest date.
    A.createApplication(valid({ company: 'A', followUpDate: '2026-11-20' })),
    // Earliest date.
    A.createApplication(valid({ company: 'C', followUpDate: '2026-11-18' })),
  ];
  // Sorted by follow-up date: earliest first, unscheduled last.
  assert.deepEqual(F.sortApplications(apps, 'followup').map((a) => a.company), ['C', 'A', 'B']);
  // Sorted alphabetically by company.
  assert.deepEqual(F.sortApplications(apps, 'company').map((a) => a.company), ['A', 'B', 'C']);
});

// TC-06 / TC-07 / TC-08: follow-up states.
test('TC-06 / TC-07 / TC-08 follow-up states', () => {
  // Follow-up in the past.
  const past = A.createApplication(valid({ followUpDate: '2026-11-14' }));
  // Follow-up today.
  const due = A.createApplication(valid({ followUpDate: TODAY }));
  // Follow-up in the future.
  const future = A.createApplication(valid({ followUpDate: '2026-11-25' }));
  // Past follow-up, but the application is already closed (Rejected).
  const closed = A.createApplication(valid({ followUpDate: '2026-11-14', status: 'Rejected' }));
  // List of all four.
  const apps = [past, due, future, closed];
  // A past date is 'overdue'.
  assert.equal(FU.getFollowUpState(past, TODAY), 'overdue');
  // Today's date is 'today'.
  assert.equal(FU.getFollowUpState(due, TODAY), 'today');
  // A future date is 'upcoming'.
  assert.equal(FU.getFollowUpState(future, TODAY), 'upcoming');
  // A closed application is 'inactive'.
  assert.equal(FU.getFollowUpState(closed, TODAY), 'inactive');
  // Only the open, overdue one is listed.
  assert.deepEqual(FU.getOverdueFollowUps(apps, TODAY).map((a) => a.id), [past.id]);
  // Upcoming list includes today and the future one, in order.
  assert.deepEqual(FU.getUpcomingFollowUps(apps, TODAY).map((a) => a.id), [due.id, future.id]);
  // With includeClosed, the closed overdue one appears too.
  assert.equal(FU.getOverdueFollowUps(apps, TODAY, { includeClosed: true }).length, 2);

  // Completing the overdue follow-up...
  const done = FU.completeFollowUp(apps, past.id, NOW);
  // ...leaves no overdue items...
  assert.equal(FU.getOverdueFollowUps(done, TODAY).length, 0);
  // ...and adds one to the completed list.
  assert.equal(FU.getCompletedFollowUps(done).length, 1);
  // Completing it twice must throw 'already complete'.
  assert.throws(() => FU.completeFollowUp(done, past.id, NOW), /already complete/);

  // Scheduling a new follow-up date after completion...
  const again = FU.scheduleFollowUp(done, past.id, '2026-11-30', 'second ping', NOW);
  // ...makes it 'upcoming' again.
  assert.equal(FU.getFollowUpState(again.find((a) => a.id === past.id), TODAY), 'upcoming');
});

// Date helpers must be calendar-safe.
test('date helpers are calendar-safe across month ends and DST', () => {
  // Adding a day at the end of January gives 1 February.
  assert.equal(U.addDays('2026-01-31', 1), '2026-02-01');
  // Leap year: 28 Feb 2028 plus one day is 29 Feb.
  assert.equal(U.addDays('2028-02-28', 1), '2028-02-29');
  // Day difference across a normal range.
  assert.equal(U.diffDays('2026-03-07', '2026-03-09'), 2);
  // Difference across a month end (and DST in some regions) is still exactly 2.
  assert.equal(U.diffDays('2026-10-31', '2026-11-02'), 2);
  // 29 Feb 2026 does not exist because 2026 is not a leap year.
  assert.equal(U.isValidISODate('2026-02-29'), false);
  // Relative text for the day before today.
  assert.equal(U.relativeDays('2026-11-15', TODAY), 'yesterday');
});

// TC-10: deleting a record updates the statistics.
test('TC-10 delete removes the record and stats update', () => {
  // Two records: Interview and Offer.
  const a = A.createApplication(valid({ status: 'Interview' }));
  // The second one.
  const b = A.createApplication(valid({ status: 'Offer' }));
  // Stats count two.
  assert.equal(AN.getApplicationStats([a, b], TODAY).total, 2);
  // Delete the first.
  const left = A.deleteApplication([a, b], a.id);
  // Recompute stats.
  const stats = AN.getApplicationStats(left, TODAY);
  // One remains.
  assert.equal(stats.total, 1);
  // No interviews any more.
  assert.equal(stats.interviews, 0);
  // The offer remains.
  assert.equal(stats.offers, 1);
});

// Dashboard statistics must agree with the records.
test('dashboard stats match the underlying records', () => {
  // Built-in demo data.
  const apps = A.buildSampleApplications(NOW);
  // Compute stats for the fixed date.
  const s = AN.getApplicationStats(apps, TODAY);
  // Total equals the record count.
  assert.equal(s.total, apps.length);
  // The per-status counts add up to the total (reduce sums them).
  assert.equal(Object.values(s.byStatus).reduce((x, y) => x + y, 0), apps.length);
  // Overdue count matches the follow-up module's own result.
  assert.equal(s.overdue, FU.getOverdueFollowUps(apps, TODAY).length);
  // Demo data should include at least one overdue and one upcoming follow-up.
  assert.ok(s.overdue >= 1 && s.upcoming >= 1, 'demo data shows overdue and upcoming follow-ups');
});

// Malformed stored data (for example from localStorage) must be repaired or rejected, never crash the app.
test('normalizeRecord repairs or rejects malformed stored data', () => {
  // Feed a mixed list: a legacy record, blank company, bad status, non-objects and a duplicate id.
  const { records, invalid } = A.normalizeAll([
    // Legacy flat recruiter field and a garbage date: should be repaired.
    { id: 'X1', company: 'Ok', jobTitle: 'Dev', applicationDate: '2026-10-01', status: 'Applied', recruiterName: 'Legacy Flat', followUpDate: 'garbage' },
    // Missing company: rejected.
    { id: 'X2', company: '', jobTitle: 'Dev', applicationDate: '2026-10-01', status: 'Applied' },
    // Unknown status: rejected.
    { id: 'X3', company: 'Bad status', jobTitle: 'Dev', applicationDate: '2026-10-01', status: 'Hired' },
    // A string is not a record: rejected.
    'not an object',
    // null is not a record: rejected.
    null,
    // Same id as the first: kept but given a new id.
    { id: 'X1', company: 'Dup id', jobTitle: 'Dev', applicationDate: '2026-10-01', status: 'Offer' },
  ]);
  // Two records survive.
  assert.equal(records.length, 2);
  // Four were invalid.
  assert.equal(invalid, 4);
  // Legacy recruiter name moved into the recruiter object.
  assert.equal(records[0].recruiter.name, 'Legacy Flat');
  // Garbage follow-up date cleared.
  assert.equal(records[0].followUpDate, '');
  // The duplicate got a new id.
  assert.notEqual(records[1].id, 'X1', 'duplicate id is reassigned');
});

// CSV export then import must round-trip and neutralise spreadsheet formulas.
test('CSV export → import round-trips and neutralises formulas', () => {
  // One record with a comma, a newline and quotes in text, and a title that starts with '=' (formula injection risk).
  const apps = [A.createApplication(valid({ company: 'Comma, Inc', notes: 'Line 1\nLine "2"', jobTitle: '=HYPERLINK("x")' }))];
  // Export to CSV text.
  const csv = IO.toCSV(apps);
  // The leading '=' is escaped with an apostrophe.
  assert.ok(csv.includes("'=HYPERLINK"), 'formula is escaped');
  // Import the CSV text back.
  const { records, invalid } = IO.fromCSV(csv);
  // Nothing invalid.
  assert.equal(invalid, 0);
  // Commas inside text survive.
  assert.equal(records[0].company, 'Comma, Inc');
  // Newlines and quotes survive.
  assert.equal(records[0].notes, 'Line 1\nLine "2"');
  // The formula text is restored on import.
  assert.equal(records[0].jobTitle, '=HYPERLINK("x")');
  // A CSV without required columns must be rejected.
  assert.throws(() => IO.fromCSV('foo,bar\n1,2'), /missing required columns/);
});

// XP (points) is derived from data, so toggling status cannot farm points.
test('XP is derived and status XP cannot be farmed by toggling', () => {
  // One Applied record.
  let apps = [A.createApplication(valid({ status: 'Applied' }), NOW)];
  // Baseline progress points.
  const base = G.getPlayer(apps, TODAY).breakdown.progress;
  // Its id.
  const id = apps[0].id;
  // Move to Interview.
  apps = A.updateApplicationStatus(apps, id, 'Interview', NOW);
  // Progress after the change.
  const afterInterview = G.getPlayer(apps, TODAY).breakdown.progress;
  // Gain equals the Interview XP rule.
  assert.equal(afterInterview - base, G.XP_RULES.status.Interview);
  // Move back to Applied...
  apps = A.updateApplicationStatus(apps, id, 'Applied', NOW);
  // ...and to Interview again.
  apps = A.updateApplicationStatus(apps, id, 'Interview', NOW);
  // Points are unchanged, so no extra XP.
  assert.equal(G.getPlayer(apps, TODAY).breakdown.progress, afterInterview);
});

// Level thresholds and streaks.
test('levels and streaks', () => {
  // 0 XP is level 1.
  assert.equal(G.levelFromXp(0), 1);
  // 99 XP is still level 1.
  assert.equal(G.levelFromXp(99), 1);
  // 100 XP reaches level 2.
  assert.equal(G.levelFromXp(100), 2);
  // 300 XP reaches level 3.
  assert.equal(G.levelFromXp(300), 3);
  // 599 XP is still level 3.
  assert.equal(G.levelFromXp(599), 3);
  // Level 4 starts at 600 XP.
  assert.equal(G.xpForLevel(4), 600);
  // Three consecutive days ending yesterday, plus an old day.
  const s = G.computeStreaks(['2026-11-13', '2026-11-14', '2026-11-15', '2026-11-01'], TODAY);
  // The streak is 3 because it stays alive until today ends.
  assert.equal(s.current, 3, 'streak stays alive until today ends');
  // No activity today yet.
  assert.equal(s.activeToday, false);
  // A last activity 4 days ago has broken the streak.
  assert.equal(G.computeStreaks(['2026-11-12'], TODAY).current, 0);
});

// Achievements, once earned, stay unlocked.
test('achievements stay unlocked once earned', () => {
  // A player with no data.
  const player = G.getPlayer([], TODAY);
  // Pass an existing unlock record for 'first_step'.
  const list = G.evaluateAchievements([], player, { first_step: '2026-11-01T00:00:00.000Z' }, TODAY);
  // That one is unlocked.
  assert.equal(list.find((a) => a.id === 'first_step').unlocked, true);
  // A different one is still locked.
  assert.equal(list.find((a) => a.id === 'momentum').unlocked, false);
});
