import "./style.css";
import { auctionPlan, players, segments } from "./data/auctionPlan.js";

const STORAGE_KEY = "draftera-auction-session-v1";
const playerById = new Map(players.map((player) => [player.id, player]));
const segmentById = new Map(segments.map((segment) => [segment.id, segment]));
const maximumAuctionPurchases = auctionPlan.squad.maximum - auctionPlan.squad.iconPlayers;

function freshState() {
  return {
    transactions: [],
    passedPlayerIds: [],
    selectedPlayerId: null,
    currentBid: 0,
  };
}

function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return freshState();

    const parsed = JSON.parse(saved);
    const transactions = Array.isArray(parsed.transactions)
      ? parsed.transactions.filter(
          (transaction) =>
            playerById.has(transaction.playerId) &&
            Number.isInteger(transaction.price) &&
            transaction.price > 0,
        )
      : [];
    const boughtPlayerIds = new Set(transactions.map((transaction) => transaction.playerId));

    return {
      transactions: transactions.slice(0, maximumAuctionPurchases),
      passedPlayerIds: Array.isArray(parsed.passedPlayerIds)
        ? parsed.passedPlayerIds.filter((id) => playerById.has(id) && !boughtPlayerIds.has(id))
        : [],
      selectedPlayerId: playerById.has(parsed.selectedPlayerId) ? parsed.selectedPlayerId : null,
      currentBid: Number.isInteger(parsed.currentBid) && parsed.currentBid >= 0 ? parsed.currentBid : 0,
    };
  } catch (error) {
    console.error("Could not load the saved auction session.", error);
    return freshState();
  }
}

const state = loadState();

function formatPoints(value) {
  return `${Math.max(0, Math.floor(value)).toLocaleString("en-IN")} pts`;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => {
    const entities = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return entities[character];
  });
}

function spentBySegment(segmentId) {
  return state.transactions.reduce((total, transaction) => {
    return playerById.get(transaction.playerId).segmentId === segmentId ? total + transaction.price : total;
  }, 0);
}

function playerCountBySegment(segmentId) {
  return state.transactions.reduce((total, transaction) => {
    return playerById.get(transaction.playerId).segmentId === segmentId ? total + 1 : total;
  }, 0);
}

function getRemainingPurse() {
  return auctionPlan.pursePerTeam - state.transactions.reduce((total, item) => total + item.price, 0);
}

function getNextIncrement(bid) {
  return auctionPlan.biddingIncrements.find((increment) => bid < increment.below).amount;
}

function getBidLimits(player) {
  const segment = segmentById.get(player.segmentId);
  const segmentRemaining = segment.budget - spentBySegment(segment.id);
  const purseRemaining = getRemainingPurse();
  const purchasesAfterWin = state.transactions.length + 1;
  const playersStillRequired = Math.max(
    0,
    auctionPlan.squad.minimumAuctionPurchases - purchasesAfterWin,
  );
  const purseProtection = purseRemaining -
    playersStillRequired * auctionPlan.purseReservePerRequiredPlayer;
  const squadSlotsRemaining = maximumAuctionPurchases - state.transactions.length;
  const permissible = Math.max(
    0,
    Math.min(
      player.maxBid,
      segmentRemaining,
      purseProtection,
      squadSlotsRemaining > 0 ? Number.POSITIVE_INFINITY : 0,
    ),
  );

  return {
    individual: player.maxBid,
    segment: Math.max(0, segmentRemaining),
    purseProtection: Math.max(0, purseProtection),
    permissible,
    playersStillRequired,
    segmentRemaining: Math.max(0, segmentRemaining),
  };
}

function persistState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    console.error("Could not save the auction session.", error);
    showToast("Your browser could not save this auction update.");
    return false;
  }
}

document.querySelector("#app").innerHTML = `
  <div class="app-shell">
    <aside class="sidebar">
      <a class="brand" href="#" aria-label="Draftera home">
        <span class="brand-mark"><i></i><i></i><i></i></span>
        <span>draftera<span class="brand-dot">.</span></span>
      </a>
      <p class="nav-caption">AUCTION WORKSPACE</p>
      <nav class="navigation" aria-label="Auction navigation">
        <button class="nav-link selected" type="button" data-view="live-desk" aria-current="page"><span class="nav-symbol">◉</span>Live desk</button>
        <button class="nav-link" type="button" data-view="budget-strategy"><span class="nav-symbol">▦</span>Budget strategy</button>
        <button class="nav-link" type="button" data-view="squad"><span class="nav-symbol">♙</span>My squad<span class="nav-badge" id="nav-squad-count">0</span></button>
        <button class="nav-link" type="button" data-view="player-plan"><span class="nav-symbol">♙</span>Player plan<span class="nav-badge">${players.length}</span></button>
      </nav>
      <div class="sidebar-bottom">
        <button class="reset-button" id="reset-session" type="button">Reset auction tracking</button>
      </div>
    </aside>

    <main class="main-content">
      <header class="topbar">
        <div class="breadcrumb"><span>Auction plan</span><span>/</span><b id="active-view-label">Live desk</b></div>
        <div class="topbar-right"><span class="plan-status"><i></i>WORD PLAN LOADED</span><span class="topbar-divider"></span><span>${auctionPlan.teamCount} teams</span></div>
      </header>

      <div class="page-content">
        <section class="view-page is-active" data-page="live-desk">
          <section class="page-heading">
            <div>
              <div class="eyebrow"><span class="eyebrow-dot"></span>YOUR CRICKET AUCTION</div>
              <h1>Live auction desk</h1>
              <p>${auctionPlan.strategy}. Use the listed ceilings and guardrails to track your picks.</p>
            </div>
            <div class="match-chip">${auctionPlan.matchFormat.toUpperCase()} MATCH</div>
          </section>

          <section class="stats-grid" aria-label="Auction plan overview">
          <article class="stat-card purse-stat">
            <div class="stat-label">PURSE REMAINING</div>
            <div class="stat-value" id="purse-value">${formatPoints(getRemainingPurse())}</div>
            <div class="stat-note"><span id="spent-note">${formatPoints(auctionPlan.pursePerTeam - getRemainingPurse())} spent</span><span>of ${formatPoints(auctionPlan.pursePerTeam)}</span></div>
            <div class="progress-track"><span id="purse-progress"></span></div>
          </article>
          <article class="stat-card">
            <div class="stat-label">AUCTION PURCHASES</div>
            <div class="stat-value" id="purchase-value">${state.transactions.length}<small> / ${auctionPlan.squad.minimumAuctionPurchases} minimum</small></div>
            <div class="stat-note" id="purchases-left"></div>
            <div class="slot-track" id="purchase-slots"></div>
          </article>
          <article class="stat-card">
            <div class="stat-label">SQUAD TARGET</div>
            <div class="stat-value">${auctionPlan.squad.target}<small> players</small></div>
            <div class="stat-note">1 icon <span class="note-separator">+</span> ${auctionPlan.squad.minimumAuctionPurchases} auction buys</div>
            <div class="mini-note">Maximum squad: ${auctionPlan.squad.maximum}, including icon</div>
          </article>
          <article class="stat-card">
            <div class="stat-label">PLAYER POOL</div>
            <div class="stat-value">${auctionPlan.pool.total}<small> players</small></div>
            <div class="stat-note">${auctionPlan.pool.namedInPlan} names in plan <span class="note-separator">·</span> ${auctionPlan.pool.marqueeDetailsMissing} marquee details missing</div>
            <div class="mini-note">${auctionPlan.pool.marquee} marquee + ${auctionPlan.pool.normal} normal</div>
          </article>
          </section>

          <section class="content-grid live-content-grid">
            <article class="panel live-panel bid-panel">
            <div class="panel-heading">
              <div><div class="section-label"><span class="eyebrow-dot"></span>BID GUARDRAILS</div><h2 id="selected-player-title">Select a player</h2></div>
              <span class="lot-pill" id="selected-player-segment">NO PLAYER SELECTED</span>
            </div>
            <div class="selected-player-summary" id="selected-player-summary">
              <p>Choose a player from your plan below. This desk calculates the highest bid allowed by the individual ceiling, category budget, and purse protection rule.</p>
            </div>
            <div class="bid-entry">
              <label for="current-bid">Current auction price <span>(points)</span></label>
              <div class="bid-input-line"><input id="current-bid" type="number" min="0" step="100" value="0" inputmode="numeric" disabled /><span class="increment-hint" id="increment-hint">Next increment: —</span></div>
            </div>
            <div class="limit-grid" id="limit-grid">
              <div><small>INDIVIDUAL CEILING</small><b>—</b></div>
              <div><small>CATEGORY REMAINING</small><b>—</b></div>
              <div><small>PURSE-PROTECTION CAP</small><b>—</b></div>
            </div>
            <div class="permissible-row"><span>Maximum permissible bid</span><strong id="permissible-bid">Select a player</strong></div>
            <p class="reserve-explanation" id="reserve-explanation">Protection rule: reserve ${formatPoints(auctionPlan.purseReservePerRequiredPlayer)} for every remaining required purchase.</p>
            <div class="bid-actions">
              <button class="button button-primary" id="record-win" type="button" disabled>Record purchase</button>
              <button class="button button-outline" id="mark-passed" type="button" disabled>Mark passed</button>
              <button class="button button-quiet" id="undo-purchase" type="button" ${state.transactions.length ? "" : "disabled"}>Undo last</button>
            </div>
            <p class="demo-disclaimer">Manual tracking only — no live auction feed is connected.</p>
            </article>
          </section>
        </section>

        <section class="view-page" data-page="budget-strategy" hidden>
          <section class="page-heading">
            <div>
              <div class="eyebrow"><span class="eyebrow-dot"></span>AUCTION ALLOCATION</div>
              <h1>Budget strategy</h1>
              <p>Your category envelopes, player ranges, and bidding rules from the master plan.</p>
            </div>
            <div class="match-chip">${formatPoints(auctionPlan.pursePerTeam)} PURSE</div>
          </section>

          <article class="panel squad-panel strategy-panel" id="auction-strategy">
            <div class="panel-heading">
              <div><div class="section-label">MASTER PLAN</div><h2>Segment budgets</h2></div>
              <span class="plan-total">${formatPoints(auctionPlan.pursePerTeam)} total</span>
            </div>
            <div class="strategy-summary"><span>Category targets are flexible ranges.</span><b>Overall minimum: ${auctionPlan.squad.minimumAuctionPurchases} buys</b></div>
            <div class="segment-list" id="segment-list"></div>
            <div class="strategy-tip"><span>!</span><p><b>Bid rule</b> The allowable bid is the lowest of the player ceiling, segment budget remaining, and purse-protection cap.</p></div>
          </article>

          <section class="rule-strip" aria-label="Auction rules">
          <div><span class="rule-icon">↗</span><span><b>Bid increments</b><small>Below 1,000: +100 · 1,000–4,999: +200 · 5,000+: +500</small></span></div>
          <div><span class="rule-icon">⌑</span><span><b>Purse protection</b><small>Keep ${formatPoints(auctionPlan.purseReservePerRequiredPlayer)} for each player still needed to reach ${auctionPlan.squad.minimumAuctionPurchases} purchases.</small></span></div>
          <div><span class="rule-icon">♙</span><span><b>Icon player</b><small>${auctionPlan.squad.iconPlayers} icon slot included in the ${auctionPlan.squad.target}-player target; icon details not supplied.</small></span></div>
          </section>
        </section>

        <section class="view-page" data-page="squad" hidden>
          <section class="page-heading">
            <div>
              <div class="eyebrow"><span class="eyebrow-dot"></span>YOUR TEAM</div>
              <h1>My squad</h1>
              <p>Players you have recorded as bought, with the auction price and plan ceiling.</p>
            </div>
            <div class="match-chip">${auctionPlan.squad.target}-PLAYER TARGET</div>
          </section>
          <section class="squad-summary-grid" aria-label="Squad progress">
            <article class="stat-card"><div class="stat-label">AUCTION PLAYERS BOUGHT</div><div class="stat-value" id="squad-purchase-count">0</div><div class="stat-note">${auctionPlan.squad.minimumAuctionPurchases} minimum purchases required</div></article>
            <article class="stat-card"><div class="stat-label">TOTAL SPENT</div><div class="stat-value" id="squad-total-spent">${formatPoints(0)}</div><div class="stat-note">From your ${formatPoints(auctionPlan.pursePerTeam)} purse</div></article>
            <article class="stat-card"><div class="stat-label">SLOTS TO TARGET</div><div class="stat-value" id="squad-slots-remaining">${auctionPlan.squad.target - auctionPlan.squad.iconPlayers}</div><div class="stat-note">Auction slots, excluding the icon</div></article>
          </section>
          <section class="panel squad-roster-panel">
            <div class="roster-heading">
              <div><div class="section-label">RECORDED ROSTER</div><h2>Bought players</h2></div>
              <span class="count-pill" id="roster-count">0 players</span>
            </div>
            <div class="icon-slot"><span class="icon-slot-symbol">✦</span><span><b>Icon player slot</b><small>Reserved in the squad plan; player details were not provided.</small></span><span class="icon-slot-status">Not recorded</span></div>
            <div id="squad-roster-content"></div>
          </section>
        </section>

        <section class="view-page" data-page="player-plan" hidden>
          <section class="page-heading">
            <div>
              <div class="eyebrow"><span class="eyebrow-dot"></span>MASTER PLAN · ORIGINAL ORDER</div>
              <h1>Player plan</h1>
              <p>Search your ranked and fallback targets, then select a player to calculate the bid guardrails.</p>
            </div>
            <div class="match-chip">${players.length} NAMED PLAYERS</div>
          </section>

          <section class="panel shortlist-panel" id="player-pool">
          <div class="shortlist-heading">
            <div><div class="section-label">PREFERENCE ORDER PRESERVED</div><h2>Player plan <span class="count-pill">${players.length} named</span></h2></div>
            <div class="table-tools">
              <label class="search-control"><span>⌕</span><input id="player-search" type="search" placeholder="Search name or note" aria-label="Search players by name or note" /></label>
              <select class="filter-select" id="segment-filter" aria-label="Filter by player segment">
                <option value="all">All segments</option>
                ${segments.map((segment) => `<option value="${segment.id}">${escapeHtml(segment.shortLabel)}</option>`).join("")}
              </select>
            </div>
          </div>
          <div class="table-summary" id="table-summary"></div>
          <div class="table-scroll">
            <table class="player-table">
              <thead><tr><th>ORDER</th><th>PLAYER</th><th>SEGMENT</th><th>INDIVIDUAL MAX</th><th>STATUS</th><th>ACTION</th></tr></thead>
              <tbody id="player-list"></tbody>
            </table>
          </div>
          <div class="table-footer"><span id="visible-count"></span><span>Four marquee player details were not included in the plan.</span></div>
          </section>
        </section>
        <footer class="footer"><span>Draftera · Auction helper</span><span>Plan data from your Cricket Auction Master Plan</span></footer>
      </div>
    </main>
  </div>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
`;

const toast = document.querySelector("#toast");
const searchInput = document.querySelector("#player-search");
const segmentFilter = document.querySelector("#segment-filter");
const bidInput = document.querySelector("#current-bid");
let toastTimeout;
let activeView = "live-desk";
const viewLabels = {
  "live-desk": "Live desk",
  "budget-strategy": "Budget strategy",
  squad: "My squad",
  "player-plan": "Player plan",
};

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("toast-visible");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.remove("toast-visible"), 3000);
}

function getPlayerStatus(player) {
  if (state.transactions.some((transaction) => transaction.playerId === player.id)) return "Purchased";
  if (state.passedPlayerIds.includes(player.id)) return "Passed";
  return "Available";
}

function renderStats() {
  const remaining = getRemainingPurse();
  const spent = auctionPlan.pursePerTeam - remaining;
  const purchases = state.transactions.length;
  const percentage = Math.min(100, (spent / auctionPlan.pursePerTeam) * 100);

  document.querySelector("#purse-value").textContent = formatPoints(remaining);
  document.querySelector("#spent-note").textContent = `${formatPoints(spent)} spent`;
  document.querySelector("#purse-progress").style.width = `${percentage}%`;
  document.querySelector("#purchase-value").innerHTML = `${purchases}<small> / ${auctionPlan.squad.minimumAuctionPurchases} minimum</small>`;
  document.querySelector("#purchases-left").textContent =
    `${Math.max(0, auctionPlan.squad.minimumAuctionPurchases - purchases)} required purchases remaining`;
  document.querySelector("#purchase-slots").innerHTML = Array.from(
    { length: auctionPlan.squad.minimumAuctionPurchases },
    (_, index) => `<span class="${index < purchases ? "filled" : ""}"></span>`,
  ).join("");
  document.querySelector("#nav-squad-count").textContent = String(purchases);
}

function renderSquad() {
  const purchases = state.transactions;
  const totalSpent = auctionPlan.pursePerTeam - getRemainingPurse();
  const slotsRemaining = Math.max(
    0,
    auctionPlan.squad.target - auctionPlan.squad.iconPlayers - purchases.length,
  );

  document.querySelector("#squad-purchase-count").textContent = String(purchases.length);
  document.querySelector("#squad-total-spent").textContent = formatPoints(totalSpent);
  document.querySelector("#squad-slots-remaining").textContent = String(slotsRemaining);
  document.querySelector("#roster-count").textContent =
    `${purchases.length} auction player${purchases.length === 1 ? "" : "s"}`;

  const rosterContent = document.querySelector("#squad-roster-content");
  if (purchases.length === 0) {
    rosterContent.innerHTML = `
      <div class="empty-squad">
        <span class="empty-squad-icon">♙</span>
        <b>No auction purchases recorded yet</b>
        <p>When you record a player as bought, they will appear here with their price and plan details.</p>
        <button class="button button-outline" type="button" data-view="player-plan">Go to player plan</button>
      </div>
    `;
    return;
  }

  rosterContent.innerHTML = `
    <div class="table-scroll">
      <table class="player-table roster-table">
        <thead><tr><th>BUY #</th><th>PLAYER</th><th>SEGMENT</th><th>PLAN RANK</th><th>PRICE PAID</th><th>PLAYER CEILING</th></tr></thead>
        <tbody>
          ${purchases.map((transaction, index) => {
            const player = playerById.get(transaction.playerId);
            return `
              <tr>
                <td><span class="rank-number">${index + 1}</span></td>
                <td><span class="table-player-name">${escapeHtml(player.name)}</span></td>
                <td><span class="table-segment">${escapeHtml(player.segmentLabel)}</span></td>
                <td>#${player.rank}</td>
                <td><b class="table-price">${formatPoints(transaction.price)}</b></td>
                <td>${formatPoints(player.maxBid)}</td>
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    </div>
  `;
}

function renderSegments() {
  document.querySelector("#segment-list").innerHTML = segments
    .map((segment) => {
      const spent = spentBySegment(segment.id);
      const count = playerCountBySegment(segment.id);
      const remaining = segment.budget - spent;
      const width = Math.min(100, (spent / segment.budget) * 100);
      return `
        <button class="segment-row" type="button" data-segment="${segment.id}" title="Filter player plan to ${escapeHtml(segment.label)}">
          <span class="segment-main"><b>${escapeHtml(segment.shortLabel)}</b><small>${count}/${segment.minPlayers}–${segment.maxPlayers} players · ${formatPoints(remaining)} left</small></span>
          <span class="segment-budget"><b>${formatPoints(spent)}</b><small>of ${formatPoints(segment.budget)}</small></span>
          <span class="segment-progress"><i style="width:${width}%"></i></span>
        </button>
      `;
    })
    .join("");
}

function renderPlayers() {
  const query = searchInput.value.trim().toLowerCase();
  const selectedSegment = segmentFilter.value;
  const visiblePlayers = players.filter((player) => {
    const matchesSegment = selectedSegment === "all" || player.segmentId === selectedSegment;
    const matchesText = `${player.name} ${player.segmentLabel} ${player.note} ${player.role}`.toLowerCase().includes(query);
    return matchesSegment && matchesText;
  });

  document.querySelector("#player-list").innerHTML = visiblePlayers
    .map((player) => {
      const status = getPlayerStatus(player);
      const isSelected = state.selectedPlayerId === player.id;
      const action = status === "Purchased"
        ? '<button class="table-action is-done" type="button" disabled>Purchased</button>'
        : status === "Passed"
          ? `<button class="table-action" type="button" data-action="restore" data-player="${player.id}">Restore</button>`
          : `<button class="table-action ${isSelected ? "is-selected" : ""}" type="button" data-action="select" data-player="${player.id}">${isSelected ? "Selected" : "Select"}</button>`;

      return `
        <tr class="${isSelected ? "row-selected" : ""} ${status === "Purchased" ? "row-purchased" : ""}">
          <td><span class="rank-number">${player.rank}</span></td>
          <td><span class="table-player-name">${escapeHtml(player.name)}${player.note ? `<small>${escapeHtml(player.note)}</small>` : ""}</span></td>
          <td><span class="table-segment">${escapeHtml(player.segmentLabel)}</span></td>
          <td><b class="table-price">${formatPoints(player.maxBid)}</b></td>
          <td><span class="status-pill status-${status.toLowerCase()}">${status}</span></td>
          <td>${action}</td>
        </tr>
      `;
    })
    .join("");

  document.querySelector("#visible-count").textContent =
    `Showing ${visiblePlayers.length} of ${players.length} named players`;
  document.querySelector("#table-summary").textContent =
    `${selectedSegment === "all" ? "All plan segments" : segmentById.get(selectedSegment).label} · ordered as listed in your plan`;
}

function renderBidPanel() {
  const player = playerById.get(state.selectedPlayerId);
  const title = document.querySelector("#selected-player-title");
  const segmentTag = document.querySelector("#selected-player-segment");
  const summary = document.querySelector("#selected-player-summary");
  const limitsContainer = document.querySelector("#limit-grid");
  const permissibleLabel = document.querySelector("#permissible-bid");
  const reserveExplanation = document.querySelector("#reserve-explanation");
  const recordButton = document.querySelector("#record-win");
  const passButton = document.querySelector("#mark-passed");
  const undoButton = document.querySelector("#undo-purchase");

  if (!player) {
    title.textContent = "Select a player";
    segmentTag.textContent = "NO PLAYER SELECTED";
    summary.innerHTML = "<p>Choose a player from your plan below. This desk calculates the highest bid allowed by the individual ceiling, category budget, and purse protection rule.</p>";
    limitsContainer.innerHTML = `
      <div><small>INDIVIDUAL CEILING</small><b>—</b></div>
      <div><small>CATEGORY REMAINING</small><b>—</b></div>
      <div><small>PURSE-PROTECTION CAP</small><b>—</b></div>
    `;
    permissibleLabel.textContent = "Select a player";
    reserveExplanation.textContent = `Protection rule: reserve ${formatPoints(auctionPlan.purseReservePerRequiredPlayer)} for every remaining required purchase.`;
    bidInput.value = "0";
    bidInput.disabled = true;
    document.querySelector("#increment-hint").textContent = "Next increment: —";
    recordButton.disabled = true;
    passButton.disabled = true;
  } else {
    const limits = getBidLimits(player);
    const status = getPlayerStatus(player);
    const isAvailable = status === "Available" && limits.permissible > 0;
    title.textContent = player.name;
    segmentTag.textContent = segmentById.get(player.segmentId).shortLabel;
    summary.innerHTML = `
      <div class="focus-player-meta"><span class="status-pill status-${status.toLowerCase()}">${status}</span><span>Preference #${player.rank} in ${escapeHtml(player.segmentLabel)}</span></div>
      <p>${escapeHtml(player.role)}${player.rating ? ` · ${escapeHtml(player.rating)}` : ""}${player.note ? ` · ${escapeHtml(player.note)}` : ""}</p>
    `;
    limitsContainer.innerHTML = `
      <div><small>INDIVIDUAL CEILING</small><b>${formatPoints(limits.individual)}</b></div>
      <div><small>CATEGORY REMAINING</small><b>${formatPoints(limits.segment)}</b></div>
      <div><small>PURSE-PROTECTION CAP</small><b>${formatPoints(limits.purseProtection)}</b></div>
    `;
    permissibleLabel.textContent = formatPoints(limits.permissible);
    reserveExplanation.textContent = `${limits.playersStillRequired} required purchase${limits.playersStillRequired === 1 ? "" : "s"} after this player; reserve ${formatPoints(limits.playersStillRequired * auctionPlan.purseReservePerRequiredPlayer)}.`;
    bidInput.disabled = !isAvailable;
    bidInput.max = String(limits.permissible);
    bidInput.value = String(state.currentBid);
    document.querySelector("#increment-hint").textContent =
      `Next increment: +${formatPoints(getNextIncrement(state.currentBid))}`;
    recordButton.disabled = !isAvailable;
    passButton.disabled = status !== "Available";
  }

  undoButton.disabled = state.transactions.length === 0;
}

function renderNavigation() {
  const navigationLinks = [...document.querySelectorAll(".navigation .nav-link")];
  navigationLinks.forEach((link) => {
    const isCurrent = link.dataset.view === activeView;
    link.classList.toggle("selected", isCurrent);
    if (isCurrent) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });
  document.querySelector("#active-view-label").textContent = viewLabels[activeView];
}

function setActiveView(viewId, scrollToTop) {
  const selectedPage = document.querySelector(`.view-page[data-page="${viewId}"]`);
  if (!selectedPage) return;

  activeView = viewId;
  document.querySelectorAll(".view-page").forEach((page) => {
    const isActive = page === selectedPage;
    page.hidden = !isActive;
    page.classList.toggle("is-active", isActive);
  });
  renderNavigation();
  if (scrollToTop) window.scrollTo({ top: 0, behavior: "smooth" });
}

function render() {
  renderStats();
  renderSquad();
  renderSegments();
  renderPlayers();
  renderBidPanel();
  renderNavigation();
}

render();

document.querySelector("#app").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-view]");
  if (button) setActiveView(button.dataset.view, true);
});
document.querySelector(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  setActiveView("live-desk", true);
});

document.querySelector("#player-search").addEventListener("input", renderPlayers);
document.querySelector("#segment-filter").addEventListener("change", renderPlayers);
document.querySelector("#current-bid").addEventListener("input", (event) => {
  state.currentBid = Math.max(0, Math.floor(Number(event.currentTarget.value) || 0));
  document.querySelector("#increment-hint").textContent =
    `Next increment: +${formatPoints(getNextIncrement(state.currentBid))}`;
  persistState();
});

document.querySelector("#player-list").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const playerId = button.dataset.player;
  if (button.dataset.action === "select") {
    state.selectedPlayerId = playerId;
    state.currentBid = 0;
  } else if (button.dataset.action === "restore") {
    state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== playerId);
  }
  persistState();
  render();
  if (button.dataset.action === "select") {
    setActiveView("live-desk", false);
    document.querySelector(".bid-panel").scrollIntoView({ behavior: "smooth", block: "center" });
  }
});

document.querySelector("#segment-list").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-segment]");
  if (!button) return;
  segmentFilter.value = button.dataset.segment;
  renderPlayers();
  setActiveView("player-plan", true);
});

document.querySelector("#record-win").addEventListener("click", () => {
  const player = playerById.get(state.selectedPlayerId);
  if (!player || getPlayerStatus(player) !== "Available") return;

  const price = Math.floor(Number(bidInput.value));
  const limits = getBidLimits(player);
  if (!Number.isInteger(price) || price <= 0) {
    showToast("Enter the final auction price in points.");
    return;
  }
  if (price > limits.permissible) {
    showToast(`This bid is over the limit of ${formatPoints(limits.permissible)}.`);
    return;
  }

  state.transactions.push({ playerId: player.id, price });
  state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== player.id);
  state.selectedPlayerId = null;
  state.currentBid = 0;
  if (!persistState()) {
    state.transactions.pop();
    state.selectedPlayerId = player.id;
    state.currentBid = price;
    render();
    return;
  }
  render();
  showToast(`${player.name} recorded at ${formatPoints(price)}.`);
});

document.querySelector("#mark-passed").addEventListener("click", () => {
  const player = playerById.get(state.selectedPlayerId);
  if (!player || getPlayerStatus(player) !== "Available") return;
  state.passedPlayerIds.push(player.id);
  state.selectedPlayerId = null;
  state.currentBid = 0;
  persistState();
  render();
  showToast(`${player.name} marked as passed.`);
});

document.querySelector("#undo-purchase").addEventListener("click", () => {
  const previousSelection = state.selectedPlayerId;
  const previousBid = state.currentBid;
  const transaction = state.transactions.pop();
  if (!transaction) return;
  state.selectedPlayerId = transaction.playerId;
  state.currentBid = transaction.price;
  if (!persistState()) {
    state.transactions.push(transaction);
    state.selectedPlayerId = previousSelection;
    state.currentBid = previousBid;
    render();
    return;
  }
  render();
  showToast(`Last purchase undone. ${playerById.get(transaction.playerId).name} is available again.`);
});

document.querySelector("#reset-session").addEventListener("click", () => {
  if (!window.confirm("Reset all recorded auction purchases and passed players?")) return;
  const previousState = {
    transactions: state.transactions,
    passedPlayerIds: state.passedPlayerIds,
    selectedPlayerId: state.selectedPlayerId,
    currentBid: state.currentBid,
  };
  Object.assign(state, freshState());
  if (!persistState()) {
    Object.assign(state, previousState);
  }
  render();
});
