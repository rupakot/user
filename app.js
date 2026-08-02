(function(){
  "use strict";

  // MY_NAME_KEY: who I am on this device — persists locally, lets me edit my own bets.
  // VIEWING_KEY: whose ledger is currently on screen — defaults to me, can switch to anyone.
  var MY_NAME_KEY = "ledger_my_name_v1";
  var VIEWING_KEY = "ledger_viewing_name_v1";
  var bets = [];
  var editingId = null;
  var editingPreviousStatus = null; // status the bet had before this edit began, so we only celebrate a genuine change into win/loss
  var activeFilter = "all";
  var oddsFormat = "american";
  var currentStatus = "pending";
  var betType = "single"; // "single" or "parlay" — which half of the modal is active
  var legCounter = 0; // ever-incrementing, gives each leg-card a stable unique local id
  var parlayLostByLeg = false; // true the moment any leg is marked Loss — locks overall status to Lost
  var myName = "";
  var viewingName = "";
  var unsubscribeListener = null; // Firestore's live-updates cleanup handle
  var firestoreReady = false;

  function normalizeName(name){
    // "Alex", "alex", " alex " all land on the same ledger document.
    return String(name || "").trim().toLowerCase();
  }

  function isViewingSelf(){
    return normalizeName(viewingName) === normalizeName(myName);
  }

  // ---------- Local identity (who I am on this device) ----------
  function getSavedMyName(){
    try{ return localStorage.getItem(MY_NAME_KEY) || ""; }catch(e){ return ""; }
  }
  function saveMyName(name){
    try{ localStorage.setItem(MY_NAME_KEY, name); return true; }
    catch(e){ console.error("Could not save name — storage may be blocked.", e); return false; }
  }
  function getSavedViewingName(){
    try{ return localStorage.getItem(VIEWING_KEY) || ""; }catch(e){ return ""; }
  }
  function saveViewingName(name){
    try{ localStorage.setItem(VIEWING_KEY, name); }catch(e){ /* non-critical, just a remembered UI pref */ }
  }

  function showIdentityGate(){
    document.getElementById("identityGate").classList.remove("hidden");
    document.getElementById("gateNameInput").value = getSavedMyName();
    document.getElementById("gateNameInput").focus();
  }
  function hideIdentityGate(){
    document.getElementById("identityGate").classList.add("hidden");
  }

  function applyHeaderDisplay(){
    document.getElementById("whoAmI").textContent = myName || "—";
    var viewLabel = document.getElementById("viewingLabel");
    if(isViewingSelf()){
      viewLabel.textContent = "your ledger";
      document.title = (myName || "KDM Calculator") + " — Bet Tracker";
    } else {
      viewLabel.textContent = viewingName + "'s ledger";
      document.title = viewingName + "'s Ledger (viewing) — Bet Tracker";
    }
    // Only the ledger owner can add/edit/delete their own bets.
    var readOnly = !isViewingSelf();
    document.getElementById("openAddBtn").style.display = readOnly ? "none" : "inline-flex";
    document.getElementById("readOnlyBanner").style.display = readOnly ? "flex" : "none";
  }

  function handleGateSave(){
    var name = document.getElementById("gateNameInput").value.trim();
    if(!name){
      document.getElementById("gateNameInput").focus();
      return;
    }
    // Check BEFORE overwriting anything: if nothing was saved yet, this is genuine
    // first-time setup on this device. If something WAS already there, the person
    // used "Not you?" to correct a typo — that's a fix, not an arrival, so it
    // shouldn't replay the welcome moment.
    var isFirstTimeSetup = !getSavedMyName();

    myName = name;
    saveMyName(name);
    viewingName = name;
    saveViewingName(name);
    hideIdentityGate();
    applyHeaderDisplay();
    subscribeToLedger(viewingName);

    if(isFirstTimeSetup) playWelcomeMoment(name, true);
  }

  function playWelcomeMoment(name, isFirstTimeSetup){
    var overlay = document.getElementById("welcomeOverlay");
    document.getElementById("welcomeLead").textContent = isFirstTimeSetup ? "Welcome to your ledger" : "Welcome back";
    document.getElementById("welcomeName").textContent = name;
    overlay.classList.add("showing"); // CSS's .showing{display:flex} is the single source of truth for visibility

    var reducedMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var totalDurationMs = reducedMotion ? 1900 : 3200; // matches the CSS animation timing exactly

    var dismissTimer = setTimeout(dismiss, totalDurationMs);

    function dismiss(){
      clearTimeout(dismissTimer);
      overlay.classList.remove("showing"); // reverts to display:none via the base .welcome-overlay rule
      overlay.removeEventListener("click", dismiss);
    }

    // Tap-to-skip: this greets on every visit now, so it should never be able to
    // block someone who's just here to log a quick bet — one tap gets them through.
    overlay.addEventListener("click", dismiss);
  }

  function initIdentity(){
    myName = getSavedMyName();
    if(!myName){
      showIdentityGate();
      viewingName = "";
      applyHeaderDisplay();
      return;
    }
    viewingName = getSavedViewingName() || myName;
    applyHeaderDisplay();
  }

  // ---------- Viewing switcher (look at someone else's ledger, read-only) ----------
  function switchViewingTo(name){
    name = name.trim();
    if(!name) return;
    viewingName = name;
    saveViewingName(name);
    applyHeaderDisplay();
    subscribeToLedger(viewingName);
    closeSwitcher();
  }

  function openSwitcher(){
    document.getElementById("switcherOverlay").classList.add("open");
    document.getElementById("switcherInput").value = "";
    document.getElementById("switcherError").classList.remove("show");
    document.getElementById("switcherInput").focus();
  }
  function closeSwitcher(){
    document.getElementById("switcherOverlay").classList.remove("open");
  }
  function handleSwitcherSubmit(){
    var name = document.getElementById("switcherInput").value.trim();
    if(!name){
      var err = document.getElementById("switcherError");
      err.textContent = "Type a name to look up.";
      err.classList.add("show");
      return;
    }
    switchViewingTo(name);
  }

  // ---------- Persistence (Firestore — shared, so both of you can see each other's ledgers) ----------
  // Each person's bets live at ledgers/{normalizedName}/bets/{betId}.
  // window.__firebaseDb is set up in the small config block at the bottom of index.html.

  function getBetsCollection(name){
    if(!firestoreReady) return null;
    var db = window.__firebaseDb;
    return db.collection("ledgers").doc(normalizeName(name)).collection("bets");
  }

  function subscribeToLedger(name){
    if(unsubscribeListener){
      unsubscribeListener();
      unsubscribeListener = null;
    }
    if(!firestoreReady){
      renderConnectionError();
      return;
    }
    var col = getBetsCollection(name);
    if(!col) return;

    setLoadingState(true);
    unsubscribeListener = col.onSnapshot(function(snapshot){
      bets = [];
      snapshot.forEach(function(doc){
        var data = doc.data();
        data.id = doc.id;
        bets.push(data);
      });
      setLoadingState(false);
      renderAll();
    }, function(err){
      console.error("Firestore listener error:", err);
      setLoadingState(false);
      showToast("Couldn't reach the shared ledger — check your connection.");
    });
  }

  function setLoadingState(isLoading){
    var el = document.getElementById("syncStatus");
    if(!el) return;
    el.style.display = isLoading ? "inline-flex" : "none";
  }

  function renderConnectionError(){
    var list = document.getElementById("entryList");
    var empty = document.getElementById("emptyState");
    list.innerHTML = "";
    empty.style.display = "block";
    document.getElementById("emptyTitle").textContent = "Can't connect right now";
    document.getElementById("emptyText").textContent = "The shared ledger isn't reachable. Check your internet connection and reload.";
  }

  function saveBetToFirestore(record){
    if(!firestoreReady){
      showToast("Can't save — not connected to the shared ledger.");
      return Promise.reject(new Error("not connected"));
    }
    var col = getBetsCollection(myName);
    var toSave = Object.assign({}, record); // clone — never mutate what the caller passed in
    var id = toSave.id;
    delete toSave.id;
    return col.doc(id).set(toSave); // .set() on a doc id works whether it's new or already exists
  }

  function deleteBetFromFirestore(id){
    if(!firestoreReady) return Promise.reject(new Error("not connected"));
    var col = getBetsCollection(myName);
    return col.doc(id).delete();
  }

  // ---------- Odds math ----------
  // American -> decimal
  function americanToDecimal(a){
    a = parseFloat(a);
    if(isNaN(a)) return null;
    if(a > 0) return 1 + (a / 100);
    if(a < 0) return 1 + (100 / Math.abs(a));
    return null;
  }

  function parseOdds(str, fmt){
    if(str === null || str === undefined || str === "") return null;
    var s = String(str).trim();
    if(fmt === "decimal"){
      var d = parseFloat(s);
      return isNaN(d) ? null : d;
    }
    // american: allow "+150", "150", "-110"
    s = s.replace(/^\+/, "");
    var n = parseFloat(s);
    if(isNaN(n)) return null;
    return americanToDecimal(n);
  }

  function calcPayout(stake, decimalOdds){
    if(!stake || !decimalOdds) return {payout:0, profit:0};
    var payout = stake * decimalOdds;
    var profit = payout - stake;
    return {payout:payout, profit:profit};
  }

  function fmtMoney(n, forceSign){
    var sign = n < 0 ? "-" : (forceSign && n > 0 ? "+" : "");
    var abs = Math.abs(n);
    return sign + "$" + abs.toLocaleString(undefined, {minimumFractionDigits:2, maximumFractionDigits:2});
  }

  function fmtMoneyShort(n, forceSign){
    var sign = n < 0 ? "-" : (forceSign && n > 0 ? "+" : "");
    var abs = Math.abs(n);
    var isWhole = abs % 1 === 0;
    return sign + "$" + abs.toLocaleString(undefined, {minimumFractionDigits: isWhole ? 0 : 2, maximumFractionDigits:2});
  }

  // ---------- Rendering ----------
  function uid(){
    return "b_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2,8);
  }

  function getFilteredBets(){
    var q = document.getElementById("searchInput").value.trim().toLowerCase();
    return bets.filter(function(b){
      if(activeFilter !== "all" && b.status !== activeFilter) return false;
      if(q){
        var hay = (b.matchup + " " + b.pick + " " + b.league).toLowerCase();
        if(hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function(a,b){
      return (b.date || "").localeCompare(a.date || "") || (b.createdAt - a.createdAt);
    });
  }

  function renderStats(){
    var totalStaked = 0, netProfit = 0, wins = 0, losses = 0, pushes = 0, settled = 0;
    var pendingCount = 0, pendingAmt = 0;

    bets.forEach(function(b){
      var stake = parseFloat(b.stake) || 0;
      if(b.status === "pending"){
        pendingCount++;
        pendingAmt += stake;
        return;
      }
      totalStaked += stake;
      if(b.status === "win"){
        wins++; settled++;
        netProfit += (b.profit != null ? b.profit : 0);
      } else if(b.status === "loss"){
        losses++; settled++;
        netProfit -= stake;
      } else if(b.status === "push"){
        pushes++; settled++;
      }
    });

    var winRate = settled > 0 ? Math.round((wins / (wins + losses || 1)) * 100) : 0;
    var roi = totalStaked > 0 ? ((netProfit / totalStaked) * 100) : 0;

    document.getElementById("statStaked").textContent = fmtMoneyShort(totalStaked);
    document.getElementById("statCount").textContent = bets.length + (bets.length === 1 ? " bet logged" : " bets logged");

    var netEl = document.getElementById("statNet");
    netEl.textContent = fmtMoneyShort(netProfit, true);
    netEl.className = "summary-value num" + (netProfit > 0 ? " pos" : netProfit < 0 ? " neg" : "");
    document.getElementById("statRoi").textContent = (roi >= 0 ? "+" : "") + roi.toFixed(1) + "% ROI";

    document.getElementById("statWinRate").textContent = winRate + "%";
    document.getElementById("statRecord").textContent = wins + "W – " + losses + "L – " + pushes + "P";

    document.getElementById("statPending").textContent = pendingCount;
    document.getElementById("statPendingAmt").textContent = fmtMoneyShort(pendingAmt) + " at risk";
  }

  // ---------- Report / Stats by sport ----------
  var reportVisible = false;
  var reportNeedsDrawIn = false; // set true only when the report is freshly opened, so the trend line draws in once, not on every live data refresh

  function aggregateBySport(){
    var bySport = {}; // league -> { staked, profit, wins, losses, pushes, settled, count }

    bets.forEach(function(b){
      var key = b.league || "Other";
      if(!bySport[key]){
        bySport[key] = {league:key, staked:0, profit:0, wins:0, losses:0, pushes:0, settled:0, count:0};
      }
      var s = bySport[key];
      s.count++;
      var stake = parseFloat(b.stake) || 0;

      if(b.status === "pending") return; // pending bets don't count toward hit rate / profit yet

      s.staked += stake;
      s.settled++;
      if(b.status === "win"){
        s.wins++;
        s.profit += (b.profit != null ? b.profit : 0);
      } else if(b.status === "loss"){
        s.losses++;
        s.profit -= stake;
      } else if(b.status === "push"){
        s.pushes++;
      }
    });

    return Object.keys(bySport).map(function(k){
      var s = bySport[k];
      s.hitRate = (s.wins + s.losses) > 0 ? (s.wins / (s.wins + s.losses)) * 100 : null;
      s.roi = s.staked > 0 ? (s.profit / s.staked) * 100 : null;
      return s;
    });
  }

  function renderSportRow(s, rank, maxAbsProfit){
    var row = document.createElement("div");
    row.className = "sport-row" + (rank === 1 && s.profit > 0 ? " is-top" : "");

    var hitRateText = s.hitRate === null ? "—" : Math.round(s.hitRate) + "%";
    var roiText = s.roi === null ? "—" : (s.roi >= 0 ? "+" : "") + s.roi.toFixed(1) + "%";
    var profitClass = s.profit > 0 ? " pos" : s.profit < 0 ? " neg" : "";

    // Bar width scales relative to the largest |profit| across all sports, so the
    // comparison is visual as well as numeric — a sport twice as profitable gets a bar twice as long.
    var barPct = maxAbsProfit > 0 ? Math.min(100, (Math.abs(s.profit) / maxAbsProfit) * 100) : 0;

    row.innerHTML =
      '<div class="sport-name-cell">' +
        '<div class="sport-rank">' + rank + '</div>' +
        '<div class="sport-name">' + escapeHtml(s.league) + '</div>' +
      '</div>' +
      '<div class="sport-stat"><span class="sk">Record</span><span class="sv">' + s.wins + 'W–' + s.losses + 'L' + (s.pushes ? '–' + s.pushes + 'P' : '') + '</span></div>' +
      '<div class="sport-stat"><span class="sk">Hit Rate</span><span class="sv">' + hitRateText + '</span></div>' +
      '<div class="sport-stat"><span class="sk">ROI</span><span class="sv' + profitClass + '">' + roiText + '</span></div>' +
      '<div class="sport-stat">' +
        '<span class="sk">Net Profit</span>' +
        '<span class="sv' + profitClass + '">' + fmtMoney(s.profit, true) + '</span>' +
        '<div class="sport-bar-track"><div class="sport-bar-fill" style="width:' + barPct.toFixed(0) + '%; background:' + (s.profit < 0 ? 'var(--negative)' : 'var(--accent)') + ';"></div></div>' +
      '</div>';

    return row;
  }

  function renderReport(){
    if(!reportVisible) return; // skip the work entirely when the page isn't showing

    document.getElementById("reportForLabel").textContent = isViewingSelf() ? "your picks" : viewingName + "'s picks";

    var sportStats = aggregateBySport();
    var settledSports = sportStats.filter(function(s){ return s.settled > 0; });

    var container = document.getElementById("sportBreakdown");
    var emptyEl = document.getElementById("reportEmptyState");
    var trendSection = document.getElementById("profitTrendSection");
    container.innerHTML = "";

    if(settledSports.length === 0){
      emptyEl.style.display = "block";
      trendSection.style.display = "none";
      resetReportSummary();
      reportNeedsDrawIn = false; // nothing to draw in yet — don't let this fire on some later unrelated re-render
      return;
    }
    emptyEl.style.display = "none";

    // Sort by net profit, best first — directly answers "what sport is making me money."
    settledSports.sort(function(a, b){ return b.profit - a.profit; });
    var maxAbsProfit = Math.max.apply(null, settledSports.map(function(s){ return Math.abs(s.profit); }));

    settledSports.forEach(function(s, i){
      container.appendChild(renderSportRow(s, i + 1, maxAbsProfit));
    });

    renderReportSummary(settledSports);
    renderProfitTrend();
  }

  function resetReportSummary(){
    ["repBestSport","repWorstSport","repBestHitRate","repMostActive"].forEach(function(id){
      document.getElementById(id).textContent = "—";
    });
    ["repBestSportSub","repWorstSportSub","repBestHitRateSub","repMostActiveSub"].forEach(function(id){
      document.getElementById(id).textContent = "Not enough data yet";
    });
    document.getElementById("profitTrendSection").style.display = "none";
  }

  function renderReportSummary(settledSports){
    // Best/worst by profit — already sorted, so first/last are the extremes.
    var best = settledSports[0];
    var worst = settledSports[settledSports.length - 1];

    document.getElementById("repBestSport").textContent = best.league;
    document.getElementById("repBestSportSub").textContent = fmtMoney(best.profit, true) + " net";

    if(worst.league !== best.league && worst.profit < best.profit){
      document.getElementById("repWorstSport").textContent = worst.league;
      document.getElementById("repWorstSportSub").textContent = fmtMoney(worst.profit, true) + " net";
    } else {
      document.getElementById("repWorstSport").textContent = "—";
      document.getElementById("repWorstSportSub").textContent = "Only one sport logged so far";
    }

    // Highest hit rate needs a minimum sample — 3 settled bets — so one lucky pick
    // doesn't show up as a misleading "100%" at the top of the page.
    var eligibleForHitRate = settledSports.filter(function(s){ return (s.wins + s.losses) >= 3; });
    if(eligibleForHitRate.length > 0){
      var byHitRate = eligibleForHitRate.slice().sort(function(a, b){ return b.hitRate - a.hitRate; });
      document.getElementById("repBestHitRate").textContent = Math.round(byHitRate[0].hitRate) + "%";
      document.getElementById("repBestHitRateSub").textContent = byHitRate[0].league;
    } else {
      document.getElementById("repBestHitRate").textContent = "—";
      document.getElementById("repBestHitRateSub").textContent = "Need 3+ settled bets in one sport";
    }

    var byVolume = settledSports.slice().sort(function(a, b){ return b.count - a.count; });
    document.getElementById("repMostActive").textContent = byVolume[0].league;
    document.getElementById("repMostActiveSub").textContent = byVolume[0].count + (byVolume[0].count === 1 ? " entry" : " entries");
  }

  function renderProfitTrend(){
    // Cumulative profit across ALL sports combined, ordered by date, settled bets only.
    var settled = bets.filter(function(b){ return b.status === "win" || b.status === "loss" || b.status === "push"; })
      .slice()
      .sort(function(a, b){ return (a.date || "").localeCompare(b.date || "") || (a.createdAt - b.createdAt); });

    var trendSection = document.getElementById("profitTrendSection");
    if(settled.length < 2){
      trendSection.style.display = "none"; // a single point isn't a trend
      reportNeedsDrawIn = false; // nothing rendered — don't let a stale flag fire later
      return;
    }
    trendSection.style.display = "block";

    var running = 0;
    var points = settled.map(function(b){
      var stake = parseFloat(b.stake) || 0;
      if(b.status === "win") running += (b.profit != null ? b.profit : 0);
      else if(b.status === "loss") running -= stake;
      return running;
    });

    var minVal = Math.min(0, Math.min.apply(null, points));
    var maxVal = Math.max(0, Math.max.apply(null, points));
    var range = (maxVal - minVal) || 1;

    var w = 100, h = 100; // percentage-based viewBox, scales via CSS
    var stepX = points.length > 1 ? w / (points.length - 1) : 0;
    var toY = function(v){ return h - ((v - minVal) / range) * h; };

    var pathPoints = points.map(function(v, i){ return (i * stepX).toFixed(2) + "," + toY(v).toFixed(2); });
    var pathD = "M" + pathPoints.join(" L");
    var zeroY = toY(0).toFixed(2);
    var finalProfit = points[points.length - 1];
    var lineColor = finalProfit >= 0 ? "var(--positive)" : "var(--negative)";

    document.getElementById("trendChart").innerHTML =
      '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" style="width:100%; height:120px; display:block;">' +
        '<line x1="0" y1="' + zeroY + '" x2="' + w + '" y2="' + zeroY + '" stroke="var(--line)" stroke-width="0.5" stroke-dasharray="2,2"/>' +
        '<path id="trendPath" d="' + pathD + '" fill="none" stroke="' + lineColor + '" stroke-width="1.5" vector-effect="non-scaling-stroke"/>' +
      '</svg>';

    document.getElementById("trendSub").textContent =
      settled.length + " settled bets · ending at " + fmtMoney(finalProfit, true);

    // Draw the line in from left to right, like ink tracing the path, rather than
    // having it just appear — but only on a genuinely fresh render of the report,
    // not on every Firestore snapshot while the person's already looking at it.
    if(reportNeedsDrawIn){
      var pathEl = document.getElementById("trendPath");
      if(pathEl && pathEl.getTotalLength){
        var len = pathEl.getTotalLength();
        pathEl.style.strokeDasharray = len + " " + len;
        pathEl.style.strokeDashoffset = len;
        // Force a reflow so the browser registers the starting state before we
        // animate away from it — otherwise the transition can get skipped entirely.
        pathEl.getBoundingClientRect();
        pathEl.style.transition = "stroke-dashoffset 0.9s cubic-bezier(0.4, 0, 0.2, 1)";
        pathEl.style.strokeDashoffset = "0";
      }
      reportNeedsDrawIn = false;
    }
  }

  function showReportView(){
    reportVisible = true;
    reportNeedsDrawIn = true;
    document.getElementById("ledgerView").style.display = "none";
    document.getElementById("reportView").style.display = "block";
    renderReport();
  }

  function showLedgerView(){
    reportVisible = false;
    document.getElementById("reportView").style.display = "none";
    document.getElementById("ledgerView").style.display = "block";
  }

  function statusLabel(s){
    return {win:"Won", loss:"Lost", push:"Push", pending:"Pending"}[s] || s;
  }

  function renderEntry(b){
    var stake = parseFloat(b.stake) || 0;
    var payoutText = "";
    if(b.status === "win"){
      payoutText = '<span class="fv num payout-value won">' + fmtMoney(stake + (b.profit||0)) + "</span>";
    } else if(b.status === "loss"){
      payoutText = '<span class="fv num payout-value">$0.00</span>';
    } else if(b.status === "push"){
      payoutText = '<span class="fv num payout-value">' + fmtMoney(stake) + " back</span>";
    } else {
      payoutText = '<span class="fv num payout-value">' + fmtMoney(stake + (b.profit||0)) + " if hit</span>";
    }

    var dateStr = "";
    if(b.date){
      var d = new Date(b.date + "T12:00:00");
      dateStr = d.toLocaleDateString(undefined, {month:"short", day:"numeric"});
    }

    var canEdit = isViewingSelf();
    var actionsHtml = canEdit
      ? '<div class="entry-actions">' +
          '<button class="edit-btn" title="Edit" aria-label="Edit entry">' +
            '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M9.5 1.5L12.5 4.5L4.5 12.5H1.5V9.5L9.5 1.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>' +
          '</button>' +
          '<button class="danger delete-btn" title="Delete" aria-label="Delete entry">' +
            '<svg width="14" height="14" viewBox="0 0 14 14" fill="none"><path d="M2 4H12M5 4V2.5C5 2 5.4 1.5 6 1.5H8C8.6 1.5 9 2 9 2.5V4M11 4L10.4 11.5C10.35 12.1 9.85 12.5 9.25 12.5H4.75C4.15 12.5 3.65 12.1 3.6 11.5L3 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
          '</button>' +
        '</div>'
      : '';

    var entry = document.createElement("div");
    entry.className = "entry status-" + b.status;
    entry.setAttribute("data-entry-id", b.id);
    entry.innerHTML =
      '<div class="entry-stripe"></div>' +
      '<div class="entry-body">' +
        '<div class="entry-field">' +
          '<span class="fk">Matchup</span>' +
          '<span class="matchup">' + escapeHtml(b.matchup || "—") +
            '<span class="pick-line">' + escapeHtml(b.pick || "") + '</span>' +
            '<span class="league">' + escapeHtml(b.league || "") + (dateStr ? " · " + dateStr : "") + '</span>' +
          '</span>' +
        '</div>' +
        '<div class="entry-field">' +
          '<span class="fk">Stake</span>' +
          '<span class="fv num">' + fmtMoney(stake) + '</span>' +
        '</div>' +
        '<div class="entry-field">' +
          '<span class="fk">Odds</span>' +
          '<span class="odds-badge">' + escapeHtml(b.oddsDisplay || "—") + '</span>' +
        '</div>' +
        '<div class="entry-field">' +
          '<span class="fk">Payout</span>' +
          payoutText +
        '</div>' +
        '<div class="entry-field">' +
          '<span class="fk">Result</span>' +
          '<span class="status-tag ' + b.status + '">' + statusLabel(b.status) + '</span>' +
        '</div>' +
      '</div>' +
      actionsHtml;

    if(canEdit){
      entry.querySelector(".edit-btn").addEventListener("click", function(){ openEditModal(b.id); });
      entry.querySelector(".delete-btn").addEventListener("click", function(){ confirmDelete(b.id); });
    }

    return entry;
  }

  function escapeHtml(str){
    var div = document.createElement("div");
    div.textContent = str == null ? "" : String(str);
    return div.innerHTML;
  }

  function renderList(){
    var list = document.getElementById("entryList");
    var empty = document.getElementById("emptyState");
    var filtered = getFilteredBets();

    list.innerHTML = "";

    if(bets.length === 0){
      empty.style.display = "block";
      document.getElementById("emptyTitle").textContent = "No entries yet";
      document.getElementById("emptyText").textContent = "Log your first bet of the week and it'll show up here, saved right in this browser.";
      return;
    }

    if(filtered.length === 0){
      empty.style.display = "block";
      document.getElementById("emptyTitle").textContent = "No matches";
      document.getElementById("emptyText").textContent = "Nothing fits that filter or search. Try clearing it.";
      return;
    }

    empty.style.display = "none";
    filtered.forEach(function(b, i){
      var el = renderEntry(b);
      el.style.animationDelay = (i * 0.02) + "s";
      list.appendChild(el);
    });
  }

  function renderWeekLabel(){
    var now = new Date();
    var day = now.getDay();
    var diffToMon = (day === 0 ? -6 : 1) - day;
    var monday = new Date(now);
    monday.setDate(now.getDate() + diffToMon);
    var sunday = new Date(monday);
    sunday.setDate(monday.getDate() + 6);
    var fmt = function(d){ return d.toLocaleDateString(undefined, {month:"short", day:"numeric"}); };
    document.getElementById("weekLabel").textContent = "Week of " + fmt(monday) + " – " + fmt(sunday);
  }

  function renderAll(){
    renderStats();
    renderList();
    renderReport();
  }

  // ---------- Toast ----------
  var toastTimer = null;
  function showToast(msg){
    var t = document.getElementById("toast");
    document.getElementById("toastText").textContent = msg;
    t.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ t.classList.remove("show"); }, 2400);
  }

  // ---------- Settle animations (win stamp / loss acknowledge) ----------
  // Fires once, at the exact moment a bet genuinely transitions into Win or Loss —
  // not on every re-render, and not when editing details of an already-settled bet.

  function findEntryRow(betId, attemptsLeft){
    var row = document.querySelector('[data-entry-id="' + betId + '"]');
    if(row) return Promise.resolve(row);
    if(attemptsLeft <= 0) return Promise.resolve(null); // row never showed up — give up quietly, no error
    return new Promise(function(resolve){
      setTimeout(function(){
        resolve(findEntryRow(betId, attemptsLeft - 1));
      }, 120);
    });
  }

  function celebrateWin(betId){
    findEntryRow(betId, 5).then(function(row){
      if(!row) return; // e.g. filtered out of the current view — nothing to animate onto
      row.classList.add("just-settled-win");

      // Ink-stamp mark: a small "WIN" stamp swings in and strikes the row, echoing
      // a rubber stamp hitting a paper ledger rather than a generic burst effect.
      var stamp = document.createElement("div");
      stamp.className = "settle-stamp settle-stamp-win";
      stamp.textContent = "WIN";
      stamp.setAttribute("aria-hidden", "true");
      row.appendChild(stamp);

      setTimeout(function(){
        row.classList.remove("just-settled-win");
        if(stamp.parentNode) stamp.parentNode.removeChild(stamp);
      }, 1400);
    });
  }

  function acknowledgeLoss(betId){
    findEntryRow(betId, 5).then(function(row){
      if(!row) return;
      // Force a reflow before adding the class, the same defensive step used
      // elsewhere for CSS-animation-driven state changes — guarantees the browser
      // registers the 'before' state and actually plays the transition, rather
      // than risking the animation being skipped if the class re-adds too fast
      // after a previous cycle.
      row.getBoundingClientRect();
      row.classList.add("just-settled-loss");
      setTimeout(function(){
        row.classList.remove("just-settled-loss");
      }, 900);
    });
  }

  // ---------- Modal ----------
  var overlay = document.getElementById("modalOverlay");

  // ---------- Parlay legs ----------
  // Every leg card is a small self-contained unit in the DOM, identified by a
  // data-leg-id attribute. We read the live DOM state to compute combined odds
  // and to build the final legs array on save — no separate leg data model to
  // keep in sync, the form itself is the source of truth while it's open.

  function createLegCard(){
    legCounter++;
    var legId = "leg_" + legCounter;
    var card = document.createElement("div");
    card.className = "leg-card";
    card.setAttribute("data-leg-id", legId);
    card.innerHTML =
      '<div class="leg-card-head">' +
        '<span class="leg-number">Leg</span>' +
        '<button type="button" class="leg-remove-btn" aria-label="Remove this leg">' +
          '<svg width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M2 6H10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>' +
        '</button>' +
      '</div>' +
      '<div class="form-row single">' +
        '<div class="field">' +
          '<input type="text" class="leg-matchup" placeholder="e.g. Chiefs @ Bills">' +
        '</div>' +
      '</div>' +
      '<div class="form-row">' +
        '<div class="field">' +
          '<input type="text" class="leg-pick" placeholder="e.g. Bills -2.5">' +
        '</div>' +
        '<div class="field">' +
          '<input type="text" class="leg-odds" placeholder="-110" inputmode="text">' +
        '</div>' +
      '</div>' +
      '<div class="leg-status-row">' +
        '<span class="leg-status-label">Result</span>' +
        '<div class="leg-status-picker">' +
          '<button type="button" data-ls="pending" class="active">Pending</button>' +
          '<button type="button" data-ls="win">Won</button>' +
          '<button type="button" data-ls="loss">Lost</button>' +
        '</div>' +
      '</div>';

    card.querySelector(".leg-remove-btn").addEventListener("click", function(){ removeLeg(legId); });
    card.querySelector(".leg-matchup").addEventListener("input", updateLegNumbers);
    card.querySelector(".leg-odds").addEventListener("input", updateParlaySummary);
    card.querySelectorAll(".leg-status-picker button").forEach(function(btn){
      btn.addEventListener("click", function(){
        card.querySelectorAll(".leg-status-picker button").forEach(function(b){ b.classList.remove("active"); });
        btn.classList.add("active");
        recomputeParlayOverallStatus();
      });
    });

    return card;
  }

  function addLeg(){
    document.getElementById("legsList").appendChild(createLegCard());
    updateLegNumbers();
    updateParlaySummary();
    updateRemoveButtonsState();
  }

  function removeLeg(legId){
    var card = document.querySelector('[data-leg-id="' + legId + '"]');
    if(!card) return;
    // A parlay needs at least 2 legs — below that it's just a single bet, and
    // the single-leg math/validation below assumes there's always something to
    // remove down to, not zero.
    var legCount = document.querySelectorAll(".leg-card").length;
    if(legCount <= 2) return;
    card.parentNode.removeChild(card);
    updateLegNumbers();
    updateParlaySummary();
    recomputeParlayOverallStatus();
    updateRemoveButtonsState();
  }

  function updateRemoveButtonsState(){
    var legCount = document.querySelectorAll(".leg-card").length;
    document.querySelectorAll(".leg-remove-btn").forEach(function(btn){
      btn.disabled = legCount <= 2;
    });
  }

  function updateLegNumbers(){
    document.querySelectorAll(".leg-card").forEach(function(card, i){
      card.querySelector(".leg-number").textContent = "Leg " + (i + 1);
    });
  }

  function getLegsFromForm(){
    var legs = [];
    document.querySelectorAll(".leg-card").forEach(function(card){
      var matchup = card.querySelector(".leg-matchup").value.trim();
      var pick = card.querySelector(".leg-pick").value.trim();
      var oddsRaw = card.querySelector(".leg-odds").value.trim();
      var statusBtn = card.querySelector(".leg-status-picker button.active");
      var status = statusBtn ? statusBtn.dataset.ls : "pending";
      var decimalOdds = parseOdds(oddsRaw, "american"); // legs always entered in American, matching sportsbook convention for parlay slips
      legs.push({matchup:matchup, pick:pick, oddsRaw:oddsRaw, oddsDecimal:decimalOdds, status:status});
    });
    return legs;
  }

  function calcParlayCombinedOdds(legs){
    // Combined odds are each leg's decimal odds MULTIPLIED together, not added —
    // this is the actual math a sportsbook uses. One missing/invalid leg odds
    // makes the whole combination invalid, since every leg matters equally.
    var combined = 1;
    var allValid = legs.length > 0;
    legs.forEach(function(leg){
      if(!leg.oddsDecimal){ allValid = false; return; }
      combined *= leg.oddsDecimal;
    });
    return allValid ? combined : null;
  }

  function updateParlaySummary(){
    var legs = getLegsFromForm();
    var combined = calcParlayCombinedOdds(legs);
    var stake = parseFloat(document.getElementById("fParlayStake").value) || 0;

    var oddsEl = document.getElementById("parlayCombinedOdds");
    var payoutEl = document.getElementById("parlayPotentialPayout");

    if(!combined){
      oddsEl.textContent = "—";
      payoutEl.textContent = "$0.00";
      return;
    }

    oddsEl.textContent = combined.toFixed(2) + "x";
    if(stake > 0){
      var r = calcPayout(stake, combined);
      payoutEl.textContent = fmtMoney(r.payout);
    } else {
      payoutEl.textContent = "$0.00";
    }
  }

  function recomputeParlayOverallStatus(){
    // The core parlay rule, enforced rather than suggested: the instant any
    // single leg is marked Lost, the whole parlay is Lost — no partial credit,
    // matching how a real parlay slip settles. We lock the picker rather than
    // just leaving it alone, so nobody can accidentally save a losing parlay as Won.
    var legs = getLegsFromForm();
    var anyLegLost = legs.some(function(l){ return l.status === "loss"; });
    var allLegsWon = legs.length > 0 && legs.every(function(l){ return l.status === "win"; });

    parlayLostByLeg = anyLegLost;

    var picker = document.getElementById("parlayStatusPicker");
    var buttons = picker.querySelectorAll("button");

    if(anyLegLost){
      buttons.forEach(function(btn){
        btn.classList.toggle("active", btn.dataset.s === "loss");
        btn.disabled = btn.dataset.s !== "loss";
      });
    } else {
      buttons.forEach(function(btn){ btn.disabled = false; });
      // If every leg is independently won, nudge the overall status to Won too —
      // but only as a default, not locked, since the person may still want to
      // mark Push for some other reason the legs don't capture.
      if(allLegsWon){
        var currentActive = picker.querySelector("button.active");
        if(!currentActive || currentActive.dataset.s === "pending"){
          buttons.forEach(function(btn){ btn.classList.toggle("active", btn.dataset.s === "win"); });
        }
      }
    }
  }


  function resetForm(){
    document.getElementById("fLeague").value = "Football";
    document.getElementById("fMatchup").value = "";
    document.getElementById("fPick").value = "";
    document.getElementById("fStake").value = "";
    document.getElementById("fOdds").value = "";
    document.getElementById("fDate").value = new Date().toISOString().slice(0,10);
    setOddsFormat("american");
    setStatus("pending");
    document.getElementById("modalError").classList.remove("show");
    updatePayoutPreview();

    setBetType("single");
    document.getElementById("fParlayDate").value = new Date().toISOString().slice(0,10);
    document.getElementById("fParlayStake").value = "";
    resetParlayLegs();
  }

  function resetParlayLegs(){
    document.getElementById("legsList").innerHTML = "";
    addLeg();
    addLeg(); // a parlay needs at least two legs to mean anything, so start with two
    resetParlayStatusPicker();
    updateParlaySummary();
  }

  function resetParlayStatusPicker(){
    parlayLostByLeg = false;
    var picker = document.getElementById("parlayStatusPicker");
    picker.querySelectorAll("button").forEach(function(btn){
      btn.classList.toggle("active", btn.dataset.s === "pending");
      btn.disabled = false;
    });
  }

  function setBetType(type){
    betType = type;
    document.getElementById("typeSingleBtn").classList.toggle("active", type === "single");
    document.getElementById("typeParlayBtn").classList.toggle("active", type === "parlay");
    document.getElementById("singleFields").style.display = type === "single" ? "block" : "none";
    document.getElementById("parlayFields").style.display = type === "parlay" ? "block" : "none";
    document.getElementById("modalError").classList.remove("show");
  }

  function openAddModal(){
    editingId = null;
    editingPreviousStatus = null;
    document.getElementById("modalTitle").textContent = "Add entry";
    document.getElementById("saveBtn").textContent = "Save entry";
    resetForm();
    overlay.classList.add("open");
    document.getElementById("fMatchup").focus();
  }

  function openEditModal(id){
    var b = bets.find(function(x){ return x.id === id; });
    if(!b) return;
    editingId = id;
    editingPreviousStatus = b.status;
    document.getElementById("modalTitle").textContent = "Edit entry";
    document.getElementById("saveBtn").textContent = "Update entry";
    document.getElementById("modalError").classList.remove("show");

    if(b.isParlay){
      setBetType("parlay");
      document.getElementById("fParlayDate").value = b.date;
      document.getElementById("fParlayStake").value = b.stake;

      var legsList = document.getElementById("legsList");
      legsList.innerHTML = "";
      (b.legs || []).forEach(function(leg){
        var card = createLegCard();
        legsList.appendChild(card);
        card.querySelector(".leg-matchup").value = leg.matchup || "";
        card.querySelector(".leg-pick").value = leg.pick || "";
        card.querySelector(".leg-odds").value = leg.oddsRaw || "";
        card.querySelectorAll(".leg-status-picker button").forEach(function(btn){
          btn.classList.toggle("active", btn.dataset.ls === (leg.status || "pending"));
        });
      });
      updateLegNumbers();
      updateParlaySummary();
      updateRemoveButtonsState();
      recomputeParlayOverallStatus();

      // recomputeParlayOverallStatus() only sets Won as a DEFAULT nudge when every
      // leg already won — it won't override an explicitly-saved Push, for instance.
      // Explicitly restore whatever the saved overall status actually was, since
      // that's the source of truth, not a re-derivation from the legs.
      document.querySelectorAll(".parlay-status-picker button").forEach(function(btn){
        var isSaved = btn.dataset.s === b.status;
        btn.classList.toggle("active", isSaved);
      });
    } else {
      setBetType("single");
      document.getElementById("fLeague").value = b.league;
      document.getElementById("fMatchup").value = b.matchup;
      document.getElementById("fPick").value = b.pick;
      document.getElementById("fStake").value = b.stake;
      document.getElementById("fOdds").value = b.oddsRaw;
      document.getElementById("fDate").value = b.date;
      setOddsFormat(b.oddsFormat || "american");
      setStatus(b.status);
      updatePayoutPreview();
    }

    overlay.classList.add("open");
    if(b.isParlay){
      var firstLegInput = document.querySelector(".leg-card .leg-matchup");
      if(firstLegInput) firstLegInput.focus();
    } else {
      document.getElementById("fMatchup").focus();
    }
  }

  function closeModal(){
    overlay.classList.remove("open");
    editingId = null;
  }

  function setOddsFormat(fmt){
    oddsFormat = fmt;
    document.querySelectorAll(".odds-format-toggle button").forEach(function(btn){
      btn.classList.toggle("active", btn.dataset.fmt === fmt);
    });
    document.getElementById("fOdds").placeholder = fmt === "decimal" ? "1.91" : "-110";
    updatePayoutPreview();
  }

  function setStatus(s){
    currentStatus = s;
    document.querySelectorAll(".status-picker:not(.parlay-status-picker) button").forEach(function(btn){
      btn.classList.toggle("active", btn.dataset.s === s);
    });
  }

  function updatePayoutPreview(){
    var stake = parseFloat(document.getElementById("fStake").value) || 0;
    var dec = parseOdds(document.getElementById("fOdds").value, oddsFormat);
    var preview = document.getElementById("payoutPreview");
    if(!stake || !dec){
      preview.textContent = "Potential payout: $0.00 — profit of $0.00";
      return;
    }
    var r = calcPayout(stake, dec);
    preview.textContent = "Potential payout: " + fmtMoney(r.payout) + " — profit of " + fmtMoney(r.profit);
  }

  function formatOddsDisplay(rawInput, fmt, decimalOdds){
    if(fmt === "decimal"){
      return decimalOdds ? decimalOdds.toFixed(2) : rawInput;
    }
    // american: normalize display with +/-
    var s = String(rawInput).trim().replace(/^\+/, "");
    var n = parseFloat(s);
    if(isNaN(n)) return rawInput;
    return (n > 0 ? "+" : "") + n;
  }

  function handleSave(){
    if(betType === "parlay") return handleSaveParlay();
    return handleSaveSingle();
  }

  function handleSaveSingle(){
    var league = document.getElementById("fLeague").value;
    var matchup = document.getElementById("fMatchup").value.trim();
    var pick = document.getElementById("fPick").value.trim();
    var stakeRaw = document.getElementById("fStake").value;
    var stake = parseFloat(stakeRaw);
    var oddsRaw = document.getElementById("fOdds").value.trim();
    var date = document.getElementById("fDate").value;
    var decimalOdds = parseOdds(oddsRaw, oddsFormat);

    var errorEl = document.getElementById("modalError");

    if(!matchup || !stakeRaw || isNaN(stake) || stake <= 0 || !oddsRaw || !decimalOdds){
      errorEl.textContent = "Fill in the matchup, a positive stake, and valid odds before saving.";
      errorEl.classList.add("show");
      return;
    }

    var r = calcPayout(stake, decimalOdds);
    var oddsDisplay = formatOddsDisplay(oddsRaw, oddsFormat, decimalOdds);
    var isNew = !editingId;

    var isGenuineSettle = currentStatus !== editingPreviousStatus &&
      (currentStatus === "win" || currentStatus === "loss");

    var record = {
      id: editingId || uid(),
      isParlay: false,
      league: league,
      matchup: matchup,
      pick: pick,
      stake: stake,
      oddsRaw: oddsRaw,
      oddsFormat: oddsFormat,
      oddsDecimal: decimalOdds,
      oddsDisplay: oddsDisplay,
      date: date,
      status: currentStatus,
      profit: r.profit,
      createdAt: editingId ? (bets.find(function(x){return x.id===editingId;}).createdAt) : Date.now()
    };

    commitSave(record, isNew, isGenuineSettle, currentStatus);
  }

  function handleSaveParlay(){
    var errorEl = document.getElementById("modalError");
    var stakeRaw = document.getElementById("fParlayStake").value;
    var stake = parseFloat(stakeRaw);
    var date = document.getElementById("fParlayDate").value;
    var legs = getLegsFromForm();

    if(!stakeRaw || isNaN(stake) || stake <= 0){
      errorEl.textContent = "Enter a positive stake for the parlay.";
      errorEl.classList.add("show");
      return;
    }
    if(legs.length < 2){
      errorEl.textContent = "A parlay needs at least 2 legs.";
      errorEl.classList.add("show");
      return;
    }
    var incompleteLeg = legs.some(function(l){ return !l.matchup || !l.oddsRaw || !l.oddsDecimal; });
    if(incompleteLeg){
      errorEl.textContent = "Every leg needs a matchup and valid odds before saving.";
      errorEl.classList.add("show");
      return;
    }

    var combinedOdds = calcParlayCombinedOdds(legs);
    var r = calcPayout(stake, combinedOdds);
    var isNew = !editingId;

    var overallStatusBtn = document.querySelector(".parlay-status-picker button.active");
    var overallStatus = overallStatusBtn ? overallStatusBtn.dataset.s : "pending";

    var isGenuineSettle = overallStatus !== editingPreviousStatus &&
      (overallStatus === "win" || overallStatus === "loss");

    // A parlay's "matchup" line in the entry list is a summary, not a single game —
    // built from the leg count so it reads sensibly in the same list layout as
    // single bets, without needing a whole separate list-row design for one bet type.
    var summaryLabel = legs.length + "-leg parlay";
    var pickSummary = legs.map(function(l){ return l.pick || l.matchup; }).join(" + ");

    var record = {
      id: editingId || uid(),
      isParlay: true,
      league: "Parlay", // its own bucket on the stats page — spans multiple sports, shouldn't skew any single sport's numbers
      matchup: summaryLabel,
      pick: pickSummary,
      legs: legs,
      stake: stake,
      oddsDecimal: combinedOdds,
      oddsDisplay: combinedOdds.toFixed(2) + "x",
      date: date,
      status: overallStatus,
      profit: r.profit,
      createdAt: editingId ? (bets.find(function(x){return x.id===editingId;}).createdAt) : Date.now()
    };

    commitSave(record, isNew, isGenuineSettle, overallStatus);
  }

  // Shared by both save paths: write to Firestore, show the toast, close the
  // modal, and fire the win/loss settle animation on a genuine transition.
  function commitSave(record, isNew, isGenuineSettle, finalStatus){
    var saveBtn = document.getElementById("saveBtn");
    saveBtn.disabled = true;
    saveBtn.textContent = "Saving…";

    // Don't touch the local `bets` array by hand — the Firestore listener owns it and
    // will re-render as soon as the write lands, which keeps this device and the other
    // person's device from ever showing two different versions of the truth.
    saveBetToFirestore(record).then(function(){
      showToast(isNew ? "Entry saved" : "Entry updated");
      closeModal();
      if(isGenuineSettle){
        setTimeout(function(){
          if(finalStatus === "win") celebrateWin(record.id);
          else acknowledgeLoss(record.id);
        }, 260);
      }
    }).catch(function(err){
      console.error("Save failed:", err);
      var errorEl = document.getElementById("modalError");
      errorEl.textContent = "Couldn't save — check your connection and try again.";
      errorEl.classList.add("show");
    }).finally(function(){
      saveBtn.disabled = false;
      saveBtn.textContent = isNew ? "Save entry" : "Update entry";
    });
  }

  function confirmDelete(id){
    var b = bets.find(function(x){ return x.id === id; });
    if(!b) return;
    if(confirm('Delete this entry — "' + b.matchup + '"? This can\'t be undone.')){
      deleteBetFromFirestore(id).then(function(){
        showToast("Entry deleted");
      }).catch(function(err){
        console.error("Delete failed:", err);
        showToast("Couldn't delete — check your connection and try again.");
      });
    }
  }

  // ---------- Export / Import ----------
  function handleExport(){
    var data = JSON.stringify(bets, null, 2);
    var blob = new Blob([data], {type:"application/json"});
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a");
    var stamp = new Date().toISOString().slice(0,10);
    var owner = viewingName || "ledger";
    a.href = url;
    a.download = owner.toLowerCase().replace(/[^a-z0-9]+/g, "-") + "-backup-" + stamp + ".json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    showToast("Backup downloaded");
  }

  function handleImport(file){
    if(!isViewingSelf()){
      alert("You can only import into your own ledger. Switch back to your own name first.");
      return;
    }
    var reader = new FileReader();
    reader.onload = function(e){
      try{
        var parsed = JSON.parse(e.target.result);
        if(!Array.isArray(parsed)) throw new Error("Not a valid backup file");
        var validKeys = ["id","league","matchup","pick","stake","status"];
        var looksValid = parsed.length === 0 || validKeys.every(function(k){ return parsed[0].hasOwnProperty(k); });
        if(!looksValid) throw new Error("File doesn't look like a Ledger backup");

        var existingIds = new Set(bets.map(function(b){ return b.id; }));
        var importedIds = new Set(parsed.map(function(b){ return b.id; }));
        var mode = parsed.length && bets.length ? confirm("Merge with your existing bets? Click Cancel to replace everything instead.") : true;

        var col = getBetsCollection(myName);
        if(!col){ throw new Error("Not connected to the shared ledger"); }
        var batch = window.__firebaseDb.batch();

        if(!mode){
          // Replace: delete only the bets that AREN'T also being re-imported under the
          // same id, so no single document ever gets both a delete and a set queued in
          // the same batch (keeps the outcome unambiguous regardless of operation order).
          bets.forEach(function(b){
            if(!importedIds.has(b.id)) batch.delete(col.doc(b.id));
          });
        }
        parsed.forEach(function(b){
          if(mode && existingIds.has(b.id)) return; // merge mode skips duplicates
          var toSave = Object.assign({}, b);
          var id = toSave.id;
          delete toSave.id;
          batch.set(col.doc(id), toSave); // overwrites cleanly whether it's new or being replaced
        });

        batch.commit().then(function(){
          showToast("Backup imported");
        }).catch(function(err){
          console.error("Import failed:", err);
          alert("Import didn't finish — check your connection and try again.");
        });
      }catch(err){
        alert("Couldn't read that file: " + err.message);
      }
    };
    reader.readAsText(file);
  }

  // ---------- Wiring ----------
  document.getElementById("openAddBtn").addEventListener("click", openAddModal);
  document.getElementById("modalClose").addEventListener("click", closeModal);
  document.getElementById("cancelBtn").addEventListener("click", closeModal);
  document.getElementById("saveBtn").addEventListener("click", handleSave);
  overlay.addEventListener("click", function(e){ if(e.target === overlay) closeModal(); });
  document.addEventListener("keydown", function(e){ if(e.key === "Escape" && overlay.classList.contains("open")) closeModal(); });

  document.querySelectorAll(".odds-format-toggle button").forEach(function(btn){
    btn.addEventListener("click", function(){ setOddsFormat(btn.dataset.fmt); });
  });
  document.querySelectorAll(".status-picker:not(.parlay-status-picker) button").forEach(function(btn){
    btn.addEventListener("click", function(){ setStatus(btn.dataset.s); });
  });
  document.getElementById("fStake").addEventListener("input", updatePayoutPreview);
  document.getElementById("fOdds").addEventListener("input", updatePayoutPreview);

  // Bet type toggle (single vs parlay)
  document.getElementById("typeSingleBtn").addEventListener("click", function(){ setBetType("single"); });
  document.getElementById("typeParlayBtn").addEventListener("click", function(){ setBetType("parlay"); });
  document.getElementById("addLegBtn").addEventListener("click", addLeg);
  document.getElementById("fParlayStake").addEventListener("input", updateParlaySummary);

  // Parlay's own overall status picker — deliberately NOT using the generic
  // .status-picker wiring above, since a click here needs to respect the
  // auto-lock-to-Lost rule rather than just toggling freely like the single-bet one.
  document.querySelectorAll(".parlay-status-picker button").forEach(function(btn){
    btn.addEventListener("click", function(){
      if(btn.disabled) return; // locked to Lost by a losing leg — can't be clicked around
      document.querySelectorAll(".parlay-status-picker button").forEach(function(b){ b.classList.remove("active"); });
      btn.classList.add("active");
    });
  });

  document.querySelectorAll(".chip").forEach(function(chip){
    chip.addEventListener("click", function(){
      document.querySelectorAll(".chip").forEach(function(c){ c.classList.remove("active"); });
      chip.classList.add("active");
      activeFilter = chip.dataset.filter;
      renderList();
    });
  });
  document.getElementById("searchInput").addEventListener("input", renderList);

  document.getElementById("exportBtn").addEventListener("click", handleExport);
  document.getElementById("importBtn").addEventListener("click", function(){
    document.getElementById("importFile").click();
  });
  document.getElementById("importFile").addEventListener("change", function(e){
    if(e.target.files && e.target.files[0]) handleImport(e.target.files[0]);
    e.target.value = "";
  });

  // Identity gate wiring
  document.getElementById("gateSaveBtn").addEventListener("click", handleGateSave);
  document.getElementById("gateNameInput").addEventListener("keydown", function(e){
    if(e.key === "Enter") handleGateSave();
  });
  document.getElementById("changeNameBtn").addEventListener("click", showIdentityGate);

  // Viewing switcher wiring ("look at someone else's ledger")
  document.getElementById("viewOtherBtn").addEventListener("click", openSwitcher);
  document.getElementById("switcherClose").addEventListener("click", closeSwitcher);
  document.getElementById("switcherCancelBtn").addEventListener("click", closeSwitcher);
  document.getElementById("switcherGoBtn").addEventListener("click", handleSwitcherSubmit);
  document.getElementById("switcherInput").addEventListener("keydown", function(e){
    if(e.key === "Enter") handleSwitcherSubmit();
  });
  document.getElementById("backToMineBtn").addEventListener("click", function(){
    switchViewingTo(myName);
  });
  document.getElementById("switcherOverlay").addEventListener("click", function(e){
    if(e.target === document.getElementById("switcherOverlay")) closeSwitcher();
  });

  // Report/stats view toggle
  document.getElementById("openReportBtn").addEventListener("click", showReportView);
  document.getElementById("closeReportBtn").addEventListener("click", showLedgerView);

  // ---------- Init ----------
  // Show the page shell (gate or ledger) immediately — none of that depends on
  // Firestore being connected, it's purely reading localStorage and painting
  // the DOM. Only actually subscribing to bet data needs to wait on a real
  // network connection, so that's the only part gated on __firebaseReady below.
  renderWeekLabel();
  initIdentity();
  if(myName){
    // Returning visitor, already had a name saved on this device — greet them
    // right away rather than waiting on a network round-trip to say hello.
    playWelcomeMoment(myName, false);
  }

  if(window.__firebaseReady && typeof window.__firebaseReady.then === "function"){
    window.__firebaseReady.then(function(){
      firestoreReady = true;
      if(myName) subscribeToLedger(viewingName);
    }).catch(function(err){
      console.error("Firebase failed to initialize:", err);
      firestoreReady = false;
      renderConnectionError();
    });
  } else {
    // No config block found at all — surface this clearly rather than failing silently.
    console.error("Firebase was not configured. Check the config block in index.html.");
    firestoreReady = false;
    renderConnectionError();
  }

})();
