// Fieldside parent live page (ROADMAP N2). Reads one LiveGame record from the CloudKit public database of
// the Fieldside container with a web API token (no sign-in), refreshes every 5 seconds and counts the clock
// down in between. Link: https://<site>/?g=<game key>  (builds run from Xcode add &env=development).
// No build step: index.html loads this file and CloudKit JS from Apple's CDN.

// ===== CONFIG: the only place to edit =====================================================================
const CONFIG = {
  container: "iCloud.com.kevinbell.fieldside",
  // CloudKit Console → (container) → Tokens & Keys → API Tokens. One per environment.
  apiTokens: {
    production: "3c2a9d3103f97b7a0857453b7bf589dbdba0345520ef0ff2df32e76904e16e63",
    development: "2df4caca1634706bba8d93f89a27d1c2a29ece695872a5a56a5db8d07019b484",
  },
  recordType: "LiveGame",
  refreshMs: 5000,          // while the game is live or scheduled
  finalRefreshMs: 30000,    // after the final (the scorer can still reopen the game)
  maxAgeMs: 7 * 24 * 60 * 60 * 1000, // older than this: "Link expired" (the app deletes them too)
};
// ==========================================================================================================

(function () {
  "use strict";

  const params = new URLSearchParams(location.search);
  const gameKey = (params.get("g") || "").trim();
  const env = params.get("env") === "development" ? "development" : "production";

  const $ = (id) => document.getElementById(id);
  let record = null;        // last good record (plain values)
  let database = null;
  let refreshTimer = null;
  let tickTimer = null;
  let failures = 0;

  // ----- Start ------------------------------------------------------------------------------------------

  if (!/^[A-Za-z0-9]{10,64}$/.test(gameKey)) {
    showMessage("This link has no game in it. Ask the scorer to share the live link again.");
    setStatus("No game", "off");
    return;
  }

  window.addEventListener("cloudkitloaded", start);
  // If CloudKit JS loaded before this listener existed.
  if (window.CloudKit) start();

  let started = false;
  function start() {
    if (started) return;
    started = true;
    const token = CONFIG.apiTokens[env];
    if (!token || token.startsWith("PASTE_")) {
      showMessage("The live page isn't set up yet (missing API token).");
      setStatus("Not set up", "off");
      return;
    }
    try {
      window.CloudKit.configure({
        containers: [{
          containerIdentifier: CONFIG.container,
          apiTokenAuth: { apiToken: token, persist: false },
          environment: env,
        }],
      });
      database = window.CloudKit.getDefaultContainer().publicCloudDatabase;
    } catch (e) {
      showMessage("The live score can't be loaded right now.");
      setStatus("Unavailable", "off");
      return;
    }
    refresh();
    tickTimer = setInterval(renderClock, 250);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) { clearTimeout(refreshTimer); refresh(); }
    });
  }

  // ----- Fetch ------------------------------------------------------------------------------------------

  async function refresh() {
    clearTimeout(refreshTimer);
    let next = CONFIG.refreshMs;
    try {
      const response = await database.fetchRecords([gameKey]);
      if (response.hasErrors) {
        const err = response.errors[0] || {};
        if (err.ckErrorCode === "NOT_FOUND" || err.serverErrorCode === "NOT_FOUND") {
          expired();
          return; // nothing to refresh
        }
        throw err;
      }
      const rec = response.records && response.records[0];
      if (!rec) { expired(); return; }
      record = readRecord(rec);
      failures = 0;
      if (Date.now() - record.updatedAt > CONFIG.maxAgeMs) { expired(); return; }
      render();
      if (record.status === "final") next = CONFIG.finalRefreshMs;
    } catch (e) {
      failures += 1;
      if (record) {
        $("updated").textContent = "Reconnecting…";
      } else if (failures >= 2) {
        showMessage("Can't reach the live score. Trying again…");
        setStatus("Connecting", "off");
      }
      next = Math.min(30000, CONFIG.refreshMs * Math.max(1, failures));
    }
    // Don't poll in a background tab; refresh again when it comes back.
    if (!document.hidden) refreshTimer = setTimeout(refresh, next);
  }

  function readRecord(rec) {
    const f = rec.fields || {};
    const val = (name, fallback) => (f[name] && f[name].value !== undefined && f[name].value !== null ? f[name].value : fallback);
    let goals = [];
    try {
      const parsed = JSON.parse(val("goals", "[]"));
      if (Array.isArray(parsed)) goals = parsed;
    } catch (_) { goals = []; }
    return {
      teamName: String(val("teamName", "Us")),
      teamColor: String(val("teamColor", "#052047")),
      opponent: String(val("opponent", "Opponent")),
      scoreUs: Number(val("scoreUs", 0)) || 0,
      scoreThem: Number(val("scoreThem", 0)) || 0,
      periodLabel: String(val("periodLabel", "")),
      clockRunning: Number(val("clockRunning", 0)) === 1,
      clockRemainingMs: Number(val("clockRemainingMs", 0)) || 0,
      clockSavedAt: Number(val("clockSavedAt", Date.now())) || Date.now(),
      goals: goals,
      status: String(val("status", "live")),
      updatedAt: Number(val("updatedAt", Date.now())) || Date.now(),
    };
  }

  // ----- Render -----------------------------------------------------------------------------------------

  function render() {
    const r = record;
    hideMessage();
    applyTeamColor(r.teamColor);
    $("team").textContent = r.teamName;
    $("opponent").textContent = r.opponent;
    $("score-us").textContent = String(r.scoreUs);
    $("score-them").textContent = String(r.scoreThem);
    document.title = `${r.teamName} ${r.scoreUs}–${r.scoreThem} ${r.opponent}`;

    if (r.status === "final") setStatus("Final", "final");
    else if (r.status === "scheduled") setStatus("Starts soon", "off");
    else setStatus("Live", "live");

    const list = $("goals");
    list.replaceChildren();
    for (const g of r.goals) {
      if (!g || typeof g !== "object") continue;
      const li = document.createElement("li");
      const when = document.createElement("span");
      when.className = "when";
      when.textContent = [g.period, g.clock].filter(Boolean).join(" · ");
      const who = document.createElement("span");
      who.className = "who";
      who.textContent = String(g.scorer || "Goal");
      li.append(when, who);
      if (g.assist) {
        const assist = document.createElement("span");
        assist.className = "assist";
        assist.textContent = "Assist: " + String(g.assist);
        li.append(assist);
      }
      list.append(li);
    }
    $("goals-card").hidden = r.goals.length === 0;

    const t = new Date(r.updatedAt);
    $("updated").textContent = "Updated " + t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
    renderClock();
  }

  /// The clock counts down between refreshes from when the phone saved it (never below zero, never up).
  function renderClock() {
    if (!record) return;
    const r = record;
    if (r.status === "final") {
      $("period").textContent = "";
      $("clock").textContent = "";
      return;
    }
    let left = r.clockRemainingMs;
    if (r.clockRunning) left = Math.max(0, Math.min(left, left - (Date.now() - r.clockSavedAt)));
    $("period").textContent = r.periodLabel;
    $("clock").textContent = r.status === "scheduled" ? "" : formatClock(left);
    $("clock").classList.toggle("paused", !r.clockRunning);
  }

  function formatClock(ms) {
    const s = Math.ceil(Math.max(0, ms) / 1000);
    return String(Math.floor(s / 60)).padStart(2, "0") + ":" + String(s % 60).padStart(2, "0");
  }

  function expired() {
    record = null;
    clearInterval(tickTimer);
    $("score-us").textContent = "–";
    $("score-them").textContent = "–";
    $("period").textContent = "";
    $("clock").textContent = "";
    $("goals-card").hidden = true;
    $("updated").textContent = "";
    setStatus("Link expired", "off");
    showMessage("This live link has expired or the scorer stopped sharing it.");
  }

  function setStatus(text, kind) {
    const el = $("status");
    el.textContent = text;
    el.className = "badge " + kind;
  }

  function showMessage(text) {
    const el = $("message");
    el.textContent = text;
    el.hidden = false;
  }

  function hideMessage() { $("message").hidden = true; }

  /// Team colour for the band, with readable text on top (only a #RRGGBB value is ever used).
  function applyTeamColor(hex) {
    if (!/^#[0-9A-Fa-f]{6}$/.test(hex)) hex = "#052047";
    const n = parseInt(hex.slice(1), 16);
    const channel = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
    const lum = 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
    const root = document.documentElement.style;
    root.setProperty("--team", hex);
    root.setProperty("--on-team", lum > 0.4 ? "#101418" : "#ffffff");
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute("content", hex);
  }
})();
