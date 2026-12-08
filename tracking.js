export const STORAGE_KEY = "shortsState";
export const DEFAULT_LIMIT_MINUTES = 15;
export const MAX_HEARTBEAT_INTERVAL_MS = 2_500;
export const HISTORY_DAYS = 90;

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function localDay(timestamp) {
  const date = new Date(timestamp);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function isValidLimit(minutes) {
  return Number.isInteger(minutes) && minutes >= 1 && minutes <= 1_440;
}

// Returns the local day `offset` days before the day containing `now`.
// Stepping the calendar date (not milliseconds) keeps DST changes harmless.
function dayBefore(now, offset) {
  const date = new Date(now);
  return localDay(new Date(date.getFullYear(), date.getMonth(), date.getDate() - offset).getTime());
}

// Keeps valid entries for days other than today within the retention window.
// Dates after today are kept too, so a clock or timezone that moves back a
// day does not erase usage recorded under the later date.
export function normalizeHistory(value, now = Date.now()) {
  const today = localDay(now);
  const oldest = dayBefore(now, HISTORY_DAYS - 1);
  const newest = dayBefore(now, -HISTORY_DAYS);
  const history = {};
  if (!value || typeof value !== "object") {
    return history;
  }
  for (const [day, usedMs] of Object.entries(value)) {
    if (
      DAY_PATTERN.test(day) &&
      day >= oldest &&
      day <= newest &&
      day !== today &&
      Number.isFinite(usedMs) &&
      usedMs > 0
    ) {
      history[day] = usedMs;
    }
  }
  return history;
}

export function createState(
  now = Date.now(),
  limitMinutes = DEFAULT_LIMIT_MINUTES,
  history = {},
) {
  return {
    day: localDay(now),
    usedMs: 0,
    limitMinutes: isValidLimit(limitMinutes)
      ? limitMinutes
      : DEFAULT_LIMIT_MINUTES,
    heartbeatAt: null,
    heartbeatActive: false,
    heartbeatTabId: null,
    bonusRemaining: 0,
    bonusShortId: null,
    bonusTabId: null,
    puzzle: null,
    history: normalizeHistory(history, now),
  };
}

export function normalizeState(value, now = Date.now()) {
  const limitMinutes = isValidLimit(value?.limitMinutes)
    ? value.limitMinutes
    : DEFAULT_LIMIT_MINUTES;

  if (value?.day !== localDay(now)) {
    // Archive the finished day before starting a fresh one.
    const history = { ...value?.history };
    if (
      typeof value?.day === "string" &&
      Number.isFinite(value.usedMs) &&
      value.usedMs > 0
    ) {
      history[value.day] = value.usedMs;
    }
    // Returning to a day that already has a total (after a clock change)
    // resumes that total instead of starting from zero.
    const today = localDay(now);
    const restored =
      Number.isFinite(history[today]) && history[today] > 0 ? history[today] : 0;
    return { ...createState(now, limitMinutes, history), usedMs: restored };
  }

  return {
    day: value.day,
    usedMs:
      Number.isFinite(value.usedMs) && value.usedMs >= 0 ? value.usedMs : 0,
    limitMinutes,
    heartbeatAt:
      Number.isFinite(value.heartbeatAt) && value.heartbeatAt <= now
        ? value.heartbeatAt
        : null,
    heartbeatActive: value.heartbeatActive === true,
    heartbeatTabId:
      Number.isInteger(value.heartbeatTabId) ? value.heartbeatTabId : null,
    bonusRemaining:
      Number.isInteger(value.bonusRemaining) && value.bonusRemaining >= 0
        ? value.bonusRemaining
        : 0,
    bonusShortId:
      typeof value.bonusShortId === "string" && value.bonusShortId
        ? value.bonusShortId
        : null,
    bonusTabId: Number.isInteger(value.bonusTabId) ? value.bonusTabId : null,
    puzzle:
      Array.isArray(value.puzzle?.givens) && value.puzzle.givens.length === 81
        ? { givens: [...value.puzzle.givens] }
        : null,
    history: normalizeHistory(value.history, now),
  };
}

function addPendingInterval(state, now) {
  if (!state.heartbeatActive || state.heartbeatAt === null) {
    return state;
  }

  const elapsed = Math.max(0, now - state.heartbeatAt);
  return {
    ...state,
    usedMs: state.usedMs + Math.min(elapsed, MAX_HEARTBEAT_INTERVAL_MS),
  };
}

export function recordHeartbeat(
  value,
  { now = Date.now(), tabId, active, isFocusedActiveTab, shortId = null },
) {
  let state = normalizeState(value, now);

  // Heartbeats from background tabs must not disturb the active tab's cursor.
  // A heartbeat from the tracked tab can still close its pending interval.
  const isTrackedTab = state.heartbeatTabId === tabId;
  if (!isFocusedActiveTab && !isTrackedTab) {
    return state;
  }

  state = addPendingInterval(state, now);

  state = {
    ...state,
    heartbeatAt: now,
    heartbeatActive: Boolean(active && isFocusedActiveTab),
    heartbeatTabId: isFocusedActiveTab ? tabId : null,
  };

  if (shortId === null) {
    return { ...state, bonusShortId: null, bonusTabId: null };
  }

  const atLimit = state.usedMs >= state.limitMinutes * 60_000;
  if (
    atLimit &&
    active &&
    isFocusedActiveTab &&
    typeof shortId === "string" &&
    shortId &&
    (shortId !== state.bonusShortId || tabId !== state.bonusTabId)
  ) {
    if (state.bonusRemaining > 0) {
      return {
        ...state,
        bonusRemaining: state.bonusRemaining - 1,
        bonusShortId: shortId,
        bonusTabId: tabId,
      };
    }
    return { ...state, bonusShortId: null, bonusTabId: null };
  }

  return state;
}

export function setLimit(value, minutes, now = Date.now()) {
  if (!isValidLimit(minutes)) {
    throw new RangeError("Limit must be a whole number from 1 to 1440 minutes.");
  }

  return { ...normalizeState(value, now), limitMinutes: minutes };
}

export function publicState(value, now = Date.now()) {
  const state = normalizeState(value, now);
  const atLimit = state.usedMs >= state.limitMinutes * 60_000;
  return {
    day: state.day,
    usedMs: state.usedMs,
    limitMinutes: state.limitMinutes,
    bonusRemaining: state.bonusRemaining,
    blocked: atLimit && state.bonusRemaining === 0 && state.bonusShortId === null,
  };
}

// Usage for the last `count` local days, oldest first, ending with today.
// Days with no recorded Shorts time are reported as zero.
export function usageHistory(value, now = Date.now(), count = 7) {
  const state = normalizeState(value, now);
  const days = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    const day = dayBefore(now, offset);
    days.push({
      day,
      usedMs: day === state.day ? state.usedMs : state.history[day] ?? 0,
    });
  }
  return days;
}
