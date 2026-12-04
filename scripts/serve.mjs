// WALKTHROUGH NOTES (added for code review)
// 
// Purpose: a tiny static file web server for LOCAL DEVELOPMENT ONLY. The app is plain HTML, CSS and JS,
// but the auth preview adapter needs Web Crypto, which browsers only provide on a 'secure context'
// (https or http://localhost). Opening index.html with file:// would not work, so 'npm start' runs this.
// 
// How it fits in the app: package.json's "start" script runs 'node scripts/serve.mjs'. It reads files from the
// project folder and sends them to the browser; it never runs any app code and has no dependencies
// (only Node's built-in modules, the 'node:' prefix). The .mjs extension makes Node treat this file as an ES module,
// which is why it uses 'import' instead of 'require'.
// 
// Key concepts: Node's http server, MIME types, URL decoding, and path traversal protection.
// It listens on 127.0.0.1 only, so other computers on the network cannot reach it.
// Zero-dependency static server for local development:  npm start  (PORT=xxxx to change)
// Import the http module's createServer function to build a web server (built into Node, nothing to install).
import { createServer } from 'node:http';
// Promise-based file functions: readFile loads a file's bytes, stat describes a path (is it a directory?).
import { readFile, stat } from 'node:fs/promises';
// Path helpers: extname gets '.js' from a filename, join glues path pieces, normalize collapses '..' and '.', resolve makes an absolute path.
import { extname, join, normalize, resolve } from 'node:path';
// fileURLToPath converts a file:// URL into a normal filesystem path.
import { fileURLToPath } from 'node:url';

// Absolute path of the project root. import.meta.url is this file's own URL, new URL('..', ...) goes one folder up (from scripts/ to the project), and resolve gives a clean absolute path. All served files must live under it.
const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
// Port to listen on: the PORT environment variable if set (as a number), otherwise 5944. 'Number(...) || 5944' falls back when the value is missing or not a number.
const port = Number(process.env.PORT) || 5944;
// MIME types: map each file extension to the Content-Type header, so the browser knows how to treat the file (run as script, apply as CSS, render as image...).
const types = {
  // HTML, CSS and JavaScript. 'charset=utf-8' tells the browser the text encoding.
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  // JSON data, SVG vector images, PNG images and the favicon (.ico).
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
};

// Create the HTTP server. The async function runs once for every request (req = incoming request, res = response being built). It is passed straight to createServer.
createServer(async (req, res) => {
  // try/catch: any failure (file missing, unreadable) falls through to the 404 response in the catch block.
  try {
    // Get just the path part of the URL (for example '/js/app.js'). new URL needs a base, so a dummy one is supplied; query strings are dropped. decodeURIComponent turns '%20' back into spaces and '%2e%2e' into '..', so encoded tricks are visible to the check below.
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    // Map the URL path to a file on disk inside the project root. normalize removes '..' segments, e.g. root/../secret becomes the parent folder path.
    let file = normalize(join(root, path));
    // Path traversal protection: if the final path no longer starts with the project root, someone used '../' to escape the folder, so refuse with 403 Forbidden and stop.
    if (!file.startsWith(root)) { res.writeHead(403).end('Forbidden'); return; }
    // If the path is a folder, serve its index.html. stat(...).catch(() => null) returns null instead of throwing for missing paths, and '?.' (optional chaining) avoids calling isDirectory on null.
    if ((await stat(file).catch(() => null))?.isDirectory()) file = join(file, 'index.html');
    // Read the file's bytes; if it does not exist this throws and the catch block answers 404.
    const body = await readFile(file);
    // Send status 200 with headers: Content-Type chosen from the extension (unknown types become generic binary 'application/octet-stream'), and Cache-Control 'no-cache' so the browser always re-checks and developers see edits immediately.
    res.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    // Send the file contents and finish the response.
    res.end(body);
  } catch {
    // Catch with no variable (optional catch binding): any error means the file could not be served.
    // Reply 404 Not Found as plain text.
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
  }
// Start listening on the chosen port, bound to 127.0.0.1 (localhost only, not exposed to the network). The callback runs once the server is ready and prints the address to the terminal.
}).listen(port, '127.0.0.1', () => console.log(`JobTrack running at http://localhost:${port}`));
