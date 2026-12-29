/* Frontend controller for the offline ZB Coach with separate ZBLL and ZBLS tabs. */
(function () {
  "use strict";

  const state = {
    tab: "zbll-trainer",
    meta: null,
    trainer: {
      ZBLL: {
        groups: new Set(),
        subgroup: "",
        status: "",
        order: "weighted",
        randomAuf: true,
        currentCase: null,
        currentScramble: null,
        poolSize: null,
        revealed: false,
      },
      ZBLS: {
        groups: new Set(),
        subgroup: "",
        status: "",
        order: "weighted",
        randomAuf: false,
        currentCase: null,
        currentScramble: null,
        poolSize: null,
        revealed: false,
      },
    },
    catalog: {
      ZBLL: { group: "all", subgroup: "all", status: "all", q: "" },
      ZBLS: { group: "all", subgroup: "all", status: "all", q: "" },
    },
    timerRunning: false,
    timerStartMs: 0,
    elapsedMs: 0,
    timerHandle: null,
    modalCase: null,
    catalogSearchTimer: null,
  };

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function isTrainerTab(tab) {
    return tab === "zbll-trainer" || tab === "zbls-trainer";
  }

  function isCatalogTab(tab) {
    return tab === "zbll-catalog" || tab === "zbls-catalog";
  }

  function activeTrainerType() {
    return state.tab === "zbls-trainer" ? "ZBLS" : "ZBLL";
  }

  function activeCatalogType() {
    return state.tab === "zbls-catalog" ? "ZBLS" : "ZBLL";
  }

  function currentTrainer() {
    return state.trainer[activeTrainerType()];
  }

  function currentCatalogFilters() {
    return state.catalog[activeCatalogType()];
  }

  function escapeHtml(text) {
    return String(text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.classList.remove("hidden");
    window.clearTimeout(showToast._t);
    showToast._t = window.setTimeout(() => els.toast.classList.add("hidden"), 2200);
  }

  const IS_STATIC = Boolean(window.ZB_STATIC_MODE && window.ZBStaticAPI);

  function diagramDataUri(item, algOverride) {
    if (!window.ZBCubeSVG || !item) return "";
    const candidates = [algOverride, item.active_alg, item.algorithms?.[0]].filter(Boolean);
    for (const alg of candidates) {
      try {
        return window.ZBCubeSVG.renderCaseDataUri(item.type, alg);
      } catch (_err) {
        // Try fallback algorithm if an override fails to parse.
      }
    }
    return "";
  }

  async function apiJson(url, options) {
    if (IS_STATIC) {
      return await window.ZBStaticAPI.handle(url, options);
    }
    const resp = await fetch(url, options);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data.error || `Request failed (${resp.status})`);
    }
    return data;
  }

  function formatMs(ms) {
    if (ms === null || ms === undefined) return "—";
    return `${(ms / 1000).toFixed(2)}s`;
  }

  function setTrainerError(msg) {
    if (!msg) {
      els.trainerError.textContent = "";
      els.trainerError.classList.add("hidden");
    } else {
      els.trainerError.textContent = msg;
      els.trainerError.classList.remove("hidden");
    }
  }

  /* Timer */
  function updateTimerUI() {
    const total = state.timerRunning ? state.elapsedMs + (performance.now() - state.timerStartMs) : state.elapsedMs;
    els.drillTimer.textContent = `${(total / 1000).toFixed(2)}s`;
    els.drillTimerToggle.textContent = state.timerRunning ? "Stop (Space)" : "Start (Space)";
  }

  function toggleTimer() {
    if (state.timerRunning) {
      state.elapsedMs += performance.now() - state.timerStartMs;
      state.timerRunning = false;
      window.cancelAnimationFrame(state.timerHandle);
      state.timerHandle = null;
    } else {
      state.timerStartMs = performance.now();
      state.timerRunning = true;
      const tick = () => {
        if (!state.timerRunning) return;
        updateTimerUI();
        state.timerHandle = window.requestAnimationFrame(tick);
      };
      state.timerHandle = window.requestAnimationFrame(tick);
    }
    updateTimerUI();
  }

  function resetTimer() {
    if (state.timerRunning) {
      state.timerRunning = false;
      window.cancelAnimationFrame(state.timerHandle);
      state.timerHandle = null;
    }
    state.elapsedMs = 0;
    updateTimerUI();
  }

  /* Meta / Header */
  function groupsForType(type) {
    if (!state.meta) return [];
    return type === "ZBLS" ? state.meta.zbls_groups : state.meta.zbll_groups;
  }

  function renderHeaderFromSummary(summary) {
    els.hdrLearned.textContent = `${summary.learned} / ${summary.total_cases} Learned`;
    els.hdrStreak.textContent = `Streak: ${summary.streak_days} d`;
    if (state.meta?.counts) {
      els.tabZbllCount.textContent = `(${state.meta.counts.zbll})`;
      els.tabZblsCount.textContent = `(${state.meta.counts.zbls})`;
    }
  }

  async function refreshHeader() {
    try {
      const dash = await apiJson("/api/dashboard");
      renderHeaderFromSummary(dash.summary);
      return dash;
    } catch (_) {
      return null;
    }
  }

  /* Trainer Filters */
  function syncTrainerControls() {
    const type = activeTrainerType();
    const cfg = state.trainer[type];
    els.trainerGroupsLabel.textContent = type === "ZBLS" ? "ZBLS Categories" : "ZBLL Sets";
    els.trainerSubgroupLabel.textContent = type === "ZBLS" ? "F2L Case" : "COLL Subgroup";
    els.trainerStatus.value = cfg.status;
    els.trainerOrder.value = cfg.order;
    els.trainerRandomAuf.checked = cfg.randomAuf;
    renderTrainerGroupChecks(type);
  }

  function renderTrainerGroupChecks(type) {
    const cfg = state.trainer[type];
    const groups = groupsForType(type);
    const validNames = new Set(groups.map((g) => g.group));
    for (const selected of Array.from(cfg.groups)) {
      if (!validNames.has(selected)) cfg.groups.delete(selected);
    }
    els.trainerGroups.innerHTML = "";
    groups.forEach((g) => {
      const label = document.createElement("label");
      label.className = "group-check";
      const checked = cfg.groups.has(g.group);
      label.innerHTML = `<input type="checkbox" ${checked ? "checked" : ""}><span>${escapeHtml(g.group)} (${g.count})</span>`;
      const input = label.querySelector("input");
      input.addEventListener("change", () => {
        if (input.checked) cfg.groups.add(g.group);
        else cfg.groups.delete(g.group);
        renderTrainerSubgroups(type);
      });
      els.trainerGroups.appendChild(label);
    });
    renderTrainerSubgroups(type);
  }

  function renderTrainerSubgroups(type) {
    const cfg = state.trainer[type];
    const groups = groupsForType(type).filter(
      (g) => cfg.groups.size === 0 || cfg.groups.has(g.group)
    );
    els.trainerSubgroup.innerHTML = `<option value="">All subgroups</option>`;
    const seen = new Set();
    groups.forEach((g) => {
      g.subgroups.forEach((sg) => {
        if (seen.has(sg)) return;
        seen.add(sg);
        const opt = document.createElement("option");
        opt.value = sg;
        opt.textContent = `${g.group} — ${sg}`;
        els.trainerSubgroup.appendChild(opt);
      });
    });
    if (seen.has(cfg.subgroup)) {
      els.trainerSubgroup.value = cfg.subgroup;
    } else {
      cfg.subgroup = "";
      els.trainerSubgroup.value = "";
    }
  }

  /* Trainer Drilling */
  async function loadNextCase(explicitCaseId, targetType) {
    const type = targetType || activeTrainerType();
    const cfg = state.trainer[type];
    resetTimer();
    setTrainerError("");
    const payload = {
      type,
      order: cfg.order,
      random_auf: cfg.randomAuf,
      exclude_id: cfg.currentCase?.id || null,
    };
    if (explicitCaseId) {
      payload.case_id = explicitCaseId;
    } else {
      if (cfg.groups.size > 0) payload.groups = Array.from(cfg.groups);
      if (cfg.subgroup) payload.subgroups = [cfg.subgroup];
      if (cfg.status) payload.statuses = [cfg.status];
    }

    try {
      const data = await apiJson("/api/drill/next", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      cfg.currentCase = data.case;
      cfg.currentScramble = data.scramble;
      cfg.poolSize = data.pool_size;
      cfg.revealed = false;
      if (activeTrainerType() === type && isTrainerTab(state.tab)) {
        renderDrillCard();
      }
    } catch (err) {
      cfg.poolSize = 0;
      setTrainerError(err.message);
      els.drillScramble.textContent = "No matching cases";
      els.trainerPoolReadout.textContent = "Matching cases: 0";
    }
  }

  function renderStars(container, rating, onRate) {
    container.innerHTML = "";
    for (let i = 1; i <= 5; i++) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `star-btn ${i <= rating ? "filled" : ""}`;
      btn.textContent = i <= rating ? "★" : "☆";
      btn.title = `Set confidence ${i}/5`;
      btn.addEventListener("click", () => onRate(i));
      container.appendChild(btn);
    }
  }

  function renderAlgList(container, item, onSelect) {
    container.innerHTML = "";
    const prefIdx = item.progress.preferred_alg_idx || 0;
    const usingCustom = Boolean(item.progress.custom_alg);
    item.algorithms.forEach((alg, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `alg-option ${!usingCustom && idx === prefIdx ? "preferred" : ""}`;
      btn.textContent = alg;
      btn.addEventListener("click", () => onSelect(idx));
      container.appendChild(btn);
    });
  }

  function renderDrillCard() {
    const cfg = currentTrainer();
    const c = cfg.currentCase;
    els.trainerPoolReadout.textContent = cfg.poolSize !== null ? `Matching cases: ${cfg.poolSize}` : "Matching cases: —";
    if (!c) {
      els.drillScramble.textContent = "Loading case…";
      els.solutionArea.classList.add("hidden");
      return;
    }
    const sc = cfg.currentScramble || { setup: "", auf: "", move_count: 0 };
    els.drillScramble.textContent = sc.setup || "(already solved)";
    els.drillMoveCount.textContent = `${sc.move_count} moves`;
    if (sc.auf) {
      els.drillAufBadge.textContent = `AUF: ${sc.auf}`;
      els.drillAufBadge.classList.remove("hidden");
    } else {
      els.drillAufBadge.classList.add("hidden");
    }

    els.revealBtn.textContent = cfg.revealed ? "Hide Solution (R)" : "Show Solution (R)";
    els.solutionArea.classList.toggle("hidden", !cfg.revealed);
    els.caseMetaBadges.innerHTML = `
      <span class="badge badge-normal">${escapeHtml(c.type)}</span>
      <span class="badge">${escapeHtml(c.group)}</span>
      <span class="badge">${escapeHtml(c.subgroup)}</span>
    `;

    els.drillImage.src = diagramDataUri(c, c.active_alg);
    els.drillImage.alt = c.name;
    els.drillCaseName.textContent = c.name;
    els.drillStatusBadge.textContent = c.metrics.status;
    els.drillStatusBadge.className = `badge badge-${c.metrics.status}`;

    const attempts = c.progress.attempts || 0;
    els.drillAttempts.textContent = String(attempts);
    els.drillSuccessRate.textContent = attempts > 0 ? `${Math.round(c.metrics.success_rate * 100)}%` : "—";
    els.drillAvgTime.textContent = formatMs(c.metrics.avg_time_ms);
    els.drillWeakness.textContent = attempts > 0 ? String(c.metrics.weakness_score) : "—";

    renderStars(els.drillStars, c.progress.confidence || 0, async (rating) => {
      try {
        const res = await apiJson("/api/cases/prefs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case_id: c.id, confidence: rating }),
        });
        cfg.currentCase = res.case;
        renderDrillCard();
        refreshHeader();
      } catch (err) {
        setTrainerError(err.message);
      }
    });

    renderAlgList(els.drillAlgs, c, async (idx) => {
      try {
        const res = await apiJson("/api/cases/prefs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case_id: c.id, preferred_alg_idx: idx, custom_alg: "" }),
        });
        cfg.currentCase = res.case;
        cfg.currentScramble = res.scramble;
        renderDrillCard();
        showToast("Preferred algorithm updated");
      } catch (err) {
        setTrainerError(err.message);
      }
    });

    els.drillCustomAlg.value = c.progress.custom_alg || "";
    els.drillNotes.value = c.progress.notes || "";
  }

  async function saveDrillPrefs() {
    const cfg = currentTrainer();
    const c = cfg.currentCase;
    if (!c) return;
    setTrainerError("");
    try {
      const res = await apiJson("/api/cases/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          case_id: c.id,
          custom_alg: els.drillCustomAlg.value,
          notes: els.drillNotes.value,
        }),
      });
      cfg.currentCase = res.case;
      cfg.currentScramble = res.scramble;
      renderDrillCard();
      showToast("Saved algorithm & notes");
    } catch (err) {
      setTrainerError(err.message);
    }
  }

  async function recordAttempt(success) {
    const cfg = currentTrainer();
    const c = cfg.currentCase;
    if (!c) return;
    if (state.timerRunning) toggleTimer();
    const timeMs = state.elapsedMs > 0 ? Math.round(state.elapsedMs) : null;
    try {
      await apiJson("/api/attempts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          case_id: c.id,
          success,
          time_ms: timeMs,
          auf: cfg.currentScramble?.auf || "",
        }),
      });
      showToast(success ? "Logged: Pass" : "Logged: Fail");
      await Promise.all([refreshHeader(), loadNextCase()]);
    } catch (err) {
      setTrainerError(err.message);
    }
  }

  /* Catalog */
  function syncCatalogControls() {
    const type = activeCatalogType();
    const f = state.catalog[type];
    els.catHeading.textContent = type === "ZBLS" ? "ZBLS Catalog" : "ZBLL Catalog";
    populateCatalogGroupFilter(type);
    els.catStatus.value = f.status;
    els.catSearch.value = f.q;
  }

  function populateCatalogGroupFilter(type) {
    const f = state.catalog[type];
    const groups = groupsForType(type);
    els.catGroup.innerHTML = `<option value="all">${type === "ZBLS" ? "All Categories" : "All Sets"}</option>`;
    groups.forEach((g) => {
      const opt = document.createElement("option");
      opt.value = g.group;
      opt.textContent = `${g.group} (${g.count})`;
      els.catGroup.appendChild(opt);
    });
    if (groups.some((g) => g.group === f.group)) {
      els.catGroup.value = f.group;
    } else {
      f.group = "all";
      els.catGroup.value = "all";
    }
    populateCatalogSubgroupFilter(type);
  }

  function populateCatalogSubgroupFilter(type) {
    const f = state.catalog[type];
    const groups = groupsForType(type).filter((g) => f.group === "all" || g.group === f.group);
    els.catSubgroup.innerHTML = `<option value="all">All Subgroups</option>`;
    const seen = new Set();
    groups.forEach((g) => {
      g.subgroups.forEach((sg) => {
        if (seen.has(sg)) return;
        seen.add(sg);
        const opt = document.createElement("option");
        opt.value = sg;
        opt.textContent = sg;
        els.catSubgroup.appendChild(opt);
      });
    });
    if (seen.has(f.subgroup)) {
      els.catSubgroup.value = f.subgroup;
    } else {
      f.subgroup = "all";
      els.catSubgroup.value = "all";
    }
  }

  async function loadCatalogView() {
    const type = activeCatalogType();
    const f = state.catalog[type];
    const params = new URLSearchParams();
    params.set("type", type);
    if (f.group !== "all") params.set("group", f.group);
    if (f.subgroup !== "all") params.set("subgroup", f.subgroup);
    if (f.status !== "all") params.set("status", f.status);
    if (f.q.trim()) params.set("q", f.q.trim());

    try {
      const data = await apiJson(`/api/catalog?${params.toString()}`);
      els.catCount.textContent = `${data.cases.length} cases`;
      els.catGrid.innerHTML = "";
      if (!data.cases.length) {
        els.catGrid.innerHTML = `<div class="muted-sm">No cases match these filters.</div>`;
        return;
      }
      const frag = document.createDocumentFragment();
      data.cases.forEach((item) => {
        const card = document.createElement("div");
        card.className = "case-card";
        const attempts = item.progress.attempts || 0;
        const acc = attempts > 0 ? `${Math.round(item.metrics.success_rate * 100)}%` : "—";
        const stars = "★".repeat(item.progress.confidence || 0) + "☆".repeat(5 - (item.progress.confidence || 0));
        card.innerHTML = `
          <div class="case-card-top">
            <div class="case-thumb"><img src="${escapeHtml(diagramDataUri(item, item.algorithms[0]))}" alt="${escapeHtml(item.name)}" loading="lazy"></div>
            <div>
              <div class="case-card-title">${escapeHtml(item.name)}</div>
              <div class="muted-sm">${escapeHtml(item.subgroup)}</div>
              <span class="badge badge-${escapeHtml(item.metrics.status)}">${escapeHtml(item.metrics.status)}</span>
            </div>
          </div>
          <div class="case-card-alg">${escapeHtml(item.active_alg)}</div>
          <div class="case-card-foot">
            <span>${escapeHtml(acc)} (${attempts})</span>
            <span style="color:#facc15">${stars}</span>
          </div>
        `;
        card.addEventListener("click", () => openCaseModal(item));
        frag.appendChild(card);
      });
      els.catGrid.appendChild(frag);
    } catch (err) {
      showToast(`Catalog error: ${err.message}`);
    }
  }

  /* Modal */
  function openCaseModal(item) {
    state.modalCase = item;
    els.modalTitle.textContent = item.name;
    els.modalImage.src = diagramDataUri(item, item.active_alg);
    els.modalImage.alt = item.name;
    els.modalTypeBadge.textContent = `${item.type} · ${item.subgroup}`;
    els.modalStatusBadge.textContent = item.metrics.status;
    els.modalStatusBadge.className = `badge badge-${item.metrics.status}`;
    els.modalCustomAlg.value = item.progress.custom_alg || "";
    els.modalNotes.value = item.progress.notes || "";
    els.modalError.classList.add("hidden");

    renderStars(els.modalStars, item.progress.confidence || 0, async (rating) => {
      try {
        const res = await apiJson("/api/cases/prefs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case_id: item.id, confidence: rating }),
        });
        openCaseModal(res.case);
        loadCatalogView();
        refreshHeader();
      } catch (err) {
        els.modalError.textContent = err.message;
        els.modalError.classList.remove("hidden");
      }
    });

    renderAlgList(els.modalAlgs, item, async (idx) => {
      try {
        const res = await apiJson("/api/cases/prefs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ case_id: item.id, preferred_alg_idx: idx, custom_alg: "" }),
        });
        openCaseModal(res.case);
        loadCatalogView();
        showToast("Preferred algorithm updated");
      } catch (err) {
        els.modalError.textContent = err.message;
        els.modalError.classList.remove("hidden");
      }
    });

    els.caseModal.classList.remove("hidden");
  }

  function closeCaseModal() {
    els.caseModal.classList.add("hidden");
    state.modalCase = null;
  }

  async function saveModalPrefs() {
    if (!state.modalCase) return;
    els.modalError.classList.add("hidden");
    try {
      const res = await apiJson("/api/cases/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          case_id: state.modalCase.id,
          custom_alg: els.modalCustomAlg.value,
          notes: els.modalNotes.value,
        }),
      });
      openCaseModal(res.case);
      loadCatalogView();
      showToast("Saved changes");
    } catch (err) {
      els.modalError.textContent = err.message;
      els.modalError.classList.remove("hidden");
    }
  }

  /* Dashboard */
  function renderProgressBars(container, items, type) {
    container.innerHTML = "";
    items.forEach((g) => {
      const row = document.createElement("div");
      row.className = "bar-row";
      const mPct = (g.mastered / g.total) * 100;
      const lPct = (g.learning / g.total) * 100;
      const wPct = (g.weak / g.total) * 100;
      row.innerHTML = `
        <div class="bar-head">
          <strong>${escapeHtml(g.group)}</strong>
          <span class="mono muted-sm">${g.mastered} mastered · ${g.learning} learning · ${g.weak} weak / ${g.total}</span>
        </div>
        <div class="bar-track">
          <div class="bar-seg-mastered" style="width:${mPct.toFixed(1)}%"></div>
          <div class="bar-seg-learning" style="width:${lPct.toFixed(1)}%"></div>
          <div class="bar-seg-weak" style="width:${wPct.toFixed(1)}%"></div>
        </div>
      `;
      row.addEventListener("click", () => {
        const cfg = state.trainer[type];
        cfg.groups = new Set([g.group]);
        cfg.subgroup = "";
        cfg.status = "";
        const targetTab = type === "ZBLS" ? "zbls-trainer" : "zbll-trainer";
        switchTab(targetTab, true);
        loadNextCase(null, type);
      });
      container.appendChild(row);
    });
  }

  async function loadDashboard() {
    const dash = await refreshHeader();
    if (!dash) return;
    const s = dash.summary;
    els.dashLearned.textContent = `${s.learned} / ${s.total_cases}`;
    els.dashMasteredSub.textContent = `${s.mastered} mastered`;
    els.dashAccuracy.textContent = `${s.overall_success_rate}%`;
    els.dashAttemptsSub.textContent = `${s.total_attempts} attempts`;
    els.dashAvgTime.textContent = formatMs(s.global_avg_ms);
    els.dashWeakSub.textContent = `${s.weak} weak cases`;
    els.dashStreak.textContent = `${s.streak_days} d`;

    renderProgressBars(els.dashZbllBars, dash.zbll_sets, "ZBLL");
    renderProgressBars(els.dashZblsBars, dash.zbls_categories, "ZBLS");

    els.dashWeakBody.innerHTML = "";
    if (!dash.weak_cases.length) {
      els.dashWeakBody.innerHTML = `<tr><td colspan="8" class="muted-sm">Practice a few cases in Trainer to populate weakness analysis.</td></tr>`;
      return;
    }
    dash.weak_cases.forEach((wc) => {
      const tr = document.createElement("tr");
      const lastStr = wc.last_practiced ? new Date(wc.last_practiced).toLocaleDateString() : "—";
      tr.innerHTML = `
        <td><strong>${escapeHtml(wc.name)}</strong></td>
        <td>${escapeHtml(wc.type)} · ${escapeHtml(wc.group)}</td>
        <td class="mono"><span class="badge badge-${escapeHtml(wc.status)}">${wc.weakness_score}</span></td>
        <td class="mono">${Math.round(wc.success_rate * 100)}%</td>
        <td class="mono">${formatMs(wc.avg_time_ms)}</td>
        <td class="mono">${wc.attempts}</td>
        <td>${escapeHtml(lastStr)}</td>
        <td><button type="button" class="btn btn-sm">Drill</button></td>
      `;
      tr.querySelector("button").addEventListener("click", () => {
        const targetTab = wc.type === "ZBLS" ? "zbls-trainer" : "zbll-trainer";
        switchTab(targetTab, true);
        loadNextCase(wc.id, wc.type);
      });
      els.dashWeakBody.appendChild(tr);
    });
  }

  /* Navigation */
  function switchTab(tab, skipAutoLoad) {
    resetTimer();
    state.tab = tab;
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    const showTrainer = isTrainerTab(tab);
    const showCatalog = isCatalogTab(tab);
    const showDash = tab === "dashboard";
    els.viewTrainer.classList.toggle("hidden", !showTrainer);
    els.viewCatalog.classList.toggle("hidden", !showCatalog);
    els.viewDashboard.classList.toggle("hidden", !showDash);

    if (showTrainer) {
      setTrainerError("");
      syncTrainerControls();
      const cfg = currentTrainer();
      if (cfg.currentCase) {
        renderDrillCard();
      } else if (!skipAutoLoad) {
        loadNextCase();
      }
    } else if (showCatalog) {
      syncCatalogControls();
      loadCatalogView();
    } else if (showDash) {
      loadDashboard();
    }
  }

  function drillWeakForType(type) {
    const cfg = state.trainer[type];
    cfg.groups.clear();
    cfg.subgroup = "";
    cfg.status = "weak";
    cfg.order = "weighted";
    const targetTab = type === "ZBLS" ? "zbls-trainer" : "zbll-trainer";
    switchTab(targetTab, true);
    loadNextCase(null, type);
  }

  function initElements() {
    els.tabZbllCount = $("tab-zbll-count");
    els.tabZblsCount = $("tab-zbls-count");
    els.hdrLearned = $("hdr-learned");
    els.hdrStreak = $("hdr-streak");
    els.viewTrainer = $("view-trainer");
    els.viewCatalog = $("view-catalog");
    els.viewDashboard = $("view-dashboard");
    els.trainerGroupsLabel = $("trainer-groups-label");
    els.trainerSubgroupLabel = $("trainer-subgroup-label");
    els.trainerGroups = $("trainer-groups");
    els.trainerSubgroup = $("trainer-subgroup");
    els.trainerStatus = $("trainer-status");
    els.trainerOrder = $("trainer-order");
    els.trainerRandomAuf = $("trainer-random-auf");
    els.trainerPoolReadout = $("trainer-pool-readout");
    els.trainerApplyBtn = $("trainer-apply-btn");
    els.trainerError = $("trainer-error");
    els.drillAufBadge = $("drill-auf-badge");
    els.drillMoveCount = $("drill-move-count");
    els.drillScramble = $("drill-scramble");
    els.copySetupBtn = $("copy-setup-btn");
    els.drillTimer = $("drill-timer");
    els.drillTimerToggle = $("drill-timer-toggle");
    els.drillTimerReset = $("drill-timer-reset");
    els.revealBtn = $("reveal-btn");
    els.caseMetaBadges = $("case-meta-badges");
    els.solutionArea = $("solution-area");
    els.drillImage = $("drill-image");
    els.drillCaseName = $("drill-case-name");
    els.drillStatusBadge = $("drill-status-badge");
    els.drillSuccessRate = $("drill-success-rate");
    els.drillAttempts = $("drill-attempts");
    els.drillAvgTime = $("drill-avg-time");
    els.drillWeakness = $("drill-weakness");
    els.drillStars = $("drill-stars");
    els.drillAlgs = $("drill-algs");
    els.drillCustomAlg = $("drill-custom-alg");
    els.drillNotes = $("drill-notes");
    els.drillSavePrefsBtn = $("drill-save-prefs-btn");
    els.btnPass = $("btn-pass");
    els.btnFail = $("btn-fail");
    els.btnNext = $("btn-next");
    els.catHeading = $("cat-heading");
    els.catGroup = $("cat-group");
    els.catSubgroup = $("cat-subgroup");
    els.catStatus = $("cat-status");
    els.catSearch = $("cat-search");
    els.catCount = $("cat-count");
    els.catGrid = $("cat-grid");
    els.dashLearned = $("dash-learned");
    els.dashMasteredSub = $("dash-mastered-sub");
    els.dashAccuracy = $("dash-accuracy");
    els.dashAttemptsSub = $("dash-attempts-sub");
    els.dashAvgTime = $("dash-avg-time");
    els.dashWeakSub = $("dash-weak-sub");
    els.dashStreak = $("dash-streak");
    els.dashZbllBars = $("dash-zbll-bars");
    els.dashZblsBars = $("dash-zbls-bars");
    els.dashWeakBody = $("dash-weak-body");
    els.dashDrillWeakZbllBtn = $("dash-drill-weak-zbll-btn");
    els.dashDrillWeakZblsBtn = $("dash-drill-weak-zbls-btn");
    els.staticStoragePanel = $("static-storage-panel");
    els.staticExportBtn = $("static-export-btn");
    els.staticImportBtn = $("static-import-btn");
    els.staticImportFile = $("static-import-file");
    els.staticResetBtn = $("static-reset-btn");
    els.caseModal = $("case-modal");
    els.modalBackdrop = $("modal-backdrop");
    els.modalClose = $("modal-close");
    els.modalTitle = $("modal-title");
    els.modalImage = $("modal-image");
    els.modalTypeBadge = $("modal-type-badge");
    els.modalStatusBadge = $("modal-status-badge");
    els.modalStars = $("modal-stars");
    els.modalAlgs = $("modal-algs");
    els.modalCustomAlg = $("modal-custom-alg");
    els.modalNotes = $("modal-notes");
    els.modalError = $("modal-error");
    els.modalSaveBtn = $("modal-save-btn");
    els.modalDrillBtn = $("modal-drill-btn");
    els.toast = $("toast");
  }

  function bindEvents() {
    document.querySelectorAll(".tab-btn").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    $("groups-all-btn").addEventListener("click", () => {
      const type = activeTrainerType();
      groupsForType(type).forEach((g) => state.trainer[type].groups.add(g.group));
      renderTrainerGroupChecks(type);
    });
    $("groups-clear-btn").addEventListener("click", () => {
      const type = activeTrainerType();
      state.trainer[type].groups.clear();
      renderTrainerGroupChecks(type);
    });

    els.trainerSubgroup.addEventListener("change", () => {
      currentTrainer().subgroup = els.trainerSubgroup.value;
    });
    els.trainerStatus.addEventListener("change", () => {
      currentTrainer().status = els.trainerStatus.value;
    });
    els.trainerOrder.addEventListener("change", () => {
      currentTrainer().order = els.trainerOrder.value;
    });
    els.trainerRandomAuf.addEventListener("change", () => {
      currentTrainer().randomAuf = els.trainerRandomAuf.checked;
    });

    els.trainerApplyBtn.addEventListener("click", () => loadNextCase());
    els.copySetupBtn.addEventListener("click", async () => {
      const txt = currentTrainer().currentScramble?.setup || "";
      if (!txt) return;
      await navigator.clipboard?.writeText(txt);
      showToast("Setup scramble copied");
    });
    els.drillTimerToggle.addEventListener("click", toggleTimer);
    els.drillTimerReset.addEventListener("click", resetTimer);
    els.revealBtn.addEventListener("click", () => {
      const cfg = currentTrainer();
      cfg.revealed = !cfg.revealed;
      renderDrillCard();
    });
    els.drillSavePrefsBtn.addEventListener("click", saveDrillPrefs);
    els.btnPass.addEventListener("click", () => recordAttempt(true));
    els.btnFail.addEventListener("click", () => recordAttempt(false));
    els.btnNext.addEventListener("click", () => loadNextCase());

    els.catGroup.addEventListener("change", () => {
      const type = activeCatalogType();
      state.catalog[type].group = els.catGroup.value;
      populateCatalogSubgroupFilter(type);
      loadCatalogView();
    });
    els.catSubgroup.addEventListener("change", () => {
      currentCatalogFilters().subgroup = els.catSubgroup.value;
      loadCatalogView();
    });
    els.catStatus.addEventListener("change", () => {
      currentCatalogFilters().status = els.catStatus.value;
      loadCatalogView();
    });
    els.catSearch.addEventListener("input", () => {
      currentCatalogFilters().q = els.catSearch.value;
      window.clearTimeout(state.catalogSearchTimer);
      state.catalogSearchTimer = window.setTimeout(loadCatalogView, 160);
    });

    els.modalBackdrop.addEventListener("click", closeCaseModal);
    els.modalClose.addEventListener("click", closeCaseModal);
    els.modalSaveBtn.addEventListener("click", saveModalPrefs);
    els.modalDrillBtn.addEventListener("click", () => {
      const item = state.modalCase;
      closeCaseModal();
      if (item) {
        const targetTab = item.type === "ZBLS" ? "zbls-trainer" : "zbll-trainer";
        switchTab(targetTab, true);
        loadNextCase(item.id, item.type);
      }
    });

    els.dashDrillWeakZbllBtn.addEventListener("click", () => drillWeakForType("ZBLL"));
    els.dashDrillWeakZblsBtn.addEventListener("click", () => drillWeakForType("ZBLS"));

    if (IS_STATIC && els.staticStoragePanel) {
      els.staticStoragePanel.classList.remove("hidden");
      els.staticExportBtn.addEventListener("click", () => {
        const json = window.ZBStaticAPI.exportData();
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `zb-coach-progress-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        URL.revokeObjectURL(url);
        showToast("Progress exported");
      });
      els.staticImportBtn.addEventListener("click", () => els.staticImportFile.click());
      els.staticImportFile.addEventListener("change", async () => {
        const file = els.staticImportFile.files?.[0];
        els.staticImportFile.value = "";
        if (!file) return;
        try {
          const text = await file.text();
          const res = window.ZBStaticAPI.importData(text);
          await loadDashboard();
          showToast(`Imported ${res.imported_cases} cases`);
        } catch (err) {
          showToast(`Import failed: ${err.message}`);
        }
      });
      els.staticResetBtn.addEventListener("click", async () => {
        if (!window.confirm("Reset all ZB Coach progress stored in this browser?")) return;
        window.ZBStaticAPI.resetData();
        await loadDashboard();
        showToast("Browser progress reset");
      });
    }

    document.addEventListener("keydown", (ev) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (!els.caseModal.classList.contains("hidden")) {
        if (ev.key === "Escape") closeCaseModal();
        return;
      }
      if (!isTrainerTab(state.tab)) return;
      if (ev.key === " ") {
        ev.preventDefault();
        toggleTimer();
      } else if (ev.key === "r" || ev.key === "R") {
        const cfg = currentTrainer();
        cfg.revealed = !cfg.revealed;
        renderDrillCard();
      } else if (ev.key === "1") {
        recordAttempt(true);
      } else if (ev.key === "2") {
        recordAttempt(false);
      } else if (ev.key === "ArrowRight") {
        loadNextCase();
      }
    });
  }

  async function bootstrap() {
    initElements();
    bindEvents();
    const cat = await apiJson("/api/catalog?type=ZBLL&group=T");
    state.meta = cat.meta;
    syncTrainerControls();
    await refreshHeader();
    await loadNextCase();
  }

  document.addEventListener("DOMContentLoaded", bootstrap);
})();
