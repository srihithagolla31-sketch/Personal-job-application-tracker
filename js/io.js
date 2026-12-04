/**
 * io.js: CSV / JSON export and validated import (PRD §6.2).
 *
 * How it fits into the app:
 *  - Called by the settings/data screen in app.js when the user clicks
 *    Export CSV, Export JSON or Import. The UI reads the chosen file with a
 *    FileReader, hands the text to fromCSV/fromJSON here, then calls
 *    mergeImported and saves via JT.storage.
 *  - Calls JT.applications (toFormData to flatten records, normalizeAll to
 *    validate imported ones), JT.utils.uid (id generation) and JT.storage
 *    (for the data version number written into JSON exports).
 *
 * Key concepts:
 *  - CSV is plain text: one row per application, cells separated by commas,
 *    cells containing commas/quotes/newlines wrapped in double quotes.
 *  - CSV formula injection: a spreadsheet treats a cell that starts with =, +,
 *    - or @ as a formula, which an attacker could abuse. On export such cells
 *    get a leading apostrophe, and on import that apostrophe is removed.
 *  - Imports are never trusted: every record goes through normalizeAll.
 *  - Downloads are made in the browser with a Blob (an in-memory file) and a
 *    temporary object URL on a hidden link; no server is involved.
 */
// IIFE keeps helper names private; JT is the shared app namespace passed in at the bottom.
(function (JT) {
  // Strict mode makes common mistakes throw errors instead of failing silently.
  'use strict';

  // The CSV column order. It is also the header row, so exports and imports agree on column names.
  const CSV_FIELDS = [
    'id', 'company', 'jobTitle', 'jobType', 'location', 'priority', 'status', 'applicationDate', 'deadline',
    'interviewDate', 'jobUrl', 'salary', 'recruiterName', 'recruiterEmail', 'recruiterPhone', 'followUpDate',
    'followUpNote', 'followUpCompleted', 'notes', 'createdAt', 'updatedAt',
  ];

  // Regular expression: ^ anchors to the start of the text; the class matches = + - @ tab or carriage return, the characters spreadsheets treat as formula starters (- is escaped with a backslash).
  const FORMULA_START = /^[=+\-@\t\r]/;

  /** Quote a CSV cell and neutralise spreadsheet formula injection. */
  /**
   * Details for csvCell below.
   * @param {*} value any cell value (string, number, boolean, null or undefined).
   * @returns {string} text safe to place in a CSV row.
   */
  function csvCell(value) {
    // Turn null/undefined into an empty string and everything else into a string.
    let s = value === undefined || value === null ? '' : String(value);
    // If it starts with a formula character, prefix an apostrophe so Excel/Sheets show it as plain text.
    if (FORMULA_START.test(s)) s = `'${s}`;
    // Cells with a comma, quote or line break must be wrapped in quotes, with any inner quote doubled (CSV escape rule). Otherwise return as is.
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  /**
   * Converts the applications into one CSV string (header row + one row each).
   * @param {object[]} apps the application records to export.
   * @returns {string} CSV text with CRLF line endings.
   */
  function toCSV(apps) {
    // Map each application to one CSV line.
    const rows = apps.map((a) => {
      // Flatten the nested record (recruiter object and so on) into form fields, then add the fields that toFormData does not include.
      const flat = { ...JT.applications.toFormData(a), id: a.id, followUpCompleted: a.followUpCompleted, createdAt: a.createdAt, updatedAt: a.updatedAt };
      // Pick the fields in header order, escape each cell and join with commas.
      return CSV_FIELDS.map((f) => csvCell(flat[f])).join(',');
    });
    // Header line, then the rows, joined with CRLF as RFC 4180 specifies.
    return `${CSV_FIELDS.join(',')}\r\n${rows.join('\r\n')}`;
  }

  /** RFC-4180-ish parser: quoted cells, escaped quotes, newlines inside quotes. */
  /**
   * Details for parseCSV below: walks the text one character at a time as a small state machine.
   * @param {string} text the raw CSV file contents.
   * @returns {string[][]} rows of cells, with fully blank rows removed.
   */
  function parseCSV(text) {
    // Finished rows.
    const rows = [];
    // The row currently being built.
    let row = [];
    // The cell currently being built.
    let cell = '';
    // True while we are between an opening and closing double quote.
    let inQuotes = false;
    // Coerce to string and strip a leading byte-order mark (invisible character some editors add at the file start).
    const src = String(text).replace(/^﻿/, '');
    // Classic for loop so we can skip ahead (i += 1) when we consume two characters at once.
    for (let i = 0; i < src.length; i += 1) {
      // The character being examined.
      const ch = src[i];
      // Inside quotes, commas and newlines are ordinary text.
      if (inQuotes) {
        // Two quotes in a row mean one literal quote; add it and skip the second.
        if (ch === '"' && src[i + 1] === '"') { cell += '"'; i += 1; }
        // A single quote closes the quoted section.
        else if (ch === '"') inQuotes = false;
        // Any other character is part of the cell.
        else cell += ch;
      // Outside quotes, a quote opens a quoted section.
      } else if (ch === '"') inQuotes = true;
      // A comma ends the current cell.
      else if (ch === ',') { row.push(cell); cell = ''; }
      // A line break ends the current row (handles \n, \r and \r\n).
      else if (ch === '\n' || ch === '\r') {
        // For Windows \r\n, consume the \n too so it does not count as a second row break.
        if (ch === '\r' && src[i + 1] === '\n') i += 1;
        // Finish the cell and row, store the row and reset for the next one.
        row.push(cell); rows.push(row); row = []; cell = '';
      // Normal character: append to the current cell.
      } else cell += ch;
    }
    // The file may not end with a newline, so flush the last cell/row if anything is pending.
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    // Drop rows where every cell is empty or whitespace (for example trailing blank lines).
    return rows.filter((r) => r.some((c) => c.trim() !== ''));
  }

  // Reverses the export-time apostrophe: only remove a leading ' when it is followed by a formula character, so genuine apostrophes (like 'Tis) stay.
  const unescapeFormula = (s) => (/^'[=+\-@]/.test(s) ? s.slice(1) : s);

  /**
   * Parses CSV text into validated application records.
   * @param {string} text the CSV file contents.
   * @returns {{records: object[], invalid: number}} normalised records and a count of rejected rows.
   * @throws {Error} with a user-friendly message if the file is empty or lacks required columns.
   */
  function fromCSV(text) {
    // Split the text into rows of cells.
    const rows = parseCSV(text);
    // Need a header plus at least one data row.
    if (rows.length < 2) throw new Error('That CSV file has no application rows.');
    // The first row is the header; trim each name so stray spaces do not break matching.
    const header = rows[0].map((h) => h.trim());
    // Find which mandatory columns are absent.
    const missing = ['company', 'jobTitle', 'applicationDate', 'status'].filter((h) => !header.includes(h));
    // Stop with a clear message listing what is missing.
    if (missing.length) throw new Error(`The CSV is missing required columns: ${missing.join(', ')}.`);
    // Convert every data row (everything after the header) into a plain object.
    const raw = rows.slice(1).map((r) => {
      // Object keyed by column name.
      const obj = {};
      // For each column name pick the cell at the same position, defaulting to '' if the row is short, then trim and un-escape formulas.
      header.forEach((h, i) => { obj[h] = unescapeFormula((r[i] || '').trim()); });
      // CSV has only text, so convert the 'true' string back into a real boolean.
      obj.followUpCompleted = obj.followUpCompleted === 'true';
      // Rows without an id (for example from a hand-made file) get a new unique APP id.
      if (!obj.id) obj.id = JT.utils.uid('APP');
      // Return the row object for the new array.
      return obj;
    });
    // Validate and clean every record; invalid rows are dropped and counted.
    return JT.applications.normalizeAll(raw);
  }

  /**
   * Serialises the applications to a pretty-printed JSON backup string.
   * @param {object[]} apps the records to export.
   * @returns {string} JSON text including app name, data version and export time.
   */
  function toJSON(apps) {
    // The wrapper object lets future versions recognise and migrate old files; toISOString gives a standard UTC timestamp; (null, 2) indents by two spaces for readability.
    return JSON.stringify({ app: 'JobTrack', version: JT.storage.DATA_VERSION, exportedAt: new Date().toISOString(), applications: apps }, null, 2);
  }

  /**
   * Parses a JSON backup (either the wrapped export or a bare array) into validated records.
   * @param {string} text the JSON file contents.
   * @returns {{records: object[], invalid: number}} normalised records and rejected count.
   * @throws {Error} with a friendly message for invalid JSON or a missing applications list.
   */
  function fromJSON(text) {
    // Holds the decoded value.
    let parsed;
    // JSON.parse throws on bad text, so convert that into a readable error message.
    try { parsed = JSON.parse(text); } catch (_) { throw new Error('That file is not valid JSON.'); }
    // Accept a bare array, or an object with an applications array; otherwise null. Nested ternary, left to right.
    const list = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.applications) ? parsed.applications : null;
    // Nothing usable found.
    if (!list) throw new Error('No applications were found in that JSON file.');
    // Validate each record before it can reach the app.
    return JT.applications.normalizeAll(list);
  }

  /**
   * Merges imported records into the current list by id. CSV rows don't
   * carry history, so existing history/logs are kept for matching ids.
   * @param {object[]} current the applications already in the app.
   * @param {object[]} imported the validated records from the file.
   * @param {{keepHistory?: boolean}} [options] keepHistory=true for CSV imports to preserve logs.
   * @returns {{apps: object[], added: number, updated: number}} the merged list plus counts for the summary message.
   */
  function mergeImported(current, imported, { keepHistory = false } = {}) {
    // Map keyed by id for fast lookup; built from [id, record] pairs.
    const byId = new Map(current.map((a) => [a.id, a]));
    // Counter of brand new records.
    let added = 0;
    // Counter of records that replaced an existing one.
    let updated = 0;
    // Process each imported record.
    imported.forEach((rec) => {
      // Look for a record with the same id already in the app.
      const existing = byId.get(rec.id);
      // Not found: it is new, so add it and move on.
      if (!existing) { byId.set(rec.id, rec); added += 1; return; }
      // Found: this import updates an existing record.
      updated += 1;
      // JSON imports carry full history, so the imported record simply replaces the old one.
      if (!keepHistory) { byId.set(rec.id, rec); return; }
      // CSV import: if the status did not change keep the old history; otherwise append the new status with a timestamp.
      const history = existing.status === rec.status
        ? existing.statusHistory
        : [...existing.statusHistory, { status: rec.status, at: new Date().toISOString() }];
      // Store the imported fields but keep the history, logs and creation time from the existing record.
      byId.set(rec.id, {
        ...rec,
        statusHistory: history,
        followUpLog: existing.followUpLog,
        notesLog: existing.notesLog,
        createdAt: existing.createdAt,
      });
    });
    // Spread the Map's values back into a plain array and return it with the counts.
    return { apps: [...byId.values()], added, updated };
  }

  /**
   * Triggers a browser file download of the given text.
   * @param {string} filename suggested file name.
   * @param {string} content the file contents.
   * @param {string} mime the MIME type, for example 'text/csv'.
   * @returns {void}
   * Why: browsers cannot save files directly, so we wrap the text in a Blob and click a temporary link.
   */
  function download(filename, content, mime) {
    // A Blob is an in-memory file-like object holding the content.
    const blob = new Blob([content], { type: mime });
    // Create a temporary blob: URL pointing at the Blob.
    const url = URL.createObjectURL(blob);
    // Create an invisible link element.
    const a = document.createElement('a');
    // Point the link at the Blob URL.
    a.href = url;
    // The download attribute makes the browser save instead of navigate, using this file name.
    a.download = filename;
    // Some browsers (Firefox) require the link to be in the document for the click to work.
    document.body.appendChild(a);
    // Programmatically click it to start the download.
    a.click();
    // Remove the link again so no clutter is left in the page.
    a.remove();
    // Release the Blob URL after a second so memory is freed once the download has started.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Expose the public functions on the shared JT namespace.
  JT.io = { CSV_FIELDS, toCSV, parseCSV, fromCSV, toJSON, fromJSON, mergeImported, download };
// Invoke the IIFE, creating the JT namespace if no earlier script already did.
})(globalThis.JT = globalThis.JT || {});
