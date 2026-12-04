/**
 * background.js: the "Cosmos" scene, a real-time 3D particle sculpture in a
 * starfield, rendered on a 2D canvas with additive blending (no WebGL needed).
 *
 *   • ~5,000 particles (gold / warm white / ice blue) form a sculpture that
 *     slowly rotates and shimmers. Each screen has its own shape, and GSAP
 *     morphs the particles between them:
 *       dashboard → rocket · applications → briefcase · trophies → trophy
 *       everything else → ringed planet
 *   • The sculpture tilts toward the cursor and particles part around it;
 *     clicks burst it; XP gains sparkle; level-ups explode and re-form it.
 *   • A parallax starfield drifts with scroll and the mouse, with the odd
 *     shooting star.
 *
 * Pauses in background tabs; draws one still frame for reduced motion.
 *
 * How it fits into the app:
 *  - app.js calls JT.world.init() once at start-up with the user's "live
 *    background" setting, setScene(route) on every navigation, setEnabled()
 *    when the setting is toggled, and quake()/pulseAt() for level-ups and XP
 *    gains. The canvas element (#world-bg) lives in index.html.
 *  - It calls JT.fx.motionOK() (is animation allowed?) and, if loaded, GSAP
 *    through JT.motion.gs() to ease the morph, the camera anchor and bursts.
 *
 * Key concepts:
 *  - Particles are stored in typed arrays (Float32Array / Uint8Array): compact
 *    blocks of numbers that are fast to loop over, which matters for 5,000
 *    particles drawn 60 times a second.
 *  - Fake 3D: each particle has (x, y, z); we rotate it (yaw and pitch), then
 *    apply perspective (scale by D / (D - z)) to get 2D screen coordinates.
 *  - Additive blending ('lighter' composite mode) adds colours together where
 *    particles overlap, so dense areas glow.
 *  - Animation loop: requestAnimationFrame calls step() before every screen
 *    repaint; dt (seconds since the last frame) keeps speed frame-rate independent.
 *  - devicePixelRatio: sharp screens have more physical pixels than CSS
 *    pixels; the canvas is sized to physical pixels (capped to save work) and
 *    scaled with setTransform so drawing code can keep using CSS pixels.
 */
// IIFE: private scope; JT is the shared app namespace.
(function (JT) {
  // Strict mode turns silent errors into exceptions.
  'use strict';

  // The six particle colours; particles store an index into this list instead of a string, which is much cheaper to keep per particle.
  const PALETTE = ['#f2b544', '#e08f2e', '#fff4dc', '#8cc4ff', '#4f8fff', '#d6e8ff'];
  // Named indexes into PALETTE so shape code reads as colours instead of magic numbers (several declarations on one line).
  const GOLD = 0; const AMBER = 1; const WHITE = 2; const ICE = 3; const BLUE = 4; const PALE = 5;
  // Random float between a and b (defaults 0 to 1): Math.random() is 0..1, scaled and shifted.
  const rnd = (a = 0, b = 1) => a + Math.random() * (b - a);
  // Random element of an array: `| 0` truncates the random index to a whole number (a fast Math.floor).
  const pick = (arr) => arr[(Math.random() * arr.length) | 0];

  /* ---------- Shape generators: return n points [x, y, z, colour] in ~[-1.6, 1.6] ---------- */

  /**
   * Rotates a point around the Z axis (in the screen plane).
   * @param {number[]} p a point [x, y, z, colourIndex].
   * @param {number} a angle in radians.
   * @returns {number[]} a new rotated point (z and colour unchanged).
   * Why: used to tilt shapes (the rocket leans, the planet's ring is tilted). It is the standard 2D rotation matrix.
   */
  function rotZ(p, a) { const c = Math.cos(a); const s = Math.sin(a); return [p[0] * c - p[1] * s, p[0] * s + p[1] * c, p[2], p[3]]; }

  /**
   * Generates points forming a rocket (hull, porthole, fins and exhaust plume).
   * @param {number} n how many points to generate.
   * @returns {number[][]} n points [x, y, z, colourIndex]; the rocket points along the x axis before being tilted.
   */
  function rocket(n) {
    // Result list.
    const pts = [];
    // Radius of the rocket body at position x along its length.
    const profile = (x) => {
      // Outside the rocket's length there is no body.
      if (x < -0.9 || x > 1.05) return 0;
      // An ellipse shape: radius shrinks to zero at both ends (sqrt of 1 minus a squared fraction).
      const body = 0.34 * Math.sqrt(Math.max(0, 1 - ((x + 0.05) / 1.1) ** 2));
      // Past x = 0.35 (the nose) taper the radius further towards the tip; before that use the plain ellipse.
      return x > 0.35 ? body * Math.max(0, 1 - (x - 0.35) / 0.72) ** 0.55 : body;
    };
    // Keep generating until we have exactly n points.
    while (pts.length < n) {
      // One random number decides which part of the rocket this point belongs to.
      const roll = Math.random();
      // 62 percent of points make the hull.
      if (roll < 0.62) { // hull
        // Random position along the length.
        const x = rnd(-0.9, 1.05);
        // Radius there; 80 percent sit on the surface (factor 1), 20 percent are spread inside (sqrt gives an even fill of a disc).
        const r = profile(x) * (Math.random() < 0.8 ? 1 : Math.sqrt(Math.random()));
        // Random angle around the rocket's long axis.
        const th = rnd(0, Math.PI * 2);
        // Convert the angle and radius to y and z (cylindrical to Cartesian).
        const y = Math.cos(th) * r;
        // The matching z coordinate.
        const z = Math.sin(th) * r;
        // Points facing the imaginary light direction are "lit" (cosine of the angle difference is large).
        const lit = Math.cos(th - 0.9) > 0.55;
        // Lit side is mostly white, shaded side mostly gold with some amber.
        pts.push([x, y, z, lit ? (Math.random() < 0.6 ? WHITE : GOLD) : (Math.random() < 0.7 ? GOLD : AMBER)]);
      // Next 10 percent: the round window.
      } else if (roll < 0.72) { // porthole
        // Random angle on the window disc.
        const a = rnd(0, Math.PI * 2);
        // Random radius up to 0.15; sqrt makes the points evenly spread over the disc.
        const rr = 0.15 * Math.sqrt(Math.random());
        // The outer ring of the window is drawn in a different colour.
        const rim = rr > 0.11;
        // Position the window near x = 0.18 on the hull surface (z uses the hull radius there, slightly inset by 0.98); rim is ice blue, glass is white or pale.
        pts.push([0.18 + Math.cos(a) * rr, Math.sin(a) * rr, profile(0.18) * 0.98, rim ? ICE : Math.random() < 0.5 ? WHITE : PALE]);
      // Next 14 percent: three fins.
      } else if (roll < 0.86) { // fins
        // Pick one of three fins (0, 1 or 2).
        const k = (Math.random() * 3) | 0;
        // Spread the fins 120 degrees apart (2 pi / 3) with a 0.5 radian offset.
        const ang = (k / 3) * Math.PI * 2 + 0.5;
        // u and v are random barycentric-style numbers with u + v <= 1, which fill a triangle uniformly enough.
        const u = Math.random(); const v = Math.random() * (1 - u);
        // Position along the rocket's length for this fin point (near the tail).
        const x = -0.88 + u * 0.55 - v * 0.15;
        // How far from the axis the point sits: hull radius plus extra for the fin sticking out.
        const radial = profile(Math.max(-0.88, x)) + v * 0.5;
        // Place it in the fin's direction; mostly blue, some ice.
        pts.push([x, Math.cos(ang) * radial, Math.sin(ang) * radial, Math.random() < 0.7 ? BLUE : ICE]);
      // Remaining 14 percent: the flame behind the rocket.
      } else { // exhaust plume
        // Random distance along the flame, 0 to 1.
        const t = Math.random();
        // Place it behind the tail, further back as t grows.
        const x = -0.95 - t * 0.85;
        // The flame widens with distance.
        const spread = 0.1 + t * 0.22;
        // Random angle around the flame axis.
        const a = rnd(0, Math.PI * 2);
        // Random radius within the flame width, evenly filled (sqrt).
        const rr = spread * Math.sqrt(Math.random());
        // Hot core near the nozzle is white; further out gold or amber.
        pts.push([x, Math.cos(a) * rr, Math.sin(a) * rr, t < 0.35 ? WHITE : Math.random() < 0.6 ? GOLD : AMBER]);
      }
    }
    // Scale everything up by 1.15 and tilt it 0.62 radians (about 36 degrees) so the rocket points diagonally upward.
    return pts.map((p) => rotZ([p[0] * 1.15, p[1] * 1.15, p[2] * 1.15, p[3]], 0.62));
  }

  /**
   * Generates points forming a briefcase (box faces, a handle and two clasps).
   * @param {number} n how many points to generate.
   * @returns {number[][]} n points [x, y, z, colourIndex].
   */
  function briefcase(n) {
    // Result list.
    const pts = [];
    // Half-width, half-height and half-depth of the case (multiple declarations on one line).
    const W = 1.05; const H = 0.7; const D = 0.32;
    // Generate until we have n points.
    while (pts.length < n) {
      // Random number choosing which part this point belongs to.
      const roll = Math.random();
      // 78 percent of points lie on the surface of the box.
      if (roll < 0.78) {
        // Choose one of the 6 faces.
        const face = (Math.random() * 6) | 0;
        // Start with a random point inside the box...
        let x = rnd(-W, W); let y = rnd(-H, H); let z = rnd(-D, D);
        // ...then pin one coordinate to the chosen face, which pushes the point onto that face's plane.
        if (face === 0) x = -W; else if (face === 1) x = W; else if (face === 2) y = -H; else if (face === 3) y = H; else if (face === 4) z = -D; else z = D;
        // A thin horizontal line near y = 0.18 forms the lid seam.
        const seam = Math.abs(y - 0.18) < 0.03;
        // Seam is gold; the front face (5) is lighter; the other faces are mostly blue with some ice.
        pts.push([x, y, z, seam ? GOLD : face === 5 ? (Math.random() < 0.35 ? PALE : ICE) : Math.random() < 0.6 ? BLUE : ICE]);
      // Next 14 percent: the carrying handle.
      } else if (roll < 0.92) { // handle
        // Angle along the half-circle arch (0 to pi).
        const a = rnd(0, Math.PI);
        // Angle around the handle's thin tube.
        const tube = rnd(0, Math.PI * 2);
        // Arch radius R and tube thickness r.
        const R = 0.32; const r = 0.05;
        // A torus (donut) section: sits on top of the case (y = H + ...), flattened to 75 percent height; always gold.
        pts.push([Math.cos(a) * (R + r * Math.cos(tube)), H + Math.sin(a) * (R + r * Math.cos(tube)) * 0.75, r * Math.sin(tube), GOLD]);
      // Remaining 8 percent: two clasps on the front.
      } else { // clasps
        // Left (-0.5) or right (0.5) clasp.
        const side = Math.random() < 0.5 ? -0.5 : 0.5;
        // A small random blob on the front face (z just past D so it sits in front), gold or white.
        pts.push([side + rnd(-0.08, 0.08), 0.18 + rnd(-0.07, 0.07), D + 0.01, Math.random() < 0.5 ? GOLD : WHITE]);
      }
    }
    // Tilt slightly (-0.12 radians) so it does not look perfectly flat.
    return pts.map((p) => rotZ(p, -0.12));
  }

  /**
   * Generates points forming a trophy (cup, handles, stem, base and a star burst above).
   * @param {number} n how many points to generate.
   * @returns {number[][]} n points [x, y, z, colourIndex].
   */
  function trophy(n) {
    // Result list.
    const pts = [];
    // Generate until we have n points.
    while (pts.length < n) {
      // Random number choosing the part.
      const roll = Math.random();
      // A random angle used by most parts (rotation around the vertical axis).
      const th = rnd(0, Math.PI * 2);
      // 55 percent: the cup, a bowl that widens towards the top.
      if (roll < 0.55) { // cup
        // Height fraction 0 (bottom) to 1 (rim).
        const t = Math.random();
        // Actual height from -0.1 to 0.9.
        const y = -0.1 + t * 1.0;
        // Radius grows with the square root of height, giving a curved bowl profile.
        const r = 0.12 + 0.48 * Math.sqrt(t);
        // Light side facing the imaginary light.
        const lit = Math.cos(th - 0.8) > 0.5;
        // Convert cylinder coordinates to x/z; lit side white, otherwise mostly gold with some amber.
        pts.push([Math.cos(th) * r, y, Math.sin(th) * r, lit ? WHITE : Math.random() < 0.7 ? GOLD : AMBER]);
      // 13 percent: the two side handles.
      } else if (roll < 0.68) { // handles
        // Left (-1) or right (1) handle.
        const side = Math.random() < 0.5 ? -1 : 1;
        // Angle along a half-circle arc.
        const a = rnd(-Math.PI / 2, Math.PI / 2);
        // A half-circle ring attached to the side of the cup, almost flat in z (thin), gold.
        pts.push([side * (0.6 + Math.cos(a) * 0.22), 0.55 + Math.sin(a) * 0.22, rnd(-0.03, 0.03), GOLD]);
      // 10 percent: the thin stem under the cup.
      } else if (roll < 0.78) { // stem
        // Stem radius.
        const r = 0.08;
        // A thin vertical cylinder from y = -0.55 to -0.1, amber.
        pts.push([Math.cos(th) * r, rnd(-0.55, -0.1), Math.sin(th) * r, AMBER]);
      // 14 percent: the round base plate.
      } else if (roll < 0.92) { // base
        // Random radius, sqrt to spread evenly over the disc.
        const r = 0.42 * Math.sqrt(Math.random());
        // A flat disc near the bottom (thin vertical range), ice or blue.
        pts.push([Math.cos(th) * r, rnd(-0.72, -0.55), Math.sin(th) * r, Math.random() < 0.6 ? ICE : BLUE]);
      // Remaining 8 percent: a small sparkle above the cup.
      } else { // star burst above
        // Random angle for the sparkle.
        const a = rnd(0, Math.PI * 2);
        // Random sparkle radius.
        const rr = rnd(0.05, 0.25);
        // A narrow ellipse around y = 1.25 with almost no depth; white or gold.
        pts.push([Math.cos(a) * rr * 0.6, 1.25 + Math.sin(a) * rr, rnd(-0.05, 0.05), Math.random() < 0.6 ? WHITE : GOLD]);
      }
    }
    // Scale the whole trophy up by 1.25 and keep each point's colour.
    return pts.map((p) => [p[0] * 1.25, p[1] * 1.25, p[2] * 1.25, p[3]]);
  }

  /**
   * Generates points forming a ringed planet.
   * @param {number} n how many points to generate.
   * @returns {number[][]} n points [x, y, z, colourIndex]. This is also the default shape.
   */
  function planet(n) {
    // Result list.
    const pts = [];
    // Generate until we have n points.
    while (pts.length < n) {
      // 60 percent of points make the sphere, 40 percent the ring.
      if (Math.random() < 0.6) { // sphere
        // Uniform random height from -1 to 1; picking u uniformly (not the angle) gives an even spread over a sphere surface (Archimedes' hat-box theorem).
        const u = rnd(-1, 1);
        // Random angle around the vertical axis.
        const th = rnd(0, Math.PI * 2);
        // Radius of the horizontal circle at height u (Pythagoras on a unit sphere).
        const s = Math.sqrt(1 - u * u);
        // Two thin horizontal stripes (near the equator and at u = 0.45) become golden bands.
        const band = Math.abs(u) < 0.12 || Math.abs(u - 0.45) < 0.05;
        // The side facing the light is "lit".
        const lit = s * Math.cos(th - 0.7) > 0.35;
        // Planet radius is 0.7; bands gold, lit side pale, shaded side mostly blue or ice.
        pts.push([s * Math.cos(th) * 0.7, u * 0.7, s * Math.sin(th) * 0.7, band ? GOLD : lit ? PALE : Math.random() < 0.6 ? BLUE : ICE]);
      // The ring.
      } else { // ring
        // Random angle around the ring.
        const a = rnd(0, Math.PI * 2);
        // Ring radius between 0.95 and 1.5 (outside the planet at 0.7).
        const r = rnd(0.95, 1.5);
        // Almost flat in y; the inner part (radius under 1.15) is white, the outer part gold or amber.
        pts.push([Math.cos(a) * r, rnd(-0.015, 0.015), Math.sin(a) * r, r < 1.15 ? WHITE : Math.random() < 0.6 ? GOLD : AMBER]);
      }
    }
    // tilt the ring plane
    // Two rotations: first around the x axis by 0.42 radians (the y/z part of the inner array) to tilt the ring toward the viewer, then around z by 0.25 radians (rotZ) to lean it sideways.
    return pts.map((p) => { const c = Math.cos(0.42); const s = Math.sin(0.42); return rotZ([p[0], p[1] * c - p[2] * s, p[1] * s + p[2] * c, p[3]], 0.25); });
  }

  // Lookup table from shape name to its generator function, so a name string can be turned into points.
  const SHAPES = { rocket, briefcase, trophy, planet };
  // Which shape each route uses; routes not listed fall back to 'planet' (see setScene).
  const ROUTE_SHAPE = { dashboard: 'rocket', applications: 'briefcase', app: 'briefcase', trophies: 'trophy' };

  /* ---------- State ---------- */

  // S holds all the mutable state of the scene in one object, so the rest of the file can share it without globals.
  const S = {
    // canvas element, its 2D drawing context, CSS pixel width and height, device pixel ratio, particle count, enabled flag, loop running flag, animation frame id, last frame time, scene clock in seconds.
    canvas: null, ctx: null, w: 0, h: 0, dpr: 1, n: 0, enabled: true, running: false, raf: 0, last: 0, t: 0,
    // Typed arrays (allocated in alloc): positions we morph from and to, colours from and to, per-particle start delay, random push direction, random shimmer seed.
    from: null, to: null, colFrom: null, colTo: null, delay: null, dir: null, seed: null,
    // Computed screen x, y, size and colour of each particle for the current frame.
    px: null, py: null, ps: null, pc: null,
    // morph.p is the morph progress 0..1 (animated by GSAP); burst.v is the current explosion strength; shape is the name of the target shape.
    morph: { p: 1 }, burst: { v: 0 }, shape: '',
    // Current rotation angles (yaw around y, pitch around x) and their target values.
    yaw: 0, pitch: 0, yawT: 0, pitchT: 0,
    // Where the sculpture sits on screen (fractions of width/height), its size multiplier and opacity.
    anchor: { x: 0.72, y: 0.42, scale: 1, alpha: 1 },
    // Pointer: smoothed position (x, y), raw target position (tx, ty) and whether a mouse is driving it. -9999 means "no pointer yet".
    pointer: { x: -9999, y: -9999, tx: -9999, ty: -9999, active: false },
    // Background stars, the current shooting star (or null), and the countdown in seconds to the next one.
    stars: [], shooting: null, nextShoot: 4,
  };

  // Shortcut to the shared "is motion allowed?" check (respects reduced motion).
  const motionOK = () => JT.fx.motionOK();
  // The GSAP library if JT.motion exists and has loaded it, otherwise null (`|| null` normalises undefined).
  const gs = () => (JT.motion && JT.motion.gs()) || null;

  /**
   * Allocates the per-particle typed arrays and gives each particle random constants.
   * @param {number} n the particle count.
   * @returns {void}
   * Why: allocating once up front avoids creating garbage in the animation loop.
   */
  function alloc(n) {
    // Remember the particle count.
    S.n = n;
    // Float32Array holds 32-bit decimals; 3 slots per particle for x, y, z. `from` and `to` are the morph start and end positions.
    S.from = new Float32Array(n * 3);
    S.to = new Float32Array(n * 3);
    // Uint8Array holds small whole numbers (0 to 255): one colour index per particle.
    S.colFrom = new Uint8Array(n);
    S.colTo = new Uint8Array(n);
    // One random delay per particle, so they leave and arrive at slightly different times.
    S.delay = new Float32Array(n);
    // A random direction (3 numbers) per particle used for the swirl and explosion.
    S.dir = new Float32Array(n * 3);
    // A random phase per particle for the shimmer.
    S.seed = new Float32Array(n);
    // Screen-space results for each frame: x, y, size and colour.
    S.px = new Float32Array(n);
    S.py = new Float32Array(n);
    S.ps = new Float32Array(n);
    S.pc = new Uint8Array(n);
    // Fill in the random constants for every particle.
    for (let i = 0; i < n; i += 1) {
      // Delay up to 0.35 of the morph progress.
      S.delay[i] = Math.random() * 0.35;
      // A uniformly random unit vector (direction on a sphere), using the same height/angle method as the planet.
      const u = rnd(-1, 1); const th = rnd(0, Math.PI * 2); const s = Math.sqrt(1 - u * u);
      // Store x, y, z of that direction at index i*3 (three numbers per particle).
      S.dir[i * 3] = s * Math.cos(th); S.dir[i * 3 + 1] = u; S.dir[i * 3 + 2] = s * Math.sin(th);
      // Random shimmer phase between 0 and 100.
      S.seed[i] = Math.random() * 100;
    }
  }

  /**
   * Generates a shape and copies its points into the typed arrays.
   * @param {Float32Array} target positions array to fill (S.from or S.to).
   * @param {Uint8Array} colTarget colour array to fill.
   * @param {string} name key in SHAPES, for example 'rocket'.
   * @returns {void}
   */
  function writeShape(target, colTarget, name) {
    // Ask the generator for S.n points.
    const pts = SHAPES[name](S.n);
    // Copy each point into the flat arrays.
    for (let i = 0; i < S.n; i += 1) {
      // The i-th point [x, y, z, colour].
      const p = pts[i];
      // Positions are stored flat: x, y, z at i*3, i*3+1, i*3+2.
      target[i * 3] = p[0]; target[i * 3 + 1] = p[1]; target[i * 3 + 2] = p[2];
      // Colour index.
      colTarget[i] = p[3];
    }
  }

  /** Current (mid-morph) unit-space position of particle i. */
  /**
   * Computes where particle i currently is between its "from" and "to" positions.
   * @param {number} i particle index.
   * @param {number[]} out a 3-element array that receives x, y, z (reused to avoid allocating each call).
   * @returns {number} the particle's local progress 0..1, used to decide when to switch its colour.
   */
  function blended(i, out) {
    // Local progress: global morph progress minus this particle's delay, stretched over 0.65 and clamped between 0 and 1. This staggers the particles.
    const local = Math.min(1, Math.max(0, (S.morph.p - S.delay[i]) / 0.65));
    // Ease-in-out cubic: accelerate for the first half (4t^3), decelerate for the second half; makes movement feel natural, not linear.
    const e = local < 0.5 ? 4 * local ** 3 : 1 - (-2 * local + 2) ** 3 / 2;
    // A bump that is 0 at both ends and largest mid-way (e * (1 - e)); scaled by 2.4 it pushes particles outward during the morph for a swirl effect.
    const swirl = e * (1 - e) * 2.4;
    // The current burst (explosion) strength.
    const b = S.burst.v;
    // Do the same calculation for x, y and z.
    for (let k = 0; k < 3; k += 1) {
      // Linear interpolation from -> to using the eased fraction, plus a push along the particle's random direction by swirl and burst amounts.
      out[k] = S.from[i * 3 + k] + (S.to[i * 3 + k] - S.from[i * 3 + k]) * e + S.dir[i * 3 + k] * (swirl + b);
    }
    // Hand the local progress back to the caller.
    return local;
  }

  /**
   * Chooses the sculpture shape and position for a route and starts the morph.
   * @param {string} route the route name (dashboard, applications, login, and so on).
   * @param {{instant?: boolean}} [options] instant=true skips animation and jumps straight to the end state.
   * @returns {void}
   * Why: each screen gets its own shape and a screen-appropriate position and brightness.
   */
  function setScene(route, { instant = false } = {}) {
    // Shape for this route, defaulting to the planet.
    const name = ROUTE_SHAPE[route] || 'planet';
    // On narrow (phone) screens the layout is different.
    const narrow = S.w < 768;
    // Sign-in screens leave the right half free, so the sculpture shows in full there.
    // App screens keep it softer because it sits behind content.
    // True for the unauthenticated screens.
    const open = ['login', 'signup', 'forgot-password'].includes(route);
    // Target anchor: phones centre a small dim sculpture; larger screens place it on the right, bigger and brighter on sign-in screens.
    const target = narrow
      ? { x: 0.5, y: 0.5, scale: 0.6, alpha: 0.4 }
      : { x: open ? 0.74 : 0.8, y: open ? 0.5 : 0.56, scale: open ? 0.95 : 0.78, alpha: open ? 0.9 : 0.5 };
    // Local GSAP reference (shadows the outer g variable name only in this function).
    const g = gs();
    // Smoothly move the anchor over 1.6 seconds if GSAP and motion are available; overwrite: true cancels earlier tweens of it.
    if (g && !instant && motionOK()) g.to(S.anchor, { ...target, duration: 1.6, ease: 'power3.inOut', overwrite: true });
    // Otherwise copy the target values straight onto the anchor.
    else Object.assign(S.anchor, target);

    // Nothing more to do if the shape is unchanged or particles are not allocated yet.
    if (name === S.shape || !S.n) return;
    // freeze the current blended positions as the new "from"
    // Scratch array reused for each particle's position.
    const tmp = [0, 0, 0];
    // Loop over all particles.
    for (let i = 0; i < S.n; i += 1) {
      // Where this particle is right now (even if mid-morph).
      const local = blended(i, tmp);
      // Make that the starting point of the next morph so there is no visual jump.
      S.from[i * 3] = tmp[0]; S.from[i * 3 + 1] = tmp[1]; S.from[i * 3 + 2] = tmp[2];
      // Likewise lock in the colour it currently shows (target colour if past halfway, else the old one).
      S.colFrom[i] = local > 0.5 ? S.colTo[i] : S.colFrom[i];
    }
    // Calm any explosion in progress.
    S.burst.v = 0;
    // Generate the new shape as the morph target.
    writeShape(S.to, S.colTo, name);
    // Remember which shape we are heading to.
    S.shape = name;
    // Animated morph if possible.
    if (g && !instant && motionOK()) {
      // Reset progress to 0, then let GSAP ease it up to 1 over 2.1 seconds.
      S.morph.p = 0;
      g.to(S.morph, { p: 1, duration: 2.1, ease: 'power2.inOut', overwrite: true });
    // Otherwise jump to the finished shape.
    } else {
      // Progress is already complete.
      S.morph.p = 1;
      // If the loop is not running (reduced motion), draw one still frame so the new shape appears.
      if (!S.running) drawFrame(0);
    }
  }

  /* ---------- Stars ---------- */

  /**
   * Creates the background starfield.
   * @returns {void}
   * Why: fewer stars on small screens to save work. Called at start and on every resize.
   */
  function makeStars() {
    // 160 stars on phones, 380 on larger screens.
    const count = S.w < 768 ? 160 : 380;
    // Array.from with a callback builds `count` star objects.
    S.stars = Array.from({ length: count }, () => ({
      // x and y are positions as fractions 0..1; z is depth (0.15 far, 1 near) used for brightness, parallax and speed; tw is the twinkle phase; sp is the twinkle speed.
      x: Math.random(), y: Math.random(), z: rnd(0.15, 1), tw: rnd(0, Math.PI * 2), sp: rnd(0.6, 2.2),
      // Colour index: 82 percent warm white (2), otherwise half ice (3) and half gold (0).
      c: Math.random() < 0.82 ? 2 : Math.random() < 0.5 ? 3 : 0,
    }));
  }

  /**
   * Draws the stars and the occasional shooting star.
   * @param {number} dt seconds since the last frame (0 for a still frame, which stops drifting and shooting stars).
   * @returns {void}
   */
  function drawStars(dt) {
    // Destructure the drawing context and the canvas CSS size from the state.
    const { ctx, w, h } = S;
    // Current page scroll, used for a parallax effect.
    const scroll = window.scrollY;
    // Pointer offset from the screen centre as -0.5..0.5 (0 if there is no pointer yet), used to shift stars slightly as the mouse moves.
    const mx = S.pointer.x > -9000 ? (S.pointer.x / w - 0.5) : 0;
    // Same for the vertical axis.
    const my = S.pointer.y > -9000 ? (S.pointer.y / h - 0.5) : 0;
    // 'lighter' adds colours where shapes overlap, giving a glow.
    ctx.globalCompositeOperation = 'lighter';
    // Draw every star.
    for (let i = 0; i < S.stars.length; i += 1) {
      // The current star.
      const st = S.stars[i];
      // Slowly drift upward; nearer stars (bigger z) move faster. Skipped for still frames.
      if (dt) st.y -= dt * 0.004 * st.z;
      // Apply scroll parallax and wrap into 0..1 using modulo.
      let y = (st.y - scroll * 0.00025 * st.z) % 1;
      // JavaScript's % can be negative, so add 1 to wrap properly.
      if (y < 0) y += 1;
      // Convert to pixels and shift opposite to the mouse, more for near stars (parallax).
      const x = st.x * w - mx * 30 * st.z;
      // Vertical pixel position with a smaller mouse shift.
      const yy = y * h - my * 20 * st.z;
      // Brightness: a base plus a sine wave over time (twinkling), scaled by depth so near stars are brighter.
      const a = 0.25 + 0.6 * st.z * (0.6 + 0.4 * Math.sin(S.t * st.sp + st.tw));
      // Apply that opacity to the next drawing.
      ctx.globalAlpha = a;
      // Pick the star's colour from the palette.
      ctx.fillStyle = PALETTE[st.c];
      // Near stars are 2 pixels, others 1.2.
      const s = st.z > 0.85 ? 2 : 1.2;
      // Draw the star as a tiny filled square (cheaper than circles).
      ctx.fillRect(x, yy, s, s);
    }
    // shooting star
    // Only animate shooting stars on real frames when motion is allowed.
    if (dt && motionOK()) {
      // Count down to the next one.
      S.nextShoot -= dt;
      // Time is up and none is active: create one.
      if (S.nextShoot <= 0 && !S.shooting) {
        // Random start in the upper-left area, a velocity in pixels per second, a life of 0.9 s and an age counter.
        S.shooting = { x: rnd(0.1, 0.8) * w, y: rnd(0.05, 0.4) * h, vx: rnd(500, 800), vy: rnd(160, 300), life: 0.9, age: 0 };
        // Wait 5 to 11 seconds before the next one.
        S.nextShoot = rnd(5, 11);
      }
      // Short name for the current shooting star.
      const sh = S.shooting;
      // If one is active, advance and draw it.
      if (sh) {
        // Move it by velocity times elapsed time and age it.
        sh.age += dt; sh.x += sh.vx * dt; sh.y += sh.vy * dt;
        // Fraction of life left (1 at birth, 0 at the end).
        const k = 1 - sh.age / sh.life;
        // Fade out as it ages.
        ctx.globalAlpha = Math.max(0, k);
        // White streak colour.
        ctx.strokeStyle = PALETTE[WHITE];
        // Line thickness in pixels.
        ctx.lineWidth = 1.4;
        // Draw a short line from the head back along the direction of travel (12 percent of one second of velocity) to make the tail.
        ctx.beginPath(); ctx.moveTo(sh.x, sh.y); ctx.lineTo(sh.x - sh.vx * 0.12, sh.y - sh.vy * 0.12); ctx.stroke();
        // Remove it once it has lived long enough.
        if (sh.age > sh.life) S.shooting = null;
      }
    }
    // Restore full opacity so later drawing is not affected.
    ctx.globalAlpha = 1;
  }

  /* ---------- Sculpture ---------- */

  /**
   * Projects every particle from 3D to the screen and draws them.
   * @param {number} dt seconds since the last frame (unused here but kept for a consistent signature with drawStars).
   * @returns {void}
   */
  function drawSculpture(dt) {
    // Context, canvas size and particle count from the state.
    const { ctx, w, h, n } = S;
    // Short name for the anchor (position, scale, alpha).
    const A = S.anchor;
    // Centre of the sculpture in pixels.
    const cx = A.x * w;
    // Same for the vertical centre.
    const cy = A.y * h;
    // Pixels per unit: 34 percent of the smaller screen side, times the anchor's scale, so it fits any screen.
    const scale = Math.min(w, h) * 0.34 * A.scale;
    // Pre-compute the cosine and sine of the yaw angle once per frame, not once per particle.
    const cyw = Math.cos(S.yaw); const syw = Math.sin(S.yaw);
    // Same for the pitch angle.
    const cpt = Math.cos(S.pitch); const spt = Math.sin(S.pitch);
    // Camera distance for the perspective effect (larger = flatter).
    const D = 3.4;
    // Short name for the pointer state.
    const p = S.pointer;
    // Radius in pixels of the area around the cursor that pushes particles away.
    const R = 120;
    // Scratch array reused for each particle's position.
    const tmp = [0, 0, 0];
    // First pass: compute screen position, size and colour for each particle.
    for (let i = 0; i < n; i += 1) {
      // Mid-morph position into tmp; returns local progress.
      const local = blended(i, tmp);
      // A small time-based wobble (shimmer) with a per-particle phase from seed.
      const sh = 0.012 * Math.sin(S.t * 1.6 + S.seed[i]);
      // Apply the shimmer to x and y (y a bit less); z stays as is.
      let x = tmp[0] + sh; let y = tmp[1] + sh * 0.6; let z = tmp[2];
      // yaw (around y) then pitch (around x)
      // Rotate around the vertical axis: standard rotation formula mixing x and z.
      const x1 = x * cyw + z * syw; const z1 = -x * syw + z * cyw;
      // Then rotate around the horizontal axis, mixing y and z.
      const y2 = y * cpt - z1 * spt; const z2 = y * spt + z1 * cpt;
      // Use the rotated coordinates from now on.
      x = x1; y = y2; z = z2;
      // Perspective factor: points closer to the camera (larger z) get k > 1 and so look bigger and further from the centre.
      const k = D / (D - z);
      // Screen x: centre plus the scaled, perspective-adjusted position.
      let sx = cx + x * k * scale;
      // Screen y: minus because screen y grows downward while 3D y grows upward.
      let sy = cy - y * k * scale;
      // If a mouse pointer is active, push nearby particles away from it.
      if (p.active) {
        // Vector from the pointer to the particle.
        const dx = sx - p.x; const dy = sy - p.y;
        // Squared distance (avoids a square root until needed).
        const d2 = dx * dx + dy * dy;
        // Only affect particles within radius R. `|| 1` avoids dividing by zero. The push is strongest at the cursor and eases to 0 at the edge ((1 - d/R) squared), up to 46 pixels, in the direction away from the pointer.
        if (d2 < R * R) { const d = Math.sqrt(d2) || 1; const push = (1 - d / R) ** 2 * 46; sx += (dx / d) * push; sy += (dy / d) * push; }
      }
      // Save the final screen position.
      S.px[i] = sx; S.py[i] = sy;
      // Particle size: at least 0.6 px, grows with perspective and the anchor scale, so near particles look bigger.
      S.ps[i] = Math.max(0.6, 1.55 * k * (0.75 + A.scale * 0.35));
      // Switch to the target colour once the particle is past half-way through its morph.
      S.pc[i] = local > 0.5 ? S.colTo[i] : S.colFrom[i];
    }
    // Additive blending so overlapping particles glow brighter.
    ctx.globalCompositeOperation = 'lighter';
    // Overall opacity of the sculpture (faded on app screens, brighter on sign-in screens).
    ctx.globalAlpha = 0.78 * A.alpha;
    // Second pass: draw colour by colour so fillStyle is set only 6 times, not 5,000 times (a big speed-up).
    for (let c = 0; c < PALETTE.length; c += 1) {
      // Set the colour for this batch.
      ctx.fillStyle = PALETTE[c];
      // Scan all particles for this colour.
      for (let i = 0; i < n; i += 1) {
        // Skip particles of other colours.
        if (S.pc[i] !== c) continue;
        // This particle's size.
        const s = S.ps[i];
        // Draw a small square centred on the particle.
        ctx.fillRect(S.px[i] - s / 2, S.py[i] - s / 2, s, s);
      }
    }
    // Reset opacity and blend mode so other code that draws afterwards is unaffected.
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }

  /**
   * Draws one complete frame: clear, stars, then the sculpture.
   * @param {number} dt seconds since the last frame (0 for a still frame).
   * @returns {void}
   */
  function drawFrame(dt) {
    // Nothing to draw on until init has created the context.
    if (!S.ctx) return;
    // Wipe the previous frame (w and h are CSS pixels because of the transform set in resize).
    S.ctx.clearRect(0, 0, S.w, S.h);
    // Background first...
    drawStars(dt);
    // ...then the sculpture on top.
    drawSculpture(dt);
  }

  /**
   * One tick of the animation loop (called by requestAnimationFrame).
   * @param {number} now high-resolution timestamp in milliseconds supplied by the browser.
   * @returns {void}
   * Why: advances the clock, eases the pointer and rotation toward their targets, then draws.
   */
  function step(now) {
    // Ask the browser to call step again before the next repaint; scheduled first so the loop continues even if we return early below.
    S.raf = requestAnimationFrame(step);
    // Milliseconds since the last drawn frame.
    const elapsed = now - S.last;
    // Skip very short gaps (under 15 ms), which caps the work on high refresh rate screens at roughly 60 frames per second.
    if (elapsed < 15) return;
    // Convert to seconds and cap at 0.05 s so a long pause (like switching tabs) does not cause a huge jump.
    const dt = Math.min(0.05, elapsed / 1000);
    // Remember when this frame happened.
    S.last = now;
    // Advance the scene clock (drives shimmer and twinkle).
    S.t += dt;
    // Short name for the pointer state.
    const p = S.pointer;
    // Exponential-style smoothing: move the displayed pointer a fraction (dt * 10, at most 1) of the way to the real one each frame.
    p.x += (p.tx - p.x) * Math.min(1, dt * 10);
    // Same vertically.
    p.y += (p.ty - p.y) * Math.min(1, dt * 10);
    // Constant slow spin: the yaw target increases by 0.16 radians per second.
    S.yawT += dt * 0.16;
    // Pointer position as -0.5..0.5 horizontally (0 when there is no pointer).
    const mx = p.tx > -9000 ? p.tx / S.w - 0.5 : 0;
    // And vertically.
    const my = p.ty > -9000 ? p.ty / S.h - 0.5 : 0;
    // Ease the yaw toward the spin target plus a tilt toward the mouse (up to ±0.45 radians).
    S.yaw += (S.yawT + mx * 0.9 - S.yaw) * Math.min(1, dt * 2.5);
    // Ease the pitch toward a tilt based on the mouse height.
    S.pitch += (my * 0.5 - S.pitch) * Math.min(1, dt * 2.5);
    // Render this frame.
    drawFrame(dt);
  }

  /**
   * Starts the animation loop if allowed.
   * @returns {void}
   * Why: guarded so it does nothing when already running, disabled, motion is reduced, the tab is hidden, or there is no canvas.
   */
  function start() {
    // Any of these conditions means we should not run the loop.
    if (S.running || !S.enabled || !motionOK() || document.hidden || !S.ctx) return;
    // Mark as running.
    S.running = true;
    // performance.now() is the same clock requestAnimationFrame uses, so the first dt is sensible.
    S.last = performance.now();
    // Schedule the first frame.
    S.raf = requestAnimationFrame(step);
  }

  /**
   * Stops the animation loop.
   * @returns {void}
   */
  function stop() { S.running = false; cancelAnimationFrame(S.raf); }

  /**
   * Sizes the canvas to the window and re-creates the stars.
   * @returns {void}
   * Why: keeps the drawing sharp and full-screen after the window changes size.
   */
  function resize() {
    // Short name for the canvas.
    const c = S.canvas;
    // Window size in CSS pixels.
    S.w = window.innerWidth;
    S.h = window.innerHeight;
    // Device pixel ratio (physical pixels per CSS pixel; 2 or 3 on sharp screens). Capped at 1.5 to limit the pixels we must fill, and defaulted to 1 if undefined.
    S.dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    // The canvas's internal bitmap size in physical pixels (rounded to whole numbers).
    c.width = Math.round(S.w * S.dpr);
    c.height = Math.round(S.h * S.dpr);
    // The size it occupies on the page in CSS pixels.
    c.style.width = `${S.w}px`;
    c.style.height = `${S.h}px`;
    // Scale the drawing coordinate system by dpr so all drawing code can use CSS pixels (arguments: a, b, c, d, e, f of the transform matrix; here just x/y scale).
    S.ctx.setTransform(S.dpr, 0, 0, S.dpr, 0, 0);
    // Star positions depend on screen size and count, so rebuild them.
    makeStars();
    // Draw immediately so the canvas is not blank (resizing clears it) even if the loop is paused.
    drawFrame(0);
  }

  /* ---------- Public API ---------- */

  /**
   * Makes the sculpture explode outward and spring back.
   * @param {number} amount starting strength of the explosion.
   * @param {number} [duration] seconds for the recovery (default 1.6).
   * @returns {void}
   */
  function burst(amount, duration = 1.6) {
    // Do nothing if the background is off or motion is reduced.
    if (!S.enabled || !motionOK()) return;
    // GSAP is needed to animate the value back down.
    const g = gs();
    // Start at the larger of the current and new strength (so overlapping bursts do not weaken each other) and animate to 0 with an elastic (springy) ease; overwrite replaces any running burst.
    if (g) g.fromTo(S.burst, { v: Math.max(S.burst.v, amount) }, { v: 0, duration, ease: 'elastic.out(1, 0.45)', overwrite: true });
  }

  /** A ripple at a screen point: bursts the sculpture if the point is near it. */
  /**
   * Reacts to an event at a screen point (like a click).
   * @param {number} x viewport x in pixels.
   * @param {number} y viewport y in pixels.
   * @param {{amp?: number}} [options] amp is the base burst strength (default 0.2).
   * @returns {void}
   */
  function pulse(x, y, { amp = 0.2 } = {}) {
    // Sculpture centre in pixels.
    const cx = S.anchor.x * S.w; const cy = S.anchor.y * S.h;
    // Is the point within 45 percent of the smaller screen side (scaled) of the centre? Math.hypot gives the straight-line distance.
    const near = Math.hypot(x - cx, y - cy) < Math.min(S.w, S.h) * 0.45 * S.anchor.scale;
    // A stronger burst (1.4x) if near the sculpture, a weaker one (0.6x) if far.
    burst(near ? amp * 1.4 : amp * 0.6, 1.4);
  }

  /**
   * Pulses at the centre of a DOM element.
   * @param {Element} el the element to centre on (for example the XP bar).
   * @param {object} [opts] forwarded to pulse().
   * @returns {void}
   */
  function pulseAt(el, opts) {
    // Ignore a missing element.
    if (!el) return;
    // Its position and size relative to the viewport.
    const r = el.getBoundingClientRect();
    // Pulse at the middle of the rectangle.
    pulse(r.left + r.width / 2, r.top + r.height / 2, opts);
  }

  /** Level-ups and offers: explode and re-form. */
  // A big, slow burst (strength 1.1 over 2.6 seconds).
  function quake() { burst(1.1, 2.6); }

  /**
   * Turns the live background on or off (the user setting).
   * @param {boolean} on desired state.
   * @returns {void}
   */
  function setEnabled(on) {
    // Coerce to a real boolean.
    S.enabled = Boolean(on);
    // classList.toggle with a second argument adds or removes the class; CSS uses it to show/hide the canvas and adjust the page styling.
    document.documentElement.classList.toggle('live-bg', S.enabled);
    // On: size the canvas and start the loop. Off: stop it and clear the canvas.
    if (S.enabled) { resize(); start(); } else { stop(); if (S.ctx) S.ctx.clearRect(0, 0, S.w, S.h); }
  }

  /**
   * Re-evaluates whether to animate (for example after the reduced motion setting changes).
   * @returns {void}
   */
  function refresh() {
    // Nothing to do when disabled.
    if (!S.enabled) return;
    // Run the loop if motion is allowed, otherwise stop it and show a single still frame.
    if (motionOK()) start(); else { stop(); drawFrame(0); }
  }

  /**
   * Sets up the canvas, particles and event listeners.
   * @param {{enabled?: boolean}} [options] initial enabled state from the user's settings.
   * @returns {void}
   */
  function init({ enabled = true } = {}) {
    // Find the canvas element in the page.
    S.canvas = document.getElementById('world-bg');
    // Bail out if there is no canvas or the browser lacks canvas support.
    if (!S.canvas || !S.canvas.getContext) return;
    // Get the 2D drawing context (the object with the drawing methods).
    S.ctx = S.canvas.getContext('2d');
    // Fewer particles on phones (2,400) than on larger screens (5,200) for performance.
    alloc(window.innerWidth < 768 ? 2400 : 5200);
    // Store the initial window size.
    S.w = window.innerWidth; S.h = window.innerHeight;
    // Start both "from" and "to" as the planet so the first scene is stable.
    writeShape(S.from, S.colFrom, 'planet');
    writeShape(S.to, S.colTo, 'planet');
    // Record the current shape.
    S.shape = 'planet';
    // Re-fit the canvas when the window is resized (only while enabled).
    window.addEventListener('resize', () => { if (S.enabled) resize(); });
    // Track the pointer position.
    window.addEventListener('pointermove', (e) => {
      // Set the target position, and mark the pointer active only for a mouse (not touch).
      S.pointer.tx = e.clientX; S.pointer.ty = e.clientY; S.pointer.active = e.pointerType === 'mouse';
      // On the very first move, place the smoothed pointer at the same spot so it does not fly in from far off-screen.
      if (S.pointer.x < -9000) { S.pointer.x = e.clientX; S.pointer.y = e.clientY; }
    // passive: true tells the browser we never block scrolling.
    }, { passive: true });
    // When the mouse leaves the window, stop pushing particles away.
    document.documentElement.addEventListener('mouseleave', () => { S.pointer.active = false; });
    // Every click or tap makes a small ripple burst.
    window.addEventListener('pointerdown', (e) => pulse(e.clientX, e.clientY, { amp: 0.22 }), { passive: true });
    // While the loop is paused (reduced motion) redraw on scroll so the star parallax still responds.
    window.addEventListener('scroll', () => { if (!S.running && S.enabled) drawFrame(0); }, { passive: true });
    // Pause the loop when the tab is hidden and resume when visible, saving battery and CPU.
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
    // Apply the initial enabled setting (sizes the canvas and starts the loop).
    setEnabled(enabled);
  }

  // Publish the public API on the shared JT namespace (named "world" because the scene is the app's backdrop world).
  JT.world = { init, setScene, pulse, pulseAt, quake, burst, setEnabled, refresh, start, stop, SHAPES };
// Invoke the IIFE, creating JT if needed.
})(globalThis.JT = globalThis.JT || {});
