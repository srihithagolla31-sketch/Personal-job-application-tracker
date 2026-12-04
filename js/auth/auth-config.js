/**
 * WALKTHROUGH NOTES (added for code review)
 *
 * Purpose: this is the one place that decides WHICH authentication provider
 * (adapter) the app talks to. It is a tiny "wiring" file.
 *
 * How it fits in the app (config -> service -> adapter):
 *   - auth-service.js defines JT.auth, the provider-neutral entry point.
 *   - preview-adapter.js defines JT.createPreviewAdapter, a local demo adapter.
 *   - THIS file plugs the adapter into the service by calling JT.auth.use(...).
 *   - auth-ui.js and app.js only ever call JT.auth, so swapping providers means
 *     editing only this file (plus adding a new adapter file).
 *
 * Load order matters: index.html must load auth-service.js and
 * preview-adapter.js BEFORE this file, otherwise JT.auth or
 * JT.createPreviewAdapter would be undefined when this file runs.
 *
 * Honest security note: the adapter registered here is the LOCAL PREVIEW
 * adapter. It is a demo that stores accounts in the browser. It is not real
 * authentication and offers no real security.
 */
/**
 * auth-config.js: choose which authentication adapter the app uses.
 *
 * Today this registers the local preview adapter, which is clearly labelled in
 * the UI as "no backend connected". When the real provider is decided, add an
 * adapter file (see the contract in auth-service.js), load it in index.html
 * before this file, and register it here instead, for example:
 *
 *   JT.auth.use(JT.createMyApiAdapter({ baseUrl: 'https://api.example.com' }));
 *
 * Nothing else in the app needs to change.
 */
// IIFE (Immediately Invoked Function Expression): defines a function and calls it straight away,
// so any variables stay private and do not leak into the global scope.
// The argument passed in at the bottom (line below the body) arrives here as the parameter JT.
(function (JT) {
  // 'use strict' turns on strict mode for this function: silent mistakes (like assigning to an undeclared
  // variable) become real errors, which catches bugs early.
  'use strict';

  // Create a preview adapter with default options (real localStorage, sessionStorage and Web Crypto)
  // and register it as the active provider. After this line JT.auth.signIn() etc. use that adapter.
  JT.auth.use(JT.createPreviewAdapter());
// Call the IIFE. 'globalThis.JT = globalThis.JT || {}' reuses the shared JT namespace object if another
// script already created it, otherwise creates an empty one. globalThis works in browsers and in Node (tests).
})(globalThis.JT = globalThis.JT || {});
