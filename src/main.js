import "./style.css";
import { doc, getDoc, onSnapshot, runTransaction, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "./firebase.js";
import {
  auctionPlan as bundledAuctionPlan,
  players as bundledPlayers,
  segments as bundledSegments,
} from "./data/auctionPlan.js";

const appRoot = document.querySelector("#app");
const planRef = doc(db, "draftera", "auctionPlan");
const sessionRef = doc(db, "draftera", "auctionSession");
const legacyStorageKey = "draftera-auction-session-v1";
const playerRoles = ["Batter", "Pace bowler", "Allrounder", "Spin bowler"];
appRoot.innerHTML = '<div class="firebase-status">Loading auction data from Firebase…</div>';

function getPlayerRoleOptions(currentRole = "") {
  const legacyRoleOption = currentRole && !playerRoles.includes(currentRole)
    ? `<option value="${escapeHtml(currentRole)}">${escapeHtml(currentRole)}</option>`
    : "";
  return `
    <option value="">Select a role</option>
    ${playerRoles.map((role) => `<option value="${escapeHtml(role)}">${escapeHtml(role)}</option>`).join("")}
    ${legacyRoleOption}
  `;
}

function getBundledPlanData() {
  return {
    auctionPlan: {
      ...bundledAuctionPlan,
      biddingIncrements: bundledAuctionPlan.biddingIncrements.map((increment) => ({
        ...increment,
        below: Number.isFinite(increment.below) ? increment.below : null,
      })),
    },
    players: bundledPlayers,
    segments: bundledSegments,
  };
}

function decodePlanData(data) {
  if (
    !data ||
    !data.auctionPlan ||
    !Array.isArray(data.players) ||
    !Array.isArray(data.segments) ||
    !Array.isArray(data.auctionPlan.biddingIncrements)
  ) {
    throw new Error("The draftera/auctionPlan Firestore document has an invalid shape.");
  }

  return {
    auctionPlan: {
      ...data.auctionPlan,
      biddingIncrements: data.auctionPlan.biddingIncrements.map((increment) => ({
        ...increment,
        below: increment.below === null ? Number.POSITIVE_INFINITY : increment.below,
      })),
    },
    players: data.players.map((player) => {
      const normalizedPlayer = {
        ...player,
        role: typeof player.role === "string" && player.role.trim()
          ? player.role.trim()
          : "Not specified",
      };
      delete normalizedPlayer.rating;
      delete normalizedPlayer.note;
      return normalizedPlayer;
    }),
    segments: data.segments,
  };
}

function makeDefaultSession(basePrice) {
  return {
    transactions: [],
    soldTransactions: [],
    passedPlayerIds: [],
    selectedPlayerId: null,
    currentBid: basePrice,
    teamSettings: {
      myTeam: "My team",
      opponents: ["Team 1", "Team 2", "Team 3", "Team 4", "Team 5"],
    },
  };
}

function decodeSession(data, plan) {
  const parsed = data && data.state ? data.state : data;
  const playerIds = new Set(plan.players.map((player) => player.id));
  const transactions = Array.isArray(parsed.transactions)
    ? parsed.transactions.filter(
        (transaction) =>
          playerIds.has(transaction.playerId) &&
          Number.isInteger(transaction.price) &&
          transaction.price > 0,
      )
    : [];
  const soldTransactions = Array.isArray(parsed.soldTransactions)
    ? parsed.soldTransactions.filter(
        (transaction) =>
          playerIds.has(transaction.playerId) &&
          Number.isInteger(transaction.price) &&
          transaction.price > 0 &&
          typeof transaction.teamName === "string" &&
          transaction.teamName.trim().length > 0,
      )
    : [];
  const teamSettings = parsed.teamSettings &&
    typeof parsed.teamSettings.myTeam === "string" &&
    Array.isArray(parsed.teamSettings.opponents)
    ? {
        myTeam: parsed.teamSettings.myTeam.trim() || "My team",
        opponents: Array.from({ length: 5 }, (_, index) =>
          typeof parsed.teamSettings.opponents[index] === "string" &&
          parsed.teamSettings.opponents[index].trim()
            ? parsed.teamSettings.opponents[index].trim()
            : `Team ${index + 1}`,
        ),
      }
    : makeDefaultSession(plan.auctionPlan.basePrice).teamSettings;
  const completedPlayerIds = new Set([
    ...transactions.map((transaction) => transaction.playerId),
    ...soldTransactions.map((transaction) => transaction.playerId),
  ]);

  return {
    transactions,
    soldTransactions: soldTransactions.slice(0, plan.players.length),
    passedPlayerIds: Array.isArray(parsed.passedPlayerIds)
      ? parsed.passedPlayerIds.filter((id) => playerIds.has(id) && !completedPlayerIds.has(id))
      : [],
    selectedPlayerId: playerIds.has(parsed.selectedPlayerId) ? parsed.selectedPlayerId : null,
    currentBid: Number.isInteger(parsed.currentBid) && parsed.currentBid >= plan.auctionPlan.basePrice
      ? parsed.currentBid
      : plan.auctionPlan.basePrice,
    teamSettings,
  };
}

async function loadFirebaseData() {
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(planRef);
    if (!snapshot.exists()) {
      transaction.set(planRef, {
        ...getBundledPlanData(),
        seededAt: serverTimestamp(),
      });
    }
  });

  const planSnapshot = await getDoc(planRef);
  if (!planSnapshot.exists()) {
    throw new Error("The draftera/auctionPlan Firestore document could not be created.");
  }
  const plan = decodePlanData(planSnapshot.data());

  let legacyState = null;
  let migrationWarning = "";
  let legacyStorageFound = false;
  try {
    const legacyData = window.localStorage.getItem(legacyStorageKey);
    legacyStorageFound = legacyData !== null;
    if (legacyData) legacyState = decodeSession(JSON.parse(legacyData), plan);
  } catch (error) {
    console.error("Could not read the previous browser auction session.", error);
    migrationWarning = "The previous browser session could not be imported.";
  }

  const sessionSeedWriterId = crypto.randomUUID();
  await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(sessionRef);
    if (!snapshot.exists()) {
      transaction.set(sessionRef, {
        state: legacyState || makeDefaultSession(plan.auctionPlan.basePrice),
        writerId: sessionSeedWriterId,
        updatedAt: serverTimestamp(),
      });
    }
  });

  const sessionSnapshot = await getDoc(sessionRef);
  if (!sessionSnapshot.exists()) {
    throw new Error("The draftera/auctionSession Firestore document could not be created.");
  }
  if (legacyState && sessionSnapshot.data().writerId === sessionSeedWriterId) {
    try {
      window.localStorage.removeItem(legacyStorageKey);
    } catch (error) {
      console.error("Could not remove the migrated browser auction session.", error);
      migrationWarning = "Auction data was imported, but the old browser copy could not be removed.";
    }
  } else if (legacyStorageFound) {
    migrationWarning = legacyState
      ? "An existing Firestore session was kept; the old browser data was not imported."
      : "The old browser auction data was left untouched because it could not be imported.";
  }

  return {
    ...plan,
    state: decodeSession(sessionSnapshot.data(), plan),
    migrationWarning,
  };
}

let loadedData;
try {
  loadedData = await loadFirebaseData();
} catch (error) {
  console.error("Could not initialize the Draftera Firebase data.", error);
  appRoot.innerHTML = `
    <div class="firebase-status firebase-status-error">
      <h1>Could not load auction data</h1>
      <p>Check your Firebase connection and Firestore rules for the <b>draftera</b> collection, then reload.</p>
    </div>
  `;
  throw error;
}

const { auctionPlan } = loadedData;
let players = loadedData.players;
let segments = loadedData.segments;
const state = loadedData.state;
let playerById = new Map(players.map((player) => [player.id, player]));
let segmentById = new Map(segments.map((segment) => [segment.id, segment]));
const sessionWriterId = crypto.randomUUID();
const planWriterId = crypto.randomUUID();
let saveQueue = Promise.resolve();
let localRevision = 0;
let savedRevision = 0;

function freshState() {
  return makeDefaultSession(auctionPlan.basePrice);
}

function formatPoints(value) {
  const points = Math.floor(value);
  return `${points < 0 ? "-" : ""}${Math.abs(points).toLocaleString("en-IN")} pts`;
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

function renderRoleBadge(role) {
  const label = typeof role === "string" && role.trim() ? role.trim() : "Not specified";
  const roleClass = playerRoles.includes(label)
    ? `role-${label.toLowerCase().replace(/\s+/g, "-")}`
    : "role-unspecified";
  return `<span class="role-badge ${roleClass}">${escapeHtml(label)}</span>`;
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

function getProtectionDetails(transactions) {
  const spent = transactions.reduce((total, transaction) => total + transaction.price, 0);
  const purseRemaining = auctionPlan.pursePerTeam - spent;
  const playersStillRequired = Math.max(
    0,
    auctionPlan.squad.minimumAuctionPurchases - transactions.length - 1,
  );
  return {
    cap: purseRemaining - playersStillRequired * auctionPlan.purseReservePerRequiredPlayer,
    playersStillRequired,
  };
}

function getOpponentPurchases(teamName) {
  return state.soldTransactions.filter((transaction) => transaction.teamName === teamName);
}

function getOpponentProtectionCap(teamName) {
  return getProtectionDetails(getOpponentPurchases(teamName)).cap;
}

function getHighestTeamProtectionCap() {
  return Math.max(
    getProtectionDetails(state.transactions).cap,
    ...state.teamSettings.opponents
      .filter((teamName) => getOpponentPurchases(teamName).length < auctionPlan.squad.maximum)
      .map(getOpponentProtectionCap),
  );
}

function getNextIncrement(bid) {
  if (bid < 1000) return 100;
  if (bid < 5000) return 200;
  return 500;
}

function getPreviousIncrement(bid) {
  if (bid <= 1000) return 100;
  if (bid <= 5000) return 200;
  return 500;
}

function getBidLimits(player) {
  const segment = segmentById.get(player.segmentId);
  const segmentRemaining = segment.budget - spentBySegment(segment.id);
  const { cap: purseProtection, playersStillRequired } =
    getProtectionDetails(state.transactions);
  const permissible = Math.max(
    0,
    Math.min(
      segmentRemaining,
      purseProtection,
    ),
  );

  return {
    individual: player.maxBid,
    segment: segmentRemaining,
    purseProtection,
    permissible,
    playersStillRequired,
    segmentRemaining,
  };
}

function persistState() {
  const savedState = JSON.parse(JSON.stringify(state));
  const revision = ++localRevision;
  saveQueue = saveQueue
    .then(() => setDoc(sessionRef, {
      state: savedState,
      writerId: sessionWriterId,
      updatedAt: serverTimestamp(),
    }))
    .then(() => {
      savedRevision = revision;
    })
    .catch((error) => {
      console.error("Could not save the auction session.", error);
      showToast("Could not save this auction update to Firebase.");
    });
  return saveQueue;
}

function applyPlanData(nextPlan) {
  players = nextPlan.players;
  segments = nextPlan.segments;
  playerById = new Map(players.map((player) => [player.id, player]));
  segmentById = new Map(segments.map((segment) => [segment.id, segment]));
  updateBudgetSettingsForm();
  updateSegmentControls();
  const playerIds = new Set(playerById.keys());
  for (const playerId of selectedPlayerIdsForRemoval) {
    if (!playerIds.has(playerId)) selectedPlayerIdsForRemoval.delete(playerId);
  }
  let sessionChanged = false;

  if (state.selectedPlayerId && !playerIds.has(state.selectedPlayerId)) {
    state.selectedPlayerId = null;
    state.currentBid = auctionPlan.basePrice;
    sessionChanged = true;
  }
  const passedPlayerIds = state.passedPlayerIds.filter((id) => playerIds.has(id));
  if (passedPlayerIds.length !== state.passedPlayerIds.length) {
    state.passedPlayerIds = passedPlayerIds;
    sessionChanged = true;
  }

  if (sessionChanged) persistState();
  render();
}

function applyPlayerPlan(nextPlayers) {
  applyPlanData({ players: nextPlayers, segments });
}

async function savePlayerPlan(transformPlayers) {
  const nextPlayers = await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(planRef);
    if (!snapshot.exists()) throw new Error("The Firestore auction plan is missing.");

    const currentPlan = decodePlanData(snapshot.data());
    const updatedPlayers = transformPlayers(currentPlan.players);
    transaction.update(planRef, {
      players: updatedPlayers,
      planWriterId,
      updatedAt: serverTimestamp(),
    });
    return updatedPlayers;
  });

  applyPlayerPlan(nextPlayers);
}

async function editPlayerInPlan(playerId, playerEdits) {
  const nextPlayers = await runTransaction(db, async (transaction) => {
    const [planSnapshot, sessionSnapshot] = await Promise.all([
      transaction.get(planRef),
      transaction.get(sessionRef),
    ]);
    if (!planSnapshot.exists() || !sessionSnapshot.exists()) {
      throw new Error("The auction plan or session is missing from Firebase.");
    }

    const currentPlan = decodePlanData(planSnapshot.data());
    const currentSession = decodeSession(sessionSnapshot.data(), currentPlan);
    if (
      currentSession.transactions.some((item) => item.playerId === playerId) ||
      currentSession.soldTransactions.some((item) => item.playerId === playerId)
    ) {
      throw new Error("Undo this player's purchase or sale before editing them.");
    }

    const currentPlayer = currentPlan.players.find((player) => player.id === playerId);
    if (!currentPlayer) throw new Error("This player is no longer in the plan.");
    if (
      !playerRoles.includes(playerEdits.role) &&
      playerEdits.role !== currentPlayer.role
    ) {
      throw new Error("Select one of the available player roles.");
    }

    const segment = currentPlan.segments.find((item) => item.id === playerEdits.segmentId);
    if (!segment) throw new Error("Select a valid player segment.");
    const updatedPlayer = {
      ...currentPlayer,
      ...playerEdits,
      segmentLabel: segment.label,
    };
    let updatedPlayers;
    if (playerEdits.segmentId === currentPlayer.segmentId) {
      updatedPlayers = currentPlan.players.map((player) =>
        player.id === playerId ? updatedPlayer : player,
      );
    } else {
      const segmentRanks = currentPlan.players
        .filter((player) => player.id !== playerId && player.segmentId === segment.id)
        .map((player) => player.rank);
      updatedPlayer.rank = Math.max(0, ...segmentRanks) + 1;
      updatedPlayers = currentPlan.players.filter((player) => player.id !== playerId);
      const segmentOrder = new Map(currentPlan.segments.map((item, index) => [item.id, index]));
      const insertIndex = updatedPlayers.findIndex(
        (player) => segmentOrder.get(player.segmentId) > segmentOrder.get(segment.id),
      );
      updatedPlayers.splice(insertIndex < 0 ? updatedPlayers.length : insertIndex, 0, updatedPlayer);
    }

    transaction.update(planRef, {
      players: updatedPlayers,
      planWriterId,
      updatedAt: serverTimestamp(),
    });
    return updatedPlayers;
  });

  applyPlayerPlan(nextPlayers);
}

async function saveSegmentStrategy(segmentEdits) {
  const nextPlan = await runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(planRef);
    if (!snapshot.exists()) throw new Error("The Firestore auction plan is missing.");

    const currentPlan = decodePlanData(snapshot.data());
    const updatedSegments = currentPlan.segments.map((segment) => {
      const edits = segmentEdits.get(segment.id);
      if (!edits) throw new Error("One or more segment settings are missing.");
      return { ...segment, ...edits, shortLabel: edits.label };
    });
    const updatedPlayers = currentPlan.players.map((player) => {
      const segment = updatedSegments.find((item) => item.id === player.segmentId);
      return segment ? { ...player, segmentLabel: segment.label } : player;
    });
    transaction.update(planRef, {
      segments: updatedSegments,
      players: updatedPlayers,
      planWriterId,
      updatedAt: serverTimestamp(),
    });
    return { players: updatedPlayers, segments: updatedSegments };
  });

  applyPlanData(nextPlan);
}

async function removeUnusedPlayerFields() {
  return runTransaction(db, async (transaction) => {
    const snapshot = await transaction.get(planRef);
    if (!snapshot.exists()) throw new Error("The Firestore auction plan is missing.");

    const data = snapshot.data();
    const hasUnusedFields = data.players.some(
      (player) =>
        Object.prototype.hasOwnProperty.call(player, "rating") ||
        Object.prototype.hasOwnProperty.call(player, "note"),
    );
    if (!hasUnusedFields) return false;

    const normalizedPlan = decodePlanData(data);
    transaction.update(planRef, {
      players: normalizedPlan.players,
      planWriterId,
      updatedAt: serverTimestamp(),
    });
    return true;
  });
}

async function removePlayersFromPlan(playerIds) {
  const playerIdsToRemove = new Set(playerIds);
  if (playerIdsToRemove.size === 0) throw new Error("Select at least one player to remove.");

  const nextPlayers = await runTransaction(db, async (transaction) => {
    const [planSnapshot, sessionSnapshot] = await Promise.all([
      transaction.get(planRef),
      transaction.get(sessionRef),
    ]);
    if (!planSnapshot.exists() || !sessionSnapshot.exists()) {
      throw new Error("The auction plan or session is missing from Firebase.");
    }

    const currentPlan = decodePlanData(planSnapshot.data());
    const currentSession = decodeSession(sessionSnapshot.data(), currentPlan);
    const hasRecordedActivity = (playerId) =>
      currentSession.transactions.some((item) => item.playerId === playerId) ||
      currentSession.soldTransactions.some((item) => item.playerId === playerId);
    if ([...playerIdsToRemove].some(hasRecordedActivity)) {
      throw new Error("Undo purchases or sales for selected players before removing them.");
    }

    const currentPlayerIds = new Set(currentPlan.players.map((player) => player.id));
    if ([...playerIdsToRemove].some((playerId) => !currentPlayerIds.has(playerId))) {
      throw new Error("One or more selected players are no longer in the plan.");
    }

    const updatedPlayers = currentPlan.players.filter((player) => !playerIdsToRemove.has(player.id));

    transaction.update(planRef, {
      players: updatedPlayers,
      planWriterId,
      updatedAt: serverTimestamp(),
    });
    return updatedPlayers;
  });

  applyPlayerPlan(nextPlayers);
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
        <button class="nav-link" type="button" data-view="other-teams"><span class="nav-symbol">♟</span>Other teams<span class="nav-badge">${state.teamSettings.opponents.length}</span></button>
        <button class="nav-link" type="button" data-view="player-plan"><span class="nav-symbol">♙</span>Player plan<span class="nav-badge" id="nav-player-count">${players.length}</span></button>
      </nav>
      <div class="sidebar-bottom">
        <button class="reset-button" data-reset-session type="button">Reset auction tracking</button>
      </div>
    </aside>

    <main class="main-content">
      <header class="topbar">
        <div class="breadcrumb"><span>Auction plan</span><span>/</span><b id="active-view-label">Live desk</b></div>
        <div class="topbar-right"><span class="plan-status"><i></i>WORD PLAN LOADED</span><span class="topbar-divider"></span><span>${auctionPlan.teamCount} teams</span><button class="team-settings-button" id="open-team-settings" type="button">Team settings</button><button class="mobile-reset-button" data-reset-session type="button" aria-label="Reset auction tracking">Reset</button></div>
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
          <article class="stat-card purse-stat">
            <div class="stat-label">PURSE-PROTECTION CAP</div>
            <div class="stat-value" id="protection-cap-value">${formatPoints(getProtectionDetails(state.transactions).cap)}</div>
            <div class="stat-note" id="protection-cap-note"></div>
            <div class="mini-note">Maximum price for your next purchase</div>
            <div class="progress-track"><span id="protection-progress"></span></div>
          </article>
          <article class="stat-card">
            <div class="stat-label">AUCTION PURCHASES</div>
            <div class="stat-value" id="purchase-value">${state.transactions.length}<small> / ${auctionPlan.squad.minimumAuctionPurchases} minimum</small></div>
            <div class="stat-note" id="purchases-left"></div>
            <div class="slot-track" id="purchase-slots"></div>
          </article>
          </section>

          <section class="content-grid live-content-grid">
            <article class="panel live-panel bid-panel">
            <div class="panel-heading">
              <div><div class="section-label"><span class="eyebrow-dot"></span>BID GUARDRAILS</div><h2 id="selected-player-title">Select a player</h2></div>
              <span class="lot-pill" id="selected-player-segment">NO PLAYER SELECTED</span>
            </div>
            <div class="selected-player-summary" id="selected-player-summary">
              <p>Plan ceilings and category budgets are guidance. Record purchase is unavailable above your purse-protection cap.</p>
            </div>
            <div class="bid-entry">
              <label for="current-bid">Current auction price <span>(points)</span></label>
              <div class="bid-input-line">
                <input id="current-bid" type="number" step="100" value="${auctionPlan.basePrice}" inputmode="numeric" disabled />
                <span class="increment-hint" id="increment-hint">Next increment: +100 pts</span>
              </div>
            </div>
            <div class="limit-grid" id="limit-grid">
              <div><small>PLAN CEILING · GUIDELINE</small><b>—</b></div>
              <div><small>CATEGORY REMAINING</small><b>—</b></div>
            </div>
            <div class="permissible-row"><span>Budget-guided bid suggestion</span><strong id="permissible-bid">Select a player</strong></div>
            <p class="reserve-explanation" id="reserve-explanation">Protection rule: reserve ${formatPoints(auctionPlan.purseReservePerRequiredPlayer)} for every remaining required purchase.</p>
            <div class="bid-actions">
              <button class="button button-primary" id="record-win" type="button">Record purchase</button>
              <button class="button button-outline" id="mark-passed" type="button" disabled>Mark passed</button>
              <button class="button button-quiet" id="undo-purchase" type="button" ${(state.transactions.length || state.soldTransactions.length) ? "" : "disabled"}>Undo last</button>
            </div>
            <div class="sold-entry">
              <label for="sold-team">If sold to another team</label>
              <div class="sold-entry-line">
                <select id="sold-team" disabled>
                  <option value="">Choose a team</option>
                  ${state.teamSettings.opponents.map((teamName) => `<option value="${escapeHtml(teamName)}">${escapeHtml(teamName)}</option>`).join("")}
                </select>
                <button class="button button-outline" id="record-sold" type="button" disabled>Record sold</button>
              </div>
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
              <div class="budget-heading-actions">
                <span class="plan-total">Purse ${formatPoints(auctionPlan.pursePerTeam)}</span>
                <button class="button button-outline" id="edit-budget-strategy" type="button">Edit strategy</button>
              </div>
            </div>
            <div class="strategy-summary"><span>Category targets are flexible ranges.</span><b>Overall minimum: ${auctionPlan.squad.minimumAuctionPurchases} buys</b></div>
            <div class="segment-list" id="segment-list"></div>
            <div class="strategy-tip"><span>!</span><p><b>Bid rule</b> Player ceilings and category budgets are guidelines. Record purchase is unavailable above your purse-protection cap.</p></div>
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
            <div class="match-chip" id="player-count-match">${players.length} NAMED PLAYERS</div>
          </section>

          <section class="panel shortlist-panel" id="player-pool">
          <div class="shortlist-heading">
            <div><div class="section-label">PREFERENCE ORDER PRESERVED</div><h2>Player plan <span class="count-pill" id="player-count-inline">${players.length} named</span></h2></div>
            <div class="table-tools">
              <label class="search-control"><span>⌕</span><input id="player-search" type="search" placeholder="Search name or role" aria-label="Search players by name or role" /></label>
              <select class="filter-select" id="segment-filter" aria-label="Filter by player segment">
                <option value="all">All segments</option>
                ${segments.map((segment) => `<option value="${segment.id}">${escapeHtml(segment.shortLabel)}</option>`).join("")}
              </select>
              <button class="button button-outline" id="toggle-remove-mode" type="button">Remove players</button>
              <button class="button button-outline" id="remove-selected" type="button" hidden disabled>Remove selected (0)</button>
              <button class="button button-quiet" id="cancel-remove" type="button" hidden>Cancel</button>
              <button class="button button-primary" id="add-player" type="button">Add player</button>
            </div>
          </div>
          <div class="table-summary" id="table-summary"></div>
          <div class="table-scroll">
            <table class="player-table">
              <thead><tr><th>ORDER</th><th>PLAYER</th><th>SEGMENT</th><th>INDIVIDUAL MAX</th><th>STATUS</th><th id="player-action-heading">ACTION</th></tr></thead>
              <tbody id="player-list"></tbody>
            </table>
          </div>
          <div class="table-footer"><span id="visible-count"></span><span>Four marquee player details were not included in the plan.</span></div>
          </section>
        </section>
        <section class="view-page" data-page="other-teams" hidden>
          <section class="page-heading">
            <div>
              <div class="eyebrow"><span class="eyebrow-dot"></span>AUCTION TRACKER</div>
              <h1>Other teams</h1>
              <p>Track each opponent’s purse, squad progress, and players recorded as sold to them.</p>
            </div>
            <div class="match-chip">${state.teamSettings.opponents.length} OPPONENT TEAMS</div>
          </section>
          <section class="other-team-grid" id="other-team-list"></section>
        </section>
        <footer class="footer"><span>Draftera · Auction helper</span><span>Plan data from your Cricket Auction Master Plan</span></footer>
      </div>
    </main>
  </div>
  <dialog class="team-settings-dialog" id="team-settings-dialog">
    <form id="team-settings-form" method="dialog">
      <div class="dialog-heading">
        <div><div class="section-label">AUCTION CONFIGURATION</div><h2>Team names</h2></div>
        <button class="dialog-close" id="close-team-settings" type="button" aria-label="Close team settings">×</button>
      </div>
      <label class="team-setting-field">
        <span>My team</span>
        <input id="my-team-name" type="text" maxlength="40" value="${escapeHtml(state.teamSettings.myTeam)}" />
      </label>
      <div class="opponent-team-fields">
        ${state.teamSettings.opponents.map((teamName, index) => `
          <label class="team-setting-field">
            <span>Opponent team ${index + 1}</span>
            <input class="opponent-team-name" type="text" maxlength="40" value="${escapeHtml(teamName)}" />
          </label>
        `).join("")}
      </div>
      <div class="dialog-actions">
        <button class="button button-outline" id="cancel-team-settings" type="button">Cancel</button>
        <button class="button button-primary" type="submit">Save teams</button>
      </div>
    </form>
  </dialog>
  <dialog class="player-settings-dialog" id="player-dialog">
    <form id="player-form">
      <div class="dialog-heading">
        <div><div class="section-label">PLAYER PLAN</div><h2 id="player-form-heading">Add player</h2></div>
        <button class="dialog-close" id="close-player-dialog" type="button" aria-label="Close player form">×</button>
      </div>
      <label class="team-setting-field">
        <span>Name</span>
        <input name="name" type="text" maxlength="80" required />
      </label>
      <label class="team-setting-field">
        <span>Segment</span>
        <select name="segmentId" required>
          ${segments.map((segment) => `<option value="${escapeHtml(segment.id)}">${escapeHtml(segment.label)}</option>`).join("")}
        </select>
      </label>
      <label class="team-setting-field">
        <span>Individual max (points)</span>
        <input name="maxBid" type="number" min="${auctionPlan.basePrice}" step="1" value="${auctionPlan.basePrice}" required />
      </label>
      <label class="team-setting-field">
        <span>Role</span>
        <select name="role" required>${getPlayerRoleOptions()}</select>
      </label>
      <div class="dialog-actions">
        <button class="button button-outline" id="cancel-player-dialog" type="button">Cancel</button>
        <button class="button button-primary" id="player-form-submit" type="submit">Add player</button>
      </div>
    </form>
  </dialog>
  <dialog class="budget-settings-dialog" id="budget-settings-dialog">
    <form id="budget-settings-form">
      <div class="dialog-heading">
        <div><div class="section-label">BUDGET STRATEGY</div><h2>Edit segment strategy</h2></div>
        <button class="dialog-close" id="close-budget-settings" type="button" aria-label="Close budget strategy form">×</button>
      </div>
      <div class="budget-segment-grid" id="budget-segment-fields">
        ${segments.map((segment) => `
          <div class="budget-segment-row" data-segment-id="${escapeHtml(segment.id)}">
            <label class="team-setting-field budget-segment-name-field"><span>Segment name</span><input name="label" type="text" maxlength="80" value="${escapeHtml(segment.label)}" required /></label>
            <label class="team-setting-field"><span>Budget (points)</span><input name="budget" type="number" min="0" step="1" value="${segment.budget}" required /></label>
            <label class="team-setting-field"><span>Minimum players</span><input name="minPlayers" type="number" min="0" step="1" value="${segment.minPlayers}" required /></label>
            <label class="team-setting-field"><span>Maximum players</span><input name="maxPlayers" type="number" min="0" step="1" value="${segment.maxPlayers}" required /></label>
          </div>
        `).join("")}
      </div>
      <div class="dialog-actions">
        <button class="button button-outline" id="cancel-budget-settings" type="button">Cancel</button>
        <button class="button button-primary" type="submit">Save strategy</button>
      </div>
    </form>
  </dialog>
  <div class="toast" id="toast" role="status" aria-live="polite"></div>
`;

const toast = document.querySelector("#toast");
const searchInput = document.querySelector("#player-search");
const segmentFilter = document.querySelector("#segment-filter");
const bidInput = document.querySelector("#current-bid");
const playerDialog = document.querySelector("#player-dialog");
const playerForm = document.querySelector("#player-form");
const budgetDialog = document.querySelector("#budget-settings-dialog");
const budgetForm = document.querySelector("#budget-settings-form");
let isRemovingPlayers = false;
const selectedPlayerIdsForRemoval = new Set();
let editingPlayerId = null;
let toastTimeout;
let activeView = "live-desk";
const viewLabels = {
  "live-desk": "Live desk",
  "budget-strategy": "Budget strategy",
  squad: "My squad",
  "other-teams": "Other teams",
  "player-plan": "Player plan",
};

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("toast-visible");
  window.clearTimeout(toastTimeout);
  toastTimeout = window.setTimeout(() => toast.classList.remove("toast-visible"), 3000);
}

function updateRemoveControls() {
  const toggleButton = document.querySelector("#toggle-remove-mode");
  const removeButton = document.querySelector("#remove-selected");
  const cancelButton = document.querySelector("#cancel-remove");
  toggleButton.hidden = isRemovingPlayers;
  removeButton.hidden = !isRemovingPlayers;
  cancelButton.hidden = !isRemovingPlayers;
  removeButton.textContent = `Remove selected (${selectedPlayerIdsForRemoval.size})`;
  removeButton.disabled = selectedPlayerIdsForRemoval.size === 0;
  document.querySelector("#player-action-heading").textContent =
    isRemovingPlayers ? "SELECT TO REMOVE" : "ACTION";
}

function getPlayerStatus(player) {
  if (state.transactions.some((transaction) => transaction.playerId === player.id)) return "Purchased";
  if (state.soldTransactions.some((transaction) => transaction.playerId === player.id)) return "Sold";
  if (state.passedPlayerIds.includes(player.id)) return "Passed";
  return "Available";
}

function preparePlayerForm(player = null) {
  playerForm.reset();
  editingPlayerId = player ? player.id : null;
  playerForm.dataset.mode = player ? "edit" : "add";
  playerForm.querySelector('[name="name"]').value = player ? player.name : "";
  playerForm.querySelector('[name="segmentId"]').value = player
    ? player.segmentId
    : segments[0].id;
  playerForm.querySelector('[name="maxBid"]').value = player
    ? String(player.maxBid)
    : String(auctionPlan.basePrice);
  const roleSelect = playerForm.querySelector('[name="role"]');
  roleSelect.innerHTML = getPlayerRoleOptions(player ? player.role : "");
  roleSelect.value = player ? player.role : "";
  document.querySelector("#player-form-heading").textContent = player ? "Edit player" : "Add player";
  document.querySelector("#player-form-submit").textContent = player ? "Save player" : "Add player";
}

function updateBudgetSettingsForm() {
  document.querySelectorAll(".budget-segment-row").forEach((row) => {
    const segment = segmentById.get(row.dataset.segmentId);
    if (!segment) return;
    row.querySelector('[name="label"]').value = segment.label;
    row.querySelector('[name="budget"]').value = String(segment.budget);
    row.querySelector('[name="minPlayers"]').value = String(segment.minPlayers);
    row.querySelector('[name="maxPlayers"]').value = String(segment.maxPlayers);
  });
}

function updateSegmentControls() {
  for (const select of document.querySelectorAll("#segment-filter, #player-form select[name='segmentId']")) {
    for (const option of select.options) {
      const segment = segmentById.get(option.value);
      if (segment) option.textContent = select.id === "segment-filter"
        ? segment.shortLabel
        : segment.label;
    }
  }
}

function openEditPlayerForm(playerId) {
  const player = playerById.get(playerId);
  if (!player) {
    showToast("This player is no longer in the plan.");
    return;
  }
  if (getPlayerStatus(player) === "Purchased" || getPlayerStatus(player) === "Sold") {
    showToast("Undo this player's purchase or sale before editing them.");
    return;
  }

  preparePlayerForm(player);
  playerDialog.showModal();
}

function renderStats() {
  const remaining = getRemainingPurse();
  const spent = auctionPlan.pursePerTeam - remaining;
  const purchases = state.transactions.length;
  const percentage = Math.min(100, (spent / auctionPlan.pursePerTeam) * 100);
  const protectionDetails = getProtectionDetails(state.transactions);

  document.querySelector("#purse-value").textContent = formatPoints(remaining);
  document.querySelector("#spent-note").textContent = `${formatPoints(spent)} spent`;
  document.querySelector("#purse-progress").style.width = `${percentage}%`;
  document.querySelector("#protection-cap-value").textContent = formatPoints(protectionDetails.cap);
  const protectionPercentage = Math.max(
    0,
    Math.min(100, (protectionDetails.cap / auctionPlan.pursePerTeam) * 100),
  );
  document.querySelector("#protection-progress").style.width = `${protectionPercentage}%`;
  document.querySelector("#protection-cap-note").textContent =
    `Reserve ${formatPoints(protectionDetails.playersStillRequired * auctionPlan.purseReservePerRequiredPlayer)} for ${protectionDetails.playersStillRequired} required purchase${protectionDetails.playersStillRequired === 1 ? "" : "s"}`;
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
                <td><span class="table-player-name"><span class="player-name-line"><span>${escapeHtml(player.name)}</span>${renderRoleBadge(player.role)}</span></span></td>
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

function renderOtherTeams() {
  const teamList = document.querySelector("#other-team-list");
  teamList.innerHTML = state.teamSettings.opponents
    .map((teamName, index) => {
      const purchases = getOpponentPurchases(teamName);
      const spent = purchases.reduce((total, transaction) => total + transaction.price, 0);
      const remainingPurse = auctionPlan.pursePerTeam - spent;
      const protectionCap = getProtectionDetails(purchases).cap;
      const squadMaximum = auctionPlan.squad.maximum;
      const squadProgress = Math.min(100, (purchases.length / squadMaximum) * 100);
      const roster = purchases.length
        ? `<ol class="other-team-roster">${purchases.map((transaction) => {
            const player = playerById.get(transaction.playerId);
            return `<li><span class="other-team-player"><span class="player-name-line"><span>${escapeHtml(player.name)}</span>${renderRoleBadge(player.role)}</span></span><b>${formatPoints(transaction.price)}</b></li>`;
          }).join("")}</ol>`
        : '<p class="other-team-empty">No players recorded for this team yet.</p>';

      return `
        <article class="panel other-team-card">
          <div class="other-team-heading">
            <div><span class="section-label">OPPONENT ${index + 1}</span><h2>${escapeHtml(teamName)}</h2></div>
            <span class="count-pill">${purchases.length} player${purchases.length === 1 ? "" : "s"}</span>
          </div>
          <div class="other-team-summary">
            <div><small>PURSE REMAINING</small><b>${formatPoints(remainingPurse)}</b><span>of ${formatPoints(auctionPlan.pursePerTeam)}</span></div>
            <div><small>PROTECTION CAP</small><b>${formatPoints(protectionCap)}</b><span>maximum bid guidance</span></div>
            <div><small>SQUAD FILLED</small><b>${purchases.length} / ${squadMaximum}</b><span>recorded auction players</span></div>
          </div>
          <div class="progress-track"><span style="width:${squadProgress}%"></span></div>
          <div class="other-team-roster-heading"><b>Players recorded</b><span>${formatPoints(spent)} spent</span></div>
          ${roster}
        </article>
      `;
    })
    .join("");
}

function renderSegments() {
  document.querySelector("#segment-list").innerHTML = segments
    .map((segment) => {
      const spent = spentBySegment(segment.id);
      const count = playerCountBySegment(segment.id);
      const remaining = segment.budget - spent;
      const width = segment.budget > 0
        ? Math.max(0, Math.min(100, (spent / segment.budget) * 100))
        : spent > 0 ? 100 : 0;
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
    const matchesText =
      `${player.name} ${player.segmentLabel} ${player.role}`.toLowerCase().includes(query);
    return matchesSegment && matchesText;
  });

  document.querySelector("#player-list").innerHTML = visiblePlayers
    .map((player) => {
      const status = getPlayerStatus(player);
      const isSelected = state.selectedPlayerId === player.id;
      const soldTransaction = state.soldTransactions.find((transaction) => transaction.playerId === player.id);
      const hasActivity = status === "Purchased" || status === "Sold";
      if (hasActivity) selectedPlayerIdsForRemoval.delete(player.id);
      const action = isRemovingPlayers
        ? `<input class="remove-player-checkbox" type="checkbox" data-remove-player="${escapeHtml(player.id)}" aria-label="Select ${escapeHtml(player.name)} for removal" title="${hasActivity ? "Undo the auction record before removing this player" : "Select player for removal"}" ${selectedPlayerIdsForRemoval.has(player.id) ? "checked" : ""} ${hasActivity ? "disabled" : ""}>`
        : status === "Passed"
          ? `<button class="status-pill status-passed status-action" type="button" data-action="restore" data-player="${escapeHtml(player.id)}" title="Restore this player">Passed · Restore</button>`
          : status === "Available"
            ? `<button class="table-action ${isSelected ? "is-selected" : ""}" type="button" data-action="select" data-player="${escapeHtml(player.id)}">${isSelected ? "Selected" : "Select"}</button>`
            : "";
      const editAction = isRemovingPlayers
        ? ""
        : `<button class="player-edit-button" type="button" data-action="edit" data-player="${escapeHtml(player.id)}" aria-label="Edit ${escapeHtml(player.name)}" title="${hasActivity ? "Undo the auction record before editing this player" : "Edit player"}" ${hasActivity ? "disabled" : ""}>&#9998;</button>`;
      const statusBadge = status === "Passed" && !isRemovingPlayers
        ? action
        : `<span class="status-pill status-${status.toLowerCase()}">${status}</span>`;

      return `
        <tr class="${isSelected ? "row-selected" : ""} ${status === "Purchased" ? "row-purchased" : ""}">
          <td><span class="rank-number">${player.rank}</span></td>
          <td><div class="player-name-cell"><span class="table-player-name"><span class="player-name-line"><span>${escapeHtml(player.name)}</span>${renderRoleBadge(player.role)}</span>${soldTransaction ? `<small>Sold to ${escapeHtml(soldTransaction.teamName)} · ${formatPoints(soldTransaction.price)}</small>` : ""}</span>${editAction}</div></td>
          <td><span class="table-segment">${escapeHtml(player.segmentLabel)}</span></td>
          <td><b class="table-price">${formatPoints(player.maxBid)}</b></td>
          <td>${statusBadge}</td>
          <td><div class="player-row-actions">${action}</div></td>
        </tr>
      `;
    })
    .join("");

  document.querySelector("#nav-player-count").textContent = String(players.length);
  document.querySelector("#player-count-match").textContent = `${players.length} NAMED PLAYERS`;
  document.querySelector("#player-count-inline").textContent = `${players.length} named`;
  updateRemoveControls();
  document.querySelector("#visible-count").textContent =
    `Showing ${visiblePlayers.length} of ${players.length} named players`;
  document.querySelector("#table-summary").textContent =
    `${selectedSegment === "all" ? "All plan segments" : segmentById.get(selectedSegment).label} · ordered as listed in your plan`;
}

function renderBidPanel() {
  const highestTeamProtectionCap = getHighestTeamProtectionCap();
  state.currentBid = Math.max(
    auctionPlan.basePrice,
    Math.min(state.currentBid, highestTeamProtectionCap),
  );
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
  const soldTeamSelect = document.querySelector("#sold-team");
  const recordSoldButton = document.querySelector("#record-sold");

  if (!player) {
    title.textContent = "Select a player";
    segmentTag.textContent = "NO PLAYER SELECTED";
    summary.innerHTML = "<p>Plan ceilings and category budgets are guidance. Record purchase is unavailable above your purse-protection cap.</p>";
    limitsContainer.innerHTML = `
      <div><small>PLAN CEILING · GUIDELINE</small><b>—</b></div>
      <div><small>CATEGORY REMAINING</small><b>—</b></div>
    `;
    permissibleLabel.textContent = "Select a player";
    reserveExplanation.textContent = `Protection rule: reserve ${formatPoints(auctionPlan.purseReservePerRequiredPlayer)} for every remaining required purchase.`;
    bidInput.value = String(auctionPlan.basePrice);
    bidInput.setAttribute("value", String(auctionPlan.basePrice));
    bidInput.step = "100";
    bidInput.max = String(highestTeamProtectionCap);
    bidInput.disabled = true;
    recordButton.disabled = false;
    document.querySelector("#increment-hint").textContent = "Next increment: +100 pts";
    soldTeamSelect.disabled = true;
    recordSoldButton.disabled = true;
    passButton.disabled = true;
    renderSoldTeamOptions();
  } else {
    const limits = getBidLimits(player);
    const status = getPlayerStatus(player);
    const isAvailable = status === "Available";
    title.innerHTML = `<span class="player-name-line"><span>${escapeHtml(player.name)}</span>${renderRoleBadge(player.role)}</span>`;
    segmentTag.textContent = segmentById.get(player.segmentId).shortLabel;
    summary.innerHTML = `
      <div class="focus-player-meta"><span class="status-pill status-${status.toLowerCase()}">${status}</span><span>Preference #${player.rank} in ${escapeHtml(player.segmentLabel)}</span></div>
    `;
    limitsContainer.innerHTML = `
      <div><small>PLAN CEILING · GUIDELINE</small><b>${formatPoints(limits.individual)}</b></div>
      <div><small>CATEGORY REMAINING</small><b>${formatPoints(limits.segment)}</b></div>
    `;
    permissibleLabel.textContent = formatPoints(limits.permissible);
    reserveExplanation.textContent = `${limits.playersStillRequired} required purchase${limits.playersStillRequired === 1 ? "" : "s"} after this player; reserve ${formatPoints(limits.playersStillRequired * auctionPlan.purseReservePerRequiredPlayer)}.`;
    bidInput.disabled = !isAvailable;
    bidInput.max = String(highestTeamProtectionCap);
    bidInput.setAttribute("value", String(state.currentBid));
    bidInput.step = String(getNextIncrement(state.currentBid));
    bidInput.value = String(state.currentBid);
    const nextIncrement = getNextIncrement(state.currentBid);
    document.querySelector("#increment-hint").textContent =
      `Next increment: +${nextIncrement} pts`;
    recordButton.disabled = state.currentBid > limits.purseProtection;
    const eligibleOpponentCount = renderSoldTeamOptions();
    soldTeamSelect.disabled = !isAvailable || eligibleOpponentCount === 0;
    recordSoldButton.disabled =
      !isAvailable ||
      state.currentBid < auctionPlan.basePrice ||
      eligibleOpponentCount === 0 ||
      !soldTeamSelect.value;
    passButton.disabled = status !== "Available";
  }

  undoButton.disabled = state.transactions.length === 0 && state.soldTransactions.length === 0;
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
  renderOtherTeams();
  renderSegments();
  renderPlayers();
  renderBidPanel();
  renderNavigation();
}

render();
if (loadedData.migrationWarning) showToast(loadedData.migrationWarning);

function renderSoldTeamOptions() {
  const soldTeamSelect = document.querySelector("#sold-team");
  const selectedTeam = soldTeamSelect.value;
  const eligibleOpponents = state.teamSettings.opponents.filter(
    (teamName) =>
      getOpponentPurchases(teamName).length < auctionPlan.squad.maximum &&
      getOpponentProtectionCap(teamName) >= state.currentBid,
  );
  soldTeamSelect.innerHTML = `<option value="">Choose a team</option>${eligibleOpponents
    .map((teamName) => `<option value="${escapeHtml(teamName)}">${escapeHtml(teamName)}</option>`)
    .join("")}`;
  soldTeamSelect.value = eligibleOpponents.includes(selectedTeam) ? selectedTeam : "";
  document.querySelector("#my-team-name").value = state.teamSettings.myTeam;
  document.querySelectorAll(".opponent-team-name").forEach((input, index) => {
    input.value = state.teamSettings.opponents[index];
  });
  return eligibleOpponents.length;
}

renderSoldTeamOptions();

document.querySelector("#open-team-settings").addEventListener("click", () => {
  renderSoldTeamOptions();
  document.querySelector("#team-settings-dialog").showModal();
});

document.querySelector("#close-team-settings").addEventListener("click", () => {
  document.querySelector("#team-settings-dialog").close();
});

document.querySelector("#cancel-team-settings").addEventListener("click", () => {
  document.querySelector("#team-settings-dialog").close();
});

document.querySelector("#team-settings-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const myTeam = document.querySelector("#my-team-name").value.trim();
  const opponents = [...document.querySelectorAll(".opponent-team-name")]
    .map((input, index) => input.value.trim() || `Team ${index + 1}`);
  const allTeamNames = [myTeam || "My team", ...opponents];
  if (new Set(allTeamNames.map((name) => name.toLowerCase())).size !== allTeamNames.length) {
    showToast("Each team must have a unique name.");
    return;
  }

  const previousOpponents = state.teamSettings.opponents;
  state.soldTransactions = state.soldTransactions.map((transaction) => {
    const teamIndex = previousOpponents.indexOf(transaction.teamName);
    return teamIndex < 0
      ? transaction
      : { ...transaction, teamName: opponents[teamIndex] };
  });

  state.teamSettings = {
    myTeam: allTeamNames[0],
    opponents,
  };
  persistState();
  renderSoldTeamOptions();
  render();
  document.querySelector("#team-settings-dialog").close();
  showToast("Team names updated.");
});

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
document.querySelector("#toggle-remove-mode").addEventListener("click", () => {
  isRemovingPlayers = true;
  selectedPlayerIdsForRemoval.clear();
  renderPlayers();
});
document.querySelector("#cancel-remove").addEventListener("click", () => {
  isRemovingPlayers = false;
  selectedPlayerIdsForRemoval.clear();
  renderPlayers();
});
document.querySelector("#remove-selected").addEventListener("click", async (event) => {
  const removeButton = event.currentTarget;
  const playerIds = [...selectedPlayerIdsForRemoval];
  if (playerIds.length === 0) return;
  if (!window.confirm(`Remove ${playerIds.length} selected player${playerIds.length === 1 ? "" : "s"} from the plan?`)) {
    return;
  }

  removeButton.disabled = true;
  document.querySelector("#cancel-remove").disabled = true;
  document.querySelectorAll(".remove-player-checkbox").forEach((checkbox) => {
    checkbox.disabled = true;
  });
  try {
    await removePlayersFromPlan(playerIds);
    isRemovingPlayers = false;
    selectedPlayerIdsForRemoval.clear();
    render();
    showToast(`${playerIds.length} player${playerIds.length === 1 ? "" : "s"} removed from the plan.`);
  } catch (error) {
    console.error("Could not remove selected players from the Firestore plan.", error);
    showToast(error.message || "Could not remove the selected players. Check Firebase access and try again.");
    renderPlayers();
  } finally {
    document.querySelector("#cancel-remove").disabled = false;
    updateRemoveControls();
  }
});
document.querySelector("#add-player").addEventListener("click", () => {
  preparePlayerForm();
  const segmentId = segmentFilter.value;
  playerForm.querySelector('[name="segmentId"]').value =
    segmentById.has(segmentId) ? segmentId : segments[0].id;
  playerDialog.showModal();
});
document.querySelector("#close-player-dialog").addEventListener("click", () => {
  preparePlayerForm();
  playerDialog.close();
});
document.querySelector("#cancel-player-dialog").addEventListener("click", () => {
  preparePlayerForm();
  playerDialog.close();
});
document.querySelector("#edit-budget-strategy").addEventListener("click", () => {
  updateBudgetSettingsForm();
  budgetDialog.showModal();
});
document.querySelector("#close-budget-settings").addEventListener("click", () => budgetDialog.close());
document.querySelector("#cancel-budget-settings").addEventListener("click", () => budgetDialog.close());
budgetForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!budgetForm.reportValidity()) return;

  const segmentEdits = new Map();
  for (const row of budgetForm.querySelectorAll(".budget-segment-row")) {
    const label = row.querySelector('[name="label"]').value.trim();
    const budget = Number(row.querySelector('[name="budget"]').value);
    const minPlayers = Number(row.querySelector('[name="minPlayers"]').value);
    const maxPlayers = Number(row.querySelector('[name="maxPlayers"]').value);
    if (
      !label ||
      !Number.isSafeInteger(budget) ||
      !Number.isSafeInteger(minPlayers) ||
      !Number.isSafeInteger(maxPlayers) ||
      minPlayers > maxPlayers
    ) {
      showToast("Enter a segment name, whole-number budgets, and player ranges where the maximum is at least the minimum.");
      return;
    }
    segmentEdits.set(row.dataset.segmentId, { label, budget, minPlayers, maxPlayers });
  }

  const submitButton = budgetForm.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  document.querySelector("#cancel-budget-settings").disabled = true;
  try {
    await saveSegmentStrategy(segmentEdits);
    budgetDialog.close();
    showToast("Budget strategy updated.");
  } catch (error) {
    console.error("Could not save the Firestore budget strategy.", error);
    showToast(error.message || "Could not save the budget strategy. Check Firebase access and try again.");
  } finally {
    submitButton.disabled = false;
    document.querySelector("#cancel-budget-settings").disabled = false;
  }
});
playerForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!playerForm.reportValidity()) return;

  const formData = new FormData(playerForm);
  const name = String(formData.get("name")).trim();
  const segmentId = String(formData.get("segmentId"));
  const segment = segmentById.get(segmentId);
  const maxBid = Number(formData.get("maxBid"));
  const role = String(formData.get("role") || "").trim();
  const isEditing = playerForm.dataset.mode === "edit";
  const existingPlayer = isEditing ? playerById.get(editingPlayerId) : null;
  const validRole =
    playerRoles.includes(role) ||
    (isEditing && existingPlayer && existingPlayer.role === role);
  if (!name || !segment || !validRole || !Number.isSafeInteger(maxBid) || maxBid < auctionPlan.basePrice) {
    showToast("Enter a name, valid segment, role, and max bid at or above the base price.");
    return;
  }

  const submitButton = document.querySelector("#player-form-submit");
  submitButton.disabled = true;
  try {
    if (isEditing) {
      await editPlayerInPlan(editingPlayerId, { name, segmentId, maxBid, role });
    } else {
      const newPlayerId = `custom-${crypto.randomUUID()}`;
      await savePlayerPlan((currentPlayers) => {
        const segmentRanks = currentPlayers
          .filter((player) => player.segmentId === segmentId)
          .map((player) => player.rank);
        const newPlayer = {
          id: newPlayerId,
          name,
          segmentId,
          segmentLabel: segment.label,
          maxBid,
          role,
          rank: Math.max(0, ...segmentRanks) + 1,
        };
        const segmentOrder = new Map(segments.map((item, index) => [item.id, index]));
        const insertIndex = currentPlayers.findIndex(
          (player) => segmentOrder.get(player.segmentId) > segmentOrder.get(segmentId),
        );
        const updatedPlayers = [...currentPlayers];
        updatedPlayers.splice(insertIndex < 0 ? updatedPlayers.length : insertIndex, 0, newPlayer);
        return updatedPlayers;
      });
    }

    playerDialog.close();
    preparePlayerForm();
    searchInput.value = "";
    segmentFilter.value = "all";
    renderPlayers();
    showToast(`${name} ${isEditing ? "updated in" : "added to"} the player plan.`);
  } catch (error) {
    console.error(`Could not ${isEditing ? "update" : "add"} a player in the Firestore plan.`, error);
    showToast(error.message || `Could not ${isEditing ? "update" : "add"} the player. Check Firebase access and try again.`);
  } finally {
    submitButton.disabled = false;
  }
});
document.querySelector("#current-bid").addEventListener("input", (event) => {
  const enteredBid = Math.floor(Number(event.currentTarget.value) || auctionPlan.basePrice);
  const previousBid = state.currentBid;
  const nativeStep = getNextIncrement(previousBid);
  const nativeDecrement = enteredBid < previousBid &&
    previousBid - enteredBid === nativeStep;
  const steppedBid = nativeDecrement
    ? Math.max(auctionPlan.basePrice, previousBid - getPreviousIncrement(previousBid))
    : Math.max(auctionPlan.basePrice, enteredBid);
  const highestTeamProtectionCap = getHighestTeamProtectionCap();
  const isAboveTeamProtectionCap = steppedBid > highestTeamProtectionCap;
  state.currentBid = Math.max(
    auctionPlan.basePrice,
    Math.min(steppedBid, highestTeamProtectionCap),
  );
  if (nativeDecrement || isAboveTeamProtectionCap) {
    bidInput.value = String(state.currentBid);
  }
  bidInput.setAttribute("value", String(state.currentBid));
  const increment = getNextIncrement(state.currentBid);
  document.querySelector("#increment-hint").textContent =
    `Next increment: +${increment} pts`;
  bidInput.step = String(increment);
  bidInput.max = String(highestTeamProtectionCap);
  const player = playerById.get(state.selectedPlayerId);
  if (player) {
    document.querySelector("#record-win").disabled =
      state.currentBid > getBidLimits(player).purseProtection;
  }
  const eligibleOpponentCount = renderSoldTeamOptions();
  const isAvailable = player && getPlayerStatus(player) === "Available";
  document.querySelector("#sold-team").disabled = !isAvailable || eligibleOpponentCount === 0;
  document.querySelector("#record-sold").disabled =
    !isAvailable ||
    state.currentBid < auctionPlan.basePrice ||
    eligibleOpponentCount === 0 ||
    !document.querySelector("#sold-team").value;
  persistState();
});

document.querySelector("#sold-team").addEventListener("change", (event) => {
  const player = playerById.get(state.selectedPlayerId);
  const canRecord = player &&
    getPlayerStatus(player) === "Available" &&
    state.currentBid >= auctionPlan.basePrice &&
    event.currentTarget.value &&
    getOpponentProtectionCap(event.currentTarget.value) >= state.currentBid;
  document.querySelector("#record-sold").disabled = !canRecord;
});

document.querySelector("#player-list").addEventListener("change", (event) => {
  const checkbox = event.target.closest("input[data-remove-player]");
  if (!checkbox) return;
  if (checkbox.checked) selectedPlayerIdsForRemoval.add(checkbox.dataset.removePlayer);
  else selectedPlayerIdsForRemoval.delete(checkbox.dataset.removePlayer);
  updateRemoveControls();
});

document.querySelector("#player-list").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-action]");
  if (!button) return;
  const playerId = button.dataset.player;
  if (button.dataset.action === "edit") {
    openEditPlayerForm(playerId);
    return;
  }

  const selectingPlayer = state.selectedPlayerId !== playerId;
  if (button.dataset.action === "select") {
    state.selectedPlayerId = selectingPlayer ? playerId : null;
    state.currentBid = auctionPlan.basePrice;
  } else if (button.dataset.action === "restore") {
    state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== playerId);
  }
  persistState();
  render();
  if (button.dataset.action === "select" && selectingPlayer) {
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
  if (!player) {
    showToast("Select a player before recording a purchase.");
    return;
  }
  if (getPlayerStatus(player) !== "Available") {
    showToast("This player has already been recorded.");
    return;
  }

  const price = Math.floor(Number(bidInput.value));
  if (!Number.isInteger(price) || price < auctionPlan.basePrice) {
    showToast(`Enter a final auction price of at least ${formatPoints(auctionPlan.basePrice)}.`);
    return;
  }
  const protectionCap = getBidLimits(player).purseProtection;
  if (price > protectionCap) {
    showToast(`Price cannot exceed the purse-protection cap of ${formatPoints(protectionCap)}.`);
    return;
  }

  state.transactions.push({ playerId: player.id, price, recordedAt: Date.now() });
  state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== player.id);
  state.selectedPlayerId = null;
  state.currentBid = auctionPlan.basePrice;
  persistState();
  render();
  showToast(`${player.name} recorded at ${formatPoints(price)}.`);
});

document.querySelector("#mark-passed").addEventListener("click", () => {
  const player = playerById.get(state.selectedPlayerId);
  if (!player || getPlayerStatus(player) !== "Available") return;
  state.passedPlayerIds.push(player.id);
  state.selectedPlayerId = null;
  state.currentBid = auctionPlan.basePrice;
  persistState();
  render();
  showToast(`${player.name} marked as passed.`);
});

document.querySelector("#record-sold").addEventListener("click", () => {
  const player = playerById.get(state.selectedPlayerId);
  if (!player || getPlayerStatus(player) !== "Available") return;

  const price = Math.floor(Number(bidInput.value));
  const teamName = document.querySelector("#sold-team").value;
  if (!Number.isInteger(price) || price < auctionPlan.basePrice) {
    showToast(`Enter a final auction price of at least ${formatPoints(auctionPlan.basePrice)}.`);
    return;
  }
  if (!state.teamSettings.opponents.includes(teamName)) {
    showToast("Select a team that can afford the current auction price.");
    return;
  }
  if (getOpponentPurchases(teamName).length >= auctionPlan.squad.maximum) {
    showToast(`${teamName} has reached the maximum squad size of ${auctionPlan.squad.maximum}.`);
    return;
  }
  if (price > getOpponentProtectionCap(teamName)) {
    showToast("This team is over its purse-protection cap at that price.");
    return;
  }

  state.soldTransactions.push({
    playerId: player.id,
    teamName,
    price,
    recordedAt: Date.now(),
  });
  state.passedPlayerIds = state.passedPlayerIds.filter((id) => id !== player.id);
  state.selectedPlayerId = null;
  state.currentBid = auctionPlan.basePrice;
  persistState();
  render();
  showToast(`${player.name} sold to ${teamName} at ${formatPoints(price)}.`);
});

document.querySelector("#undo-purchase").addEventListener("click", () => {
  const purchase = state.transactions.at(-1);
  const sold = state.soldTransactions.at(-1);
  const purchaseTime = purchase?.recordedAt || 0;
  const soldTime = sold?.recordedAt || 0;
  const undoSold = sold && (!purchase || soldTime >= purchaseTime);
  const transaction = undoSold ? state.soldTransactions.pop() : state.transactions.pop();
  if (!transaction) return;
  state.selectedPlayerId = transaction.playerId;
  state.currentBid = transaction.price >= auctionPlan.basePrice
    ? transaction.price
    : auctionPlan.basePrice;
  persistState();
  render();
  showToast(`Last auction record undone. ${playerById.get(transaction.playerId).name} is available again.`);
});

document.querySelectorAll("[data-reset-session]").forEach((button) => {
  button.addEventListener("click", () => {
    if (!window.confirm("Reset all auction purchases, external sales, and passed players?")) return;
    const teamSettings = state.teamSettings;
    Object.assign(state, freshState());
    state.teamSettings = teamSettings;
    persistState();
    render();
  });
});

onSnapshot(
  sessionRef,
  { includeMetadataChanges: true },
  (snapshot) => {
    if (!snapshot.exists()) {
      console.error("The Draftera auction session document was removed from Firestore.");
      showToast("The Firebase auction session is missing. Reload to recreate it.");
      return;
    }

    const remoteData = snapshot.data();
    if (
      snapshot.metadata.hasPendingWrites ||
      remoteData.writerId === sessionWriterId ||
      localRevision > savedRevision
    ) {
      return;
    }

    try {
      Object.assign(state, decodeSession(remoteData, { auctionPlan, players, segments }));
      render();
    } catch (error) {
      console.error("Could not apply the remote auction session.", error);
      showToast("Could not read the latest Firebase auction data.");
    }
  },
  (error) => {
    console.error("Could not listen for Firebase auction updates.", error);
    showToast("Could not receive live auction updates from Firebase.");
  },
);

onSnapshot(
  planRef,
  { includeMetadataChanges: true },
  (snapshot) => {
    if (!snapshot.exists()) {
      console.error("The Draftera auction plan document was removed from Firestore.");
      showToast("The Firebase player plan is missing. Reload to recreate it.");
      return;
    }

    const remoteData = snapshot.data();
    if (snapshot.metadata.hasPendingWrites || remoteData.planWriterId === planWriterId) return;

    try {
      const remotePlan = decodePlanData(remoteData);
      applyPlanData(remotePlan);
    } catch (error) {
      console.error("Could not apply the remote player plan.", error);
      showToast("Could not read the latest Firebase player plan.");
    }
  },
  (error) => {
    console.error("Could not listen for Firebase player-plan updates.", error);
    showToast("Could not receive player-plan updates from Firebase.");
  },
);

removeUnusedPlayerFields().catch((error) => {
  console.error("Could not remove unused player fields from Firestore.", error);
  showToast("Could not remove old rating/note data from Firebase; check plan write access.");
});
