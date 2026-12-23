/* Client-side API shim for static GitHub Pages builds of ZB Coach (localStorage + JSON backup). */
(function () {
  "use strict";

  const root = typeof window !== "undefined" ? window : globalThis;
  const STORAGE_KEY = "zb_coach_progress_v1";
  const APP_VERSION = "0.2.0";

  const AUF_OPTIONS = ["", "U", "U'", "U2"];
  const REPEAT_RE = /\(([^()]+)\)\s*[xX](\d+)/g;
  const PAREN_GROUP_RE = /\(([^()]*)\)/g;
  const LEADING_BRACKET_RE = /^\s*\[[^\]]*\]\s*/;
  const TOKEN_RE = /^([UDRLFBudrlfbMESxyz]w?)(2'|2|3'|3|'|)$/;

  const SUFFIX_TO_POWER = {
    "": 1,
    "'": 3,
    "2": 2,
    "2'": 2,
    "3": 3,
    "3'": 1,
  };

  const ACCURACY_WEIGHT = 0.4;
  const SPEED_WEIGHT = 0.3;
  const CONSISTENCY_WEIGHT = 0.2;
  const RECENCY_WEIGHT = 0.1;

  function round1(x) {
    return Math.round(x * 10) / 10;
  }

  function round4(x) {
    return Math.round(x * 10000) / 10000;
  }

  function clamp(val, low = 0, high = 100) {
    return Math.max(low, Math.min(high, val));
  }

  /* ---- Algorithm parser & inverter (mirrors zb_engine/scramble.py) ---- */

  function cleanUnicode(alg) {
    return String(alg)
      .replace(/\u2019/g, "'")
      .replace(/\u2018/g, "'")
      .replace(/\xa0/g, " ")
      .replace(/\u200c/g, "");
  }

  function formatMove(base, power) {
    if (power === 1) return base;
    if (power === 2) return base + "2";
    return base + "'";
  }

  function tryParseToken(token) {
    const m = TOKEN_RE.exec(token);
    if (!m) return null;
    return [m[1], SUFFIX_TO_POWER[m[2]]];
  }

  function dropProseParens(text) {
    return text.replace(PAREN_GROUP_RE, (_full, inner) => {
      const trimmed = inner.trim();
      if (!trimmed) return " ";
      const tokens = trimmed.split(/\s+/);
      if (tokens.every((tok) => tryParseToken(tok) !== null)) {
        return " " + trimmed + " ";
      }
      return " ";
    });
  }

  function expandRepeats(text) {
    let current = text;
    for (let i = 0; i < 10; i++) {
      const expanded = current.replace(REPEAT_RE, (_full, grp, countStr) => {
        const piece = grp.trim();
        const count = parseInt(countStr, 10);
        const parts = [];
        for (let k = 0; k < count; k++) parts.push(piece);
        return " " + parts.join(" ") + " ";
      });
      if (expanded === current) break;
      current = expanded;
    }
    return current;
  }

  function parseAlgorithm(alg, includeAufHint = true) {
    let text = cleanUnicode(alg).trim();
    if (!text) return [];

    const slashIdx = text.indexOf("/");
    if (slashIdx !== -1) {
      text = text.slice(0, slashIdx).trim();
    }

    if (includeAufHint) {
      text = text.replace(/\[/g, " ").replace(/\]/g, " ");
    } else {
      text = text.replace(LEADING_BRACKET_RE, "");
      text = text.replace(/\[/g, " ").replace(/\]/g, " ");
    }

    text = expandRepeats(text);
    text = dropProseParens(text);
    text = text.replace(/\(/g, " ").replace(/\)/g, " ");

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

  function simplifyAdjacent(moves) {
    const stack = [];
    for (const [base, power] of moves) {
      const p = ((power % 4) + 4) % 4;
      if (p === 0) continue;
      if (stack.length > 0 && stack[stack.length - 1][0] === base) {
        const combined = (stack[stack.length - 1][1] + p) % 4;
        if (combined === 0) stack.pop();
        else stack[stack.length - 1] = [base, combined];
      } else {
        stack.push([base, p]);
      }
    }
    return stack;
  }

  function formatMoves(moves) {
    return moves.map(([b, p]) => formatMove(b, p)).join(" ");
  }

  function invertMoves(moves) {
    const inverted = [];
    for (let i = moves.length - 1; i >= 0; i--) {
      const [base, power] = moves[i];
      inverted.push([base, (4 - power) % 4]);
    }
    return simplifyAdjacent(inverted);
  }

  function invertAlgorithm(alg, includeAufHint = true) {
    return formatMoves(invertMoves(parseAlgorithm(alg, includeAufHint)));
  }

  function generateSetupScramble(alg, randomAuf = false) {
    let inv = invertMoves(parseAlgorithm(alg, true));
    let auf = "";
    if (randomAuf) {
      auf = AUF_OPTIONS[Math.floor(Math.random() * AUF_OPTIONS.length)];
      if (auf) {
        inv = simplifyAdjacent(inv.concat(parseAlgorithm(auf, true)));
      }
    }
    return {
      setup: formatMoves(inv),
      auf,
      move_count: inv.length,
    };
  }

  /* ---- Weakness scoring & selector (mirrors zb_engine/scheduler.py) ---- */

  function parseIsoDate(ts) {
    if (!ts) return null;
    const d = new Date(ts);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  function computeWeakness(progress, globalAvgMs = null, now = new Date()) {
    const attempts = progress ? Number(progress.attempts || 0) : 0;
    if (!progress || attempts === 0) {
      return {
        status: "new",
        weakness_score: 50.0,
        success_rate: 0.0,
        avg_time_ms: null,
        days_since_practiced: null,
        breakdown: { accuracy: 0.0, speed: 0.0, consistency: 0.0, recency: 0.0 },
      };
    }

    const successes = Number(progress.successes || 0);
    const confidence = Number(progress.confidence || 0);
    const recentTimes = (progress.recent_times || [])
      .map((t) => Math.trunc(Number(t)))
      .filter((t) => Number.isFinite(t) && t > 0);
    let avgTimeMs = progress.avg_time_ms;
    if ((avgTimeMs === null || avgTimeMs === undefined) && recentTimes.length > 0) {
      avgTimeMs = recentTimes.reduce((a, b) => a + b, 0) / recentTimes.length;
    }

    const successRate = successes / attempts;
    const accuracyComp = clamp((1.0 - successRate) * 100.0);

    let speedComp = 50.0;
    if (avgTimeMs !== null && avgTimeMs !== undefined && globalAvgMs !== null && globalAvgMs > 0) {
      const ratio = Number(avgTimeMs) / Number(globalAvgMs);
      speedComp = clamp(((ratio - 0.7) / 1.1) * 100.0);
    }

    let consistencyComp = 50.0;
    if (recentTimes.length >= 2 && avgTimeMs !== null && avgTimeMs > 0) {
      const mean = recentTimes.reduce((a, b) => a + b, 0) / recentTimes.length;
      const variance =
        recentTimes.reduce((acc, t) => acc + (t - mean) * (t - mean), 0) / recentTimes.length;
      const cv = Math.sqrt(variance) / mean;
      consistencyComp = clamp((cv / 0.6) * 100.0);
    }

    let daysSince = null;
    let recencyComp = 50.0;
    const lastDt = parseIsoDate(progress.last_practiced);
    if (lastDt !== null) {
      daysSince = Math.max(0.0, (now.getTime() - lastDt.getTime()) / 86400000.0);
      recencyComp = clamp(daysSince * 10.0);
    }

    const weaknessScore = round1(
      ACCURACY_WEIGHT * accuracyComp +
        SPEED_WEIGHT * speedComp +
        CONSISTENCY_WEIGHT * consistencyComp +
        RECENCY_WEIGHT * recencyComp
    );

    let status;
    if (confidence >= 4 || (attempts >= 5 && successRate >= 0.85 && weaknessScore < 30.0)) {
      status = "mastered";
    } else if (weaknessScore >= 55.0 || successRate < 0.7) {
      status = "weak";
    } else {
      status = "learning";
    }

    return {
      status,
      weakness_score: weaknessScore,
      success_rate: round4(successRate),
      avg_time_ms: avgTimeMs !== null && avgTimeMs !== undefined ? round1(Number(avgTimeMs)) : null,
      days_since_practiced: daysSince !== null ? round1(daysSince) : null,
      breakdown: {
        accuracy: round1(accuracyComp),
        speed: round1(speedComp),
        consistency: round1(consistencyComp),
        recency: round1(recencyComp),
      },
    };
  }

  function pickNextCase(cases, metricsById, order = "weighted", excludeId = null) {
    if (!cases || cases.length === 0) return null;
    if (order !== "weighted" && order !== "random" && order !== "sequential") {
      throw new Error(`Invalid selection order '${order}'.`);
    }

    if (order === "sequential") {
      if (!excludeId) return cases[0];
      const idx = cases.findIndex((c) => c.id === excludeId);
      return idx === -1 ? cases[0] : cases[(idx + 1) % cases.length];
    }

    const pool = excludeId && cases.length > 1 ? cases.filter((c) => c.id !== excludeId) : cases;
    if (order === "random") {
      return pool[Math.floor(Math.random() * pool.length)];
    }

    const weights = pool.map((item) => {
      const m = metricsById[item.id];
      const score = m ? Number(m.weakness_score) : 50.0;
      const status = m ? m.status : "new";
      const bonus = status === "weak" ? 25.0 : status === "new" ? 15.0 : 0.0;
      return Math.max(5.0, score + bonus);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let r = Math.random() * total;
    for (let i = 0; i < pool.length; i++) {
      r -= weights[i];
      if (r <= 0) return pool[i];
    }
    return pool[pool.length - 1];
  }

  /* ---- localStorage persistence (mirrors zb_web/storage.py) ---- */

  function createMemoryStorage() {
    const map = Object.create(null);
    return {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null),
      setItem: (k, v) => {
        map[k] = String(v);
      },
      removeItem: (k) => {
        delete map[k];
      },
    };
  }

  function detectStorage() {
    try {
      if (typeof root.localStorage !== "undefined" && root.localStorage !== null) {
        const probe = "__zb_probe__";
        root.localStorage.setItem(probe, "1");
        root.localStorage.removeItem(probe);
        return root.localStorage;
      }
    } catch (_err) {
      // Fallback to in-memory storage (e.g., restricted private mode).
    }
    return createMemoryStorage();
  }

  let storage = detectStorage();
  let catalogCache = null;
  let caseIndex = Object.create(null);

  function emptyStore() {
    return {
      version: 1,
      cases: {},
      practice_days: [],
      time_sum_ms: 0,
      time_count: 0,
    };
  }

  function defaultRow() {
    return {
      attempts: 0,
      successes: 0,
      confidence: 0,
      preferred_alg_idx: 0,
      custom_alg: "",
      notes: "",
      first_learned: null,
      last_practiced: null,
      recent_times: [],
    };
  }

  function loadState() {
    try {
      const raw = storage.getItem(STORAGE_KEY);
      if (!raw) return emptyStore();
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || typeof parsed.cases !== "object") {
        return emptyStore();
      }
      return {
        version: 1,
        cases: parsed.cases || {},
        practice_days: Array.isArray(parsed.practice_days) ? parsed.practice_days : [],
        time_sum_ms: Number(parsed.time_sum_ms) || 0,
        time_count: Number(parsed.time_count) || 0,
      };
    } catch (_err) {
      return emptyStore();
    }
  }

  function saveState(st) {
    storage.setItem(STORAGE_KEY, JSON.stringify(st));
  }

  function toPublicProgress(caseId, row) {
    const r = row || defaultRow();
    const recent = Array.isArray(r.recent_times) ? r.recent_times : [];
    const avgMs = recent.length > 0 ? round1(recent.reduce((a, b) => a + b, 0) / recent.length) : null;
    return {
      case_id: caseId,
      attempts: Number(r.attempts || 0),
      successes: Number(r.successes || 0),
      confidence: Number(r.confidence || 0),
      preferred_alg_idx: Number(r.preferred_alg_idx || 0),
      custom_alg: String(r.custom_alg || ""),
      notes: String(r.notes || ""),
      first_learned: r.first_learned || null,
      last_practiced: r.last_practiced || null,
      recent_times: recent,
      avg_time_ms: avgMs,
    };
  }

  function getGlobalAvgMs(st) {
    if (st.time_count > 0 && st.time_sum_ms > 0) {
      return st.time_sum_ms / st.time_count;
    }
    return null;
  }

  function isoDay(d) {
    return d.toISOString().slice(0, 10);
  }

  function prevIsoDay(dayStr) {
    const dt = new Date(dayStr + "T00:00:00Z");
    dt.setUTCDate(dt.getUTCDate() - 1);
    return isoDay(dt);
  }

  function computeStreak(st, todayStr) {
    if (!st.practice_days || st.practice_days.length === 0) return 0;
    const today = todayStr || isoDay(new Date());
    const daySet = new Set(st.practice_days);
    let cursor;
    if (daySet.has(today)) cursor = today;
    else if (daySet.has(prevIsoDay(today))) cursor = prevIsoDay(today);
    else return 0;

    let streak = 0;
    while (daySet.has(cursor)) {
      streak++;
      cursor = prevIsoDay(cursor);
    }
    return streak;
  }

  function activeAlg(c, prog) {
    if (prog && prog.custom_alg) return prog.custom_alg;
    const algs = c.algorithms;
    const idx = prog ? Number(prog.preferred_alg_idx || 0) : 0;
    return idx >= 0 && idx < algs.length ? algs[idx] : algs[0];
  }

  function enrichCase(c, row, globalAvgMs) {
    const prog = toPublicProgress(c.id, row);
    const metrics = computeWeakness(prog, globalAvgMs);
    return Object.assign({}, c, {
      active_alg: activeAlg(c, prog),
      progress: prog,
      metrics,
    });
  }

  function recordAttempt(caseId, success, timeMs = null, confidence = null, _auf = "", now = new Date()) {
    const st = loadState();
    const row = Object.assign(defaultRow(), st.cases[caseId] || {});
    const nowIso = now.toISOString();
    const day = isoDay(now);

    let cleanTime = null;
    if (timeMs !== null && timeMs !== undefined) {
      const t = Math.trunc(Number(timeMs));
      if (!Number.isFinite(t) || t < 0) throw new Error("time_ms must be non-negative.");
      cleanTime = t > 0 ? t : null;
    }

    if (confidence !== null && confidence !== undefined) {
      const cv = Math.trunc(Number(confidence));
      if (!Number.isFinite(cv) || cv < 0 || cv > 5) {
        throw new Error("confidence must be between 0 and 5.");
      }
      row.confidence = cv;
    }

    row.attempts += 1;
    if (success) row.successes += 1;
    if (!row.first_learned && (success || row.confidence >= 3)) {
      row.first_learned = nowIso;
    }
    row.last_practiced = nowIso;
    if (cleanTime !== null) {
      row.recent_times = [cleanTime].concat(row.recent_times || []).slice(0, 20);
      st.time_sum_ms += cleanTime;
      st.time_count += 1;
    }

    if (!st.practice_days.includes(day)) {
      st.practice_days.push(day);
      st.practice_days.sort();
    }
    st.cases[caseId] = row;
    saveState(st);
    return { st, row };
  }

  function updateCasePrefs(caseId, opts = {}) {
    const st = loadState();
    const row = Object.assign(defaultRow(), st.cases[caseId] || {});
    const nowIso = new Date().toISOString();

    if (opts.confidence !== null && opts.confidence !== undefined) {
      const cv = Math.trunc(Number(opts.confidence));
      if (!Number.isFinite(cv) || cv < 0 || cv > 5) {
        throw new Error("confidence must be between 0 and 5.");
      }
      row.confidence = cv;
    }
    if (opts.preferred_alg_idx !== null && opts.preferred_alg_idx !== undefined) {
      const iv = Math.trunc(Number(opts.preferred_alg_idx));
      if (!Number.isFinite(iv) || iv < 0) {
        throw new Error("preferred_alg_idx must be non-negative.");
      }
      row.preferred_alg_idx = iv;
    }
    if (opts.custom_alg !== null && opts.custom_alg !== undefined) {
      row.custom_alg = String(opts.custom_alg).trim();
    }
    if (opts.notes !== null && opts.notes !== undefined) {
      row.notes = String(opts.notes);
    }
    if (!row.first_learned && row.confidence >= 3) {
      row.first_learned = nowIso;
    }

    st.cases[caseId] = row;
    saveState(st);
    return { st, row };
  }

  function getDashboard(catalog) {
    const st = loadState();
    const globalAvgMs = getGlobalAvgMs(st);
    const streakDays = computeStreak(st);
    const counts = { mastered: 0, learning: 0, weak: 0, new: 0 };
    let totalAttempts = 0;
    let totalSuccesses = 0;
    const zbllSets = Object.create(null);
    const zblsCats = Object.create(null);
    const weakCandidates = [];

    for (const c of catalog.cases) {
      const row = st.cases[c.id];
      const prog = toPublicProgress(c.id, row);
      const metrics = computeWeakness(prog, globalAvgMs);
      counts[metrics.status] += 1;
      totalAttempts += prog.attempts;
      totalSuccesses += prog.successes;

      const map = c.type === "ZBLL" ? zbllSets : zblsCats;
      if (!map[c.group]) {
        map[c.group] = {
          group: c.group,
          total: 0,
          mastered: 0,
          learning: 0,
          weak: 0,
          new: 0,
        };
      }
      map[c.group].total += 1;
      map[c.group][metrics.status] += 1;

      if (prog.attempts > 0) {
        weakCandidates.push({
          id: c.id,
          type: c.type,
          group: c.group,
          subgroup: c.subgroup,
          name: c.name,
          image: c.image,
          attempts: prog.attempts,
          success_rate: metrics.success_rate,
          avg_time_ms: metrics.avg_time_ms,
          weakness_score: metrics.weakness_score,
          status: metrics.status,
          last_practiced: prog.last_practiced,
        });
      }
    }

    weakCandidates.sort((a, b) => {
      if (b.weakness_score !== a.weakness_score) return b.weakness_score - a.weakness_score;
      return a.success_rate - b.success_rate;
    });

    const overallAccuracy =
      totalAttempts > 0 ? round1((totalSuccesses / totalAttempts) * 100.0) : 0.0;
    const zbllOrder = catalog.meta.zbll_groups.map((g) => g.group);
    const zblsOrder = catalog.meta.zbls_groups.map((g) => g.group);

    return {
      summary: {
        total_cases: catalog.cases.length,
        mastered: counts.mastered,
        learning: counts.learning,
        weak: counts.weak,
        new: counts.new,
        learned: counts.mastered + counts.learning,
        total_attempts: totalAttempts,
        overall_success_rate: overallAccuracy,
        global_avg_ms: globalAvgMs !== null ? round1(globalAvgMs) : null,
        streak_days: streakDays,
      },
      zbll_sets: zbllOrder.filter((g) => zbllSets[g]).map((g) => zbllSets[g]),
      zbls_categories: zblsOrder.filter((g) => zblsCats[g]).map((g) => zblsCats[g]),
      weak_cases: weakCandidates.slice(0, 20),
    };
  }

  function exportData() {
    return JSON.stringify(loadState(), null, 2);
  }

  function importData(rawText) {
    let parsed;
    try {
      parsed = JSON.parse(String(rawText));
    } catch (_err) {
      throw new Error("Invalid JSON backup file.");
    }
    if (!parsed || typeof parsed !== "object" || !parsed.cases || typeof parsed.cases !== "object") {
      throw new Error("Backup JSON must contain a 'cases' object.");
    }

    const next = emptyStore();
    const daySet = new Set(Array.isArray(parsed.practice_days) ? parsed.practice_days.map(String) : []);
    let timeSum = 0;
    let timeCount = 0;

    for (const [cid, raw] of Object.entries(parsed.cases)) {
      if (!raw || typeof raw !== "object") continue;
      const attempts = Math.max(0, Math.trunc(Number(raw.attempts) || 0));
      const successes = Math.min(attempts, Math.max(0, Math.trunc(Number(raw.successes) || 0)));
      const confidence = Math.min(5, Math.max(0, Math.trunc(Number(raw.confidence) || 0)));
      const prefIdx = Math.max(0, Math.trunc(Number(raw.preferred_alg_idx) || 0));
      const recent = (Array.isArray(raw.recent_times) ? raw.recent_times : [])
        .map((t) => Math.trunc(Number(t)))
        .filter((t) => Number.isFinite(t) && t > 0)
        .slice(0, 20);
      for (const t of recent) {
        timeSum += t;
        timeCount += 1;
      }
      if (raw.last_practiced && typeof raw.last_practiced === "string" && raw.last_practiced.length >= 10) {
        daySet.add(raw.last_practiced.slice(0, 10));
      }
      next.cases[cid] = {
        attempts,
        successes,
        confidence,
        preferred_alg_idx: prefIdx,
        custom_alg: String(raw.custom_alg || "").trim(),
        notes: String(raw.notes || ""),
        first_learned: raw.first_learned || null,
        last_practiced: raw.last_practiced || null,
        recent_times: recent,
      };
    }

    const explicitSum = Number(parsed.time_sum_ms);
    const explicitCount = Number(parsed.time_count);
    if (Number.isFinite(explicitSum) && explicitSum > 0 && Number.isFinite(explicitCount) && explicitCount > 0) {
      next.time_sum_ms = explicitSum;
      next.time_count = Math.trunc(explicitCount);
    } else {
      next.time_sum_ms = timeSum;
      next.time_count = timeCount;
    }
    next.practice_days = Array.from(daySet).sort();
    saveState(next);
    return { imported_cases: Object.keys(next.cases).length };
  }

  function resetData() {
    saveState(emptyStore());
  }

  /* ---- Catalog loader & API router ---- */

  function setCatalog(cat) {
    catalogCache = cat;
    caseIndex = Object.create(null);
    for (const c of cat.cases) {
      caseIndex[c.id] = c;
    }
  }

  async function loadCatalog() {
    if (catalogCache) return catalogCache;
    const resp = await fetch("data/zb_catalog.json");
    if (!resp.ok) {
      throw new Error(`Failed to load catalog (${resp.status}).`);
    }
    const cat = await resp.json();
    setCatalog(cat);
    return cat;
  }

  function parseQuery(qs) {
    const out = Object.create(null);
    if (!qs) return out;
    for (const part of qs.split("&")) {
      if (!part) continue;
      const eq = part.indexOf("=");
      const k = decodeURIComponent(eq === -1 ? part : part.slice(0, eq));
      const v = decodeURIComponent((eq === -1 ? "" : part.slice(eq + 1)).replace(/\+/g, " "));
      if (!out[k]) out[k] = [];
      out[k].push(v);
    }
    return out;
  }

  function buildEnrichedList(catalog, filters) {
    const st = loadState();
    const globalAvg = getGlobalAvgMs(st);
    const tf = String(filters.type || "").trim().toUpperCase();
    const q = String(filters.query || "").trim().toLowerCase();
    const out = [];
    const metricsById = Object.create(null);

    for (const c of catalog.cases) {
      if (tf && tf !== "ALL" && c.type !== tf) continue;
      if (filters.groups && !filters.groups.has(c.group)) continue;
      if (filters.subgroups && !filters.subgroups.has(c.subgroup)) continue;
      const enriched = enrichCase(c, st.cases[c.id], globalAvg);
      if (filters.statuses && !filters.statuses.has(enriched.metrics.status)) continue;
      if (q) {
        const hay = [
          c.id,
          c.name,
          c.group,
          c.subgroup,
          enriched.active_alg,
          c.algorithms.join(" "),
          enriched.progress.notes,
        ]
          .join(" ")
          .toLowerCase();
        if (!hay.includes(q)) continue;
      }
      out.push(enriched);
      metricsById[c.id] = enriched.metrics;
    }
    return { cases: out, metricsById, globalAvg };
  }

  async function handle(url, options = {}) {
    const catalog = await loadCatalog();
    const method = String(options.method || "GET").toUpperCase();
    const cleaned = String(url).replace(/^\/+/, "");
    const qIdx = cleaned.indexOf("?");
    const path = "/" + (qIdx === -1 ? cleaned : cleaned.slice(0, qIdx));
    const qs = parseQuery(qIdx === -1 ? "" : cleaned.slice(qIdx + 1));
    const body = options.body ? JSON.parse(options.body) : {};

    if (method === "GET" && path === "/api/health") {
      return { status: "ok", version: APP_VERSION, total_cases: catalog.cases.length };
    }

    if (method === "GET" && path === "/api/catalog") {
      const toSet = (arr) => {
        const s = new Set((arr || []).filter((x) => x && x !== "all"));
        return s.size > 0 ? s : null;
      };
      const { cases } = buildEnrichedList(catalog, {
        type: (qs.type || [""])[0],
        groups: toSet(qs.group),
        subgroups: toSet(qs.subgroup),
        statuses: toSet(qs.status),
        query: (qs.q || [""])[0],
      });
      return { meta: catalog.meta, cases };
    }

    if (method === "GET" && path === "/api/dashboard") {
      return getDashboard(catalog);
    }

    if (method === "POST" && path === "/api/drill/next") {
      const caseId = body.case_id ? String(body.case_id) : "";
      const randomAuf = Boolean(body.random_auf);
      let chosen = null;
      let poolSize = 0;

      if (caseId) {
        const base = caseIndex[caseId];
        if (!base) throw new Error(`Unknown case_id: ${caseId}`);
        const st = loadState();
        chosen = enrichCase(base, st.cases[base.id], getGlobalAvgMs(st));
        poolSize = 1;
      } else {
        const toSet = (arr) => {
          const s = new Set((arr || []).filter(Boolean).map(String));
          return s.size > 0 ? s : null;
        };
        const { cases: pool, metricsById } = buildEnrichedList(catalog, {
          type: String(body.type || "all"),
          groups: toSet(body.groups),
          subgroups: toSet(body.subgroups),
          statuses: toSet(body.statuses),
        });
        if (pool.length === 0) {
          throw new Error("No cases match the selected filters.");
        }
        chosen = pickNextCase(
          pool,
          metricsById,
          String(body.order || "weighted"),
          body.exclude_id ? String(body.exclude_id) : null
        );
        poolSize = pool.length;
      }

      return {
        case: chosen,
        scramble: generateSetupScramble(chosen.active_alg, randomAuf),
        pool_size: poolSize,
      };
    }

    if (method === "POST" && path === "/api/attempts") {
      const caseId = String(body.case_id || "").trim();
      const base = caseIndex[caseId];
      if (!base) throw new Error(`Unknown case_id: '${caseId}'`);
      if (typeof body.success !== "boolean") throw new Error("'success' must be a boolean.");
      const { st, row } = recordAttempt(caseId, body.success, body.time_ms, body.confidence, body.auf);
      return { case: enrichCase(base, row, getGlobalAvgMs(st)) };
    }

    if (method === "POST" && path === "/api/cases/prefs") {
      const caseId = String(body.case_id || "").trim();
      const base = caseIndex[caseId];
      if (!base) throw new Error(`Unknown case_id: '${caseId}'`);
      let customAlg = body.custom_alg;
      if (customAlg !== null && customAlg !== undefined) {
        customAlg = String(customAlg).trim();
        if (customAlg) invertAlgorithm(customAlg);
      }
      let prefIdx = body.preferred_alg_idx;
      if (prefIdx !== null && prefIdx !== undefined) {
        const idxInt = Math.trunc(Number(prefIdx));
        if (!Number.isFinite(idxInt) || idxInt < 0 || idxInt >= base.algorithms.length) {
          throw new Error("preferred_alg_idx is out of range for this case.");
        }
        prefIdx = idxInt;
      }
      const { st, row } = updateCasePrefs(caseId, {
        confidence: body.confidence,
        preferred_alg_idx: prefIdx,
        custom_alg: customAlg,
        notes: body.notes,
      });
      const enriched = enrichCase(base, row, getGlobalAvgMs(st));
      return {
        case: enriched,
        scramble: generateSetupScramble(enriched.active_alg, false),
      };
    }

    throw new Error(`Not found: ${method} ${path}`);
  }

  root.ZBStaticAPI = {
    handle,
    exportData,
    importData,
    resetData,
    _internals: {
      parseAlgorithm,
      invertAlgorithm,
      generateSetupScramble,
      computeWeakness,
      pickNextCase,
      setCatalog,
      setStorage: (s) => {
        storage = s;
      },
      loadState,
    },
  };
})();
