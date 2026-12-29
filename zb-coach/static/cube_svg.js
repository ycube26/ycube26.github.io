/* Zero-dependency 3x3 cube simulator and inline SVG diagram renderer for ZB Coach. */
(function () {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;

  const REPEAT_RE = /\(([^()]+)\)\s*[xX](\d+)/g;
  const PAREN_GROUP_RE = /\(([^()]*)\)/g;
  const TOKEN_RE = /^([UDRLFBudrlfbMESxyz]w?)(2'|2|3'|3|'|)$/;

  const SUFFIX_TO_POWER = {
    "": 1,
    "'": 3,
    "2": 2,
    "2'": 2,
    "3": 3,
    "3'": 1,
  };

  // Standard WCA color scheme + muted slate mask for irrelevant ZBLS stickers.
  const COLORS = {
    U: "#facc15",
    D: "#ffffff",
    F: "#22c55e",
    B: "#3b82f6",
    R: "#ef4444",
    L: "#f97316",
    X: "#64748b",
  };
  const PLASTIC = "#0f172a";

  function cleanUnicode(alg) {
    return String(alg || "")
      .replace(/\u2019/g, "'")
      .replace(/\u2018/g, "'")
      .replace(/\xa0/g, " ")
      .replace(/\u200c/g, "");
  }

  function tryParseToken(token) {
    const m = TOKEN_RE.exec(token);
    if (!m) return null;
    return [m[1], SUFFIX_TO_POWER[m[2]]];
  }

  function dropProseParens(text) {
    return text.replace(PAREN_GROUP_RE, (_m, inner) => {
      const trimmed = inner.trim();
      if (!trimmed) return " ";
      const tokens = trimmed.split(/\s+/);
      if (tokens.every((tok) => tryParseToken(tok) !== null)) {
        return ` ${trimmed} `;
      }
      return " ";
    });
  }

  function expandRepeats(text) {
    let current = text;
    for (let i = 0; i < 10; i++) {
      const next = current.replace(REPEAT_RE, (_m, body, countStr) => {
        const count = Number.parseInt(countStr, 10);
        const unit = body.trim();
        return " " + Array(count).fill(unit).join(" ") + " ";
      });
      if (next === current) break;
      current = next;
    }
    return current;
  }

  function parseAlgorithm(alg) {
    let text = cleanUnicode(alg).trim();
    if (!text) return [];
    const slashIdx = text.indexOf("/");
    if (slashIdx !== -1) text = text.slice(0, slashIdx).trim();
    text = text.replace(/\[/g, " ").replace(/\]/g, " ");
    text = expandRepeats(text);
    text = dropProseParens(text);
    text = text.replace(/[()]/g, " ");

    const moves = [];
    const tokens = text.split(/\s+/).filter(Boolean);
    for (const tok of tokens) {
      const parsed = tryParseToken(tok);
      if (!parsed) {
        throw new Error(`Unrecognized move token '${tok}' in algorithm '${alg}'.`);
      }
      moves.push(parsed);
    }
    return moves;
  }

  class Cube {
    constructor(
      cp = [0, 1, 2, 3, 4, 5, 6, 7],
      co = [0, 0, 0, 0, 0, 0, 0, 0],
      ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
      eo = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    ) {
      this.cp = cp;
      this.co = co;
      this.ep = ep;
      this.eo = eo;
    }

    compose(other) {
      const cp = new Array(8);
      const co = new Array(8);
      for (let i = 0; i < 8; i++) {
        const idx = other.cp[i];
        cp[i] = this.cp[idx];
        co[i] = (this.co[idx] + other.co[i]) % 3;
      }
      const ep = new Array(12);
      const eo = new Array(12);
      for (let i = 0; i < 12; i++) {
        const idx = other.ep[i];
        ep[i] = this.ep[idx];
        eo[i] = (this.eo[idx] + other.eo[i]) % 2;
      }
      return new Cube(cp, co, ep, eo);
    }

    inverse() {
      const invCp = new Array(8);
      const invCo = new Array(8);
      for (let i = 0; i < 8; i++) {
        const c = this.cp[i];
        invCp[c] = i;
        invCo[c] = (3 - (this.co[i] % 3)) % 3;
      }
      const invEp = new Array(12);
      const invEo = new Array(12);
      for (let i = 0; i < 12; i++) {
        const e = this.ep[i];
        invEp[e] = i;
        invEo[e] = this.eo[i];
      }
      return new Cube(invCp, invCo, invEp, invEo);
    }
  }

  const BASE_MOVES = {
    U: new Cube([3, 0, 1, 2, 4, 5, 6, 7], [0, 0, 0, 0, 0, 0, 0, 0], [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    D: new Cube([0, 1, 2, 3, 5, 6, 7, 4], [0, 0, 0, 0, 0, 0, 0, 0], [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    R: new Cube([4, 1, 2, 0, 7, 5, 6, 3], [2, 0, 0, 1, 1, 0, 0, 2], [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    L: new Cube([0, 2, 6, 3, 4, 1, 5, 7], [0, 1, 2, 0, 0, 2, 1, 0], [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]),
    F: new Cube([1, 5, 2, 3, 0, 4, 6, 7], [1, 2, 0, 0, 2, 1, 0, 0], [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0]),
    B: new Cube([0, 1, 3, 7, 4, 5, 2, 6], [0, 0, 1, 2, 0, 0, 2, 1], [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1]),
  };

  const FACE_V = {
    R: [1, 0, 0],
    L: [-1, 0, 0],
    U: [0, 1, 0],
    D: [0, -1, 0],
    F: [0, 0, 1],
    B: [0, 0, -1],
  };
  const INV_V = Object.create(null);
  for (const [k, v] of Object.entries(FACE_V)) {
    INV_V[v.join(",")] = k;
  }

  const CORNERS = [
    ["U", "R", "F"],
    ["U", "F", "L"],
    ["U", "L", "B"],
    ["U", "B", "R"],
    ["D", "F", "R"],
    ["D", "L", "F"],
    ["D", "B", "L"],
    ["D", "R", "B"],
  ];
  const EDGES = [
    ["U", "R"],
    ["U", "F"],
    ["U", "L"],
    ["U", "B"],
    ["D", "R"],
    ["D", "F"],
    ["D", "L"],
    ["D", "B"],
    ["F", "R"],
    ["F", "L"],
    ["B", "L"],
    ["B", "R"],
  ];

  function sameSet(a, b) {
    return a.every((x) => b.includes(x));
  }

  function deriveRot(fn) {
    const cp = new Array(8);
    const co = new Array(8);
    const ep = new Array(12);
    const eo = new Array(12);
    for (let src = 0; src < 8; src++) {
      const img = CORNERS[src].map((f) => {
        const [x, y, z] = FACE_V[f];
        return INV_V[fn(x, y, z).join(",")];
      });
      for (let dst = 0; dst < 8; dst++) {
        if (sameSet(img, CORNERS[dst])) {
          cp[dst] = src;
          co[dst] = CORNERS[dst].indexOf(img[0]);
          break;
        }
      }
    }
    for (let src = 0; src < 12; src++) {
      const img = EDGES[src].map((f) => {
        const [x, y, z] = FACE_V[f];
        return INV_V[fn(x, y, z).join(",")];
      });
      for (let dst = 0; dst < 12; dst++) {
        if (sameSet(img, EDGES[dst])) {
          ep[dst] = src;
          eo[dst] = EDGES[dst].indexOf(img[0]);
          break;
        }
      }
    }
    return new Cube(cp, co, ep, eo);
  }

  const ROT_X = deriveRot((x, y, z) => [x, z, -y]);
  const ROT_Y = deriveRot((x, y, z) => [-z, y, x]);
  const ROT_Z = deriveRot((x, y, z) => [y, -x, z]);
  const ROT_X_INV = ROT_X.inverse();
  const ROT_Y_INV = ROT_Y.inverse();
  const ROT_Z_INV = ROT_Z.inverse();

  function applyAlg(alg) {
    const moves = parseAlgorithm(alg);
    let c = new Cube();
    let rot = new Cube();
    for (const [base, power] of moves) {
      const b = base.length === 2 && base[1] === "w" ? base[0].toLowerCase() : base;
      for (let i = 0; i < power; i++) {
        if (BASE_MOVES[b]) {
          c = c.compose(BASE_MOVES[b]);
        } else if (b === "r") {
          c = c.compose(BASE_MOVES.L).compose(ROT_X);
          rot = rot.compose(ROT_X);
        } else if (b === "l") {
          c = c.compose(BASE_MOVES.R).compose(ROT_X_INV);
          rot = rot.compose(ROT_X_INV);
        } else if (b === "u") {
          c = c.compose(BASE_MOVES.D).compose(ROT_Y);
          rot = rot.compose(ROT_Y);
        } else if (b === "d") {
          c = c.compose(BASE_MOVES.U).compose(ROT_Y_INV);
          rot = rot.compose(ROT_Y_INV);
        } else if (b === "f") {
          c = c.compose(BASE_MOVES.B).compose(ROT_Z);
          rot = rot.compose(ROT_Z);
        } else if (b === "b") {
          c = c.compose(BASE_MOVES.F).compose(ROT_Z_INV);
          rot = rot.compose(ROT_Z_INV);
        } else if (b === "M") {
          c = c
            .compose(BASE_MOVES.R)
            .compose(BASE_MOVES.L)
            .compose(BASE_MOVES.L)
            .compose(BASE_MOVES.L)
            .compose(ROT_X_INV);
          rot = rot.compose(ROT_X_INV);
        } else if (b === "E") {
          c = c
            .compose(BASE_MOVES.U)
            .compose(BASE_MOVES.D)
            .compose(BASE_MOVES.D)
            .compose(BASE_MOVES.D)
            .compose(ROT_Y_INV);
          rot = rot.compose(ROT_Y_INV);
        } else if (b === "S") {
          c = c
            .compose(BASE_MOVES.F)
            .compose(BASE_MOVES.F)
            .compose(BASE_MOVES.F)
            .compose(BASE_MOVES.B)
            .compose(ROT_Z);
          rot = rot.compose(ROT_Z);
        } else if (b === "x") {
          c = c.compose(ROT_X);
          rot = rot.compose(ROT_X);
        } else if (b === "y") {
          c = c.compose(ROT_Y);
          rot = rot.compose(ROT_Y);
        } else if (b === "z") {
          c = c.compose(ROT_Z);
          rot = rot.compose(ROT_Z);
        } else {
          throw new Error(`Unsupported move base: '${base}'`);
        }
      }
    }
    return c.compose(rot.inverse());
  }

  function setupState(alg) {
    return applyAlg(alg).inverse();
  }

  function extractStickers(cube, mode) {
    const kind = String(mode || "").trim().toUpperCase();

    function cFace(slot, j) {
      return CORNERS[cube.cp[slot]][((j - cube.co[slot]) % 3 + 3) % 3];
    }

    function eFace(slot, j) {
      return EDGES[cube.ep[slot]][((j - cube.eo[slot]) % 2 + 2) % 2];
    }

    if (kind === "ZBLL") {
      return {
        u: [
          cFace(2, 0), eFace(3, 0), cFace(3, 0),
          eFace(2, 0), "U", eFace(0, 0),
          cFace(1, 0), eFace(1, 0), cFace(0, 0),
        ],
        top: [cFace(2, 2), eFace(3, 1), cFace(3, 1)],
        bottom: [cFace(1, 1), eFace(1, 1), cFace(0, 2)],
        left: [cFace(2, 1), eFace(2, 1), cFace(1, 2)],
        right: [cFace(3, 2), eFace(0, 1), cFace(0, 1)],
      };
    }

    if (kind === "ZBLS") {
      function zc(slot, j) {
        const piece = cube.cp[slot];
        if (piece <= 3) return "X";
        return CORNERS[piece][((j - cube.co[slot]) % 3 + 3) % 3];
      }

      function ze(slot, j) {
        const piece = cube.ep[slot];
        const sidx = ((j - cube.eo[slot]) % 2 + 2) % 2;
        if (piece <= 3) return sidx === 0 ? "U" : "X";
        return EDGES[piece][sidx];
      }

      return {
        u: [
          zc(2, 0), ze(3, 0), zc(3, 0),
          ze(2, 0), "U", ze(0, 0),
          zc(1, 0), ze(1, 0), zc(0, 0),
        ],
        f: [
          zc(1, 1), ze(1, 1), zc(0, 2),
          ze(9, 0), "F", ze(8, 0),
          zc(5, 2), ze(5, 1), zc(4, 1),
        ],
        r: [
          zc(0, 1), ze(0, 1), zc(3, 2),
          ze(8, 1), "R", ze(11, 1),
          zc(4, 2), ze(4, 1), zc(7, 1),
        ],
        back_l: [zc(2, 1), ze(2, 1), zc(1, 2)],
        back_b: [zc(2, 2), ze(3, 1), zc(3, 1)],
      };
    }

    throw new Error(`Unsupported diagram mode: '${mode}'`);
  }

  function colorOf(label) {
    return COLORS[label] || COLORS.X;
  }

  function renderZbllSvg(stickers) {
    const parts = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">',
      `<rect x="27" y="27" width="106" height="106" rx="8" fill="${PLASTIC}"/>`,
    ];

    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const x = 31 + c * 34;
        const y = 31 + r * 34;
        const fill = colorOf(stickers.u[r * 3 + c]);
        parts.push(`<rect x="${x}" y="${y}" width="30" height="30" rx="4" fill="${fill}"/>`);
      }
    }

    for (let i = 0; i < 3; i++) {
      parts.push(
        `<rect x="${31 + i * 34}" y="16" width="30" height="11" rx="3" fill="${colorOf(stickers.top[i])}" stroke="${PLASTIC}" stroke-width="1.5"/>`
      );
      parts.push(
        `<rect x="${31 + i * 34}" y="133" width="30" height="11" rx="3" fill="${colorOf(stickers.bottom[i])}" stroke="${PLASTIC}" stroke-width="1.5"/>`
      );
      parts.push(
        `<rect x="16" y="${31 + i * 34}" width="11" height="30" rx="3" fill="${colorOf(stickers.left[i])}" stroke="${PLASTIC}" stroke-width="1.5"/>`
      );
      parts.push(
        `<rect x="133" y="${31 + i * 34}" width="11" height="30" rx="3" fill="${colorOf(stickers.right[i])}" stroke="${PLASTIC}" stroke-width="1.5"/>`
      );
    }

    parts.push("</svg>");
    return parts.join("");
  }

  function renderZblsSvg(stickers) {
    const ux = 16.89;
    const uy = 9.75;
    const vy = 19.5;
    const cx = 80;
    const cy = 85;
    const pad = 0.08;

    function fmt(n) {
      return n.toFixed(1);
    }

    function pt(x, y, z) {
      const px = cx + (x - z) * ux;
      const py = cy + (x + z - 3) * uy - (y - 1.5) * vy;
      return `${fmt(px)},${fmt(py)}`;
    }

    function poly(coords, fill, strokeWidth = 0.8) {
      const pts = coords.map(([x, y, z]) => pt(x, y, z)).join(" ");
      return `<polygon points="${pts}" fill="${fill}" stroke="${PLASTIC}" stroke-width="${strokeWidth}" stroke-linejoin="round"/>`;
    }

    const parts = [
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">',
      // Back-U hint strips for L and B side stickers
      ...stickers.back_l.map((label, i) =>
        poly(
          [
            [-0.46, 3, i + pad],
            [-0.12, 3, i + pad],
            [-0.12, 3, i + 1 - pad],
            [-0.46, 3, i + 1 - pad],
          ],
          colorOf(label),
          1.4
        )
      ),
      ...stickers.back_b.map((label, i) =>
        poly(
          [
            [i + pad, 3, -0.46],
            [i + 1 - pad, 3, -0.46],
            [i + 1 - pad, 3, -0.12],
            [i + pad, 3, -0.12],
          ],
          colorOf(label),
          1.4
        )
      ),
      // Solid plastic silhouettes for U, F, and R faces
      poly(
        [
          [0, 3, 0],
          [3, 3, 0],
          [3, 3, 3],
          [0, 3, 3],
        ],
        PLASTIC,
        2
      ),
      poly(
        [
          [0, 3, 3],
          [3, 3, 3],
          [3, 0, 3],
          [0, 0, 3],
        ],
        PLASTIC,
        2
      ),
      poly(
        [
          [3, 3, 3],
          [3, 3, 0],
          [3, 0, 0],
          [3, 0, 3],
        ],
        PLASTIC,
        2
      ),
    ];

    // U face (y=3, back-to-front z=0..2, left-to-right x=0..2)
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        parts.push(
          poly(
            [
              [c + pad, 3, r + pad],
              [c + 1 - pad, 3, r + pad],
              [c + 1 - pad, 3, r + 1 - pad],
              [c + pad, 3, r + 1 - pad],
            ],
            colorOf(stickers.u[r * 3 + c])
          )
        );
      }
    }

    // F face (z=3, top-to-bottom y=2..0, left-to-right x=0..2)
    for (let r = 0; r < 3; r++) {
      const y = 2 - r;
      for (let c = 0; c < 3; c++) {
        parts.push(
          poly(
            [
              [c + pad, y + 1 - pad, 3],
              [c + 1 - pad, y + 1 - pad, 3],
              [c + 1 - pad, y + pad, 3],
              [c + pad, y + pad, 3],
            ],
            colorOf(stickers.f[r * 3 + c])
          )
        );
      }
    }

    // R face (x=3, top-to-bottom y=2..0, front-to-back z=2..0)
    for (let r = 0; r < 3; r++) {
      const y = 2 - r;
      for (let c = 0; c < 3; c++) {
        const z = 2 - c;
        parts.push(
          poly(
            [
              [3, y + 1 - pad, z + 1 - pad],
              [3, y + 1 - pad, z + pad],
              [3, y + pad, z + pad],
              [3, y + pad, z + 1 - pad],
            ],
            colorOf(stickers.r[r * 3 + c])
          )
        );
      }
    }

    parts.push("</svg>");
    return parts.join("");
  }

  const svgCache = new Map();
  const uriCache = new Map();

  function renderCaseSvg(type, alg) {
    const key = `${type}|${alg}`;
    const cached = svgCache.get(key);
    if (cached) return cached;
    const stickers = extractStickers(setupState(alg), type);
    const svg =
      String(type || "").trim().toUpperCase() === "ZBLS"
        ? renderZblsSvg(stickers)
        : renderZbllSvg(stickers);
    svgCache.set(key, svg);
    return svg;
  }

  function renderCaseDataUri(type, alg) {
    const key = `${type}|${alg}`;
    const cached = uriCache.get(key);
    if (cached) return cached;
    const uri = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(renderCaseSvg(type, alg));
    uriCache.set(key, uri);
    return uri;
  }

  root.ZBCubeSVG = {
    renderCaseSvg,
    renderCaseDataUri,
    renderZbllSvg,
    renderZblsSvg,
    extractStickers,
    setupState,
    applyAlg,
  };
})();
