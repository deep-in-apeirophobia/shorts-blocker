const extensionApi = globalThis.browser ?? globalThis.chrome;
const $ = (id) => document.getElementById(id);
const SVG_NS = 'http://www.w3.org/2000/svg';
const RAISE_DELAY_SECONDS = 10;

let currentState = null;
let currentView = 'main';
let historyRange = 7;
let historyKey = '';
let raiseTimer = null;
let pendingMinutes = null;

function duration(ms) {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function minutesLabel(ms) {
  if (ms <= 0) return '0 min';
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return '<1 min';
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest ? `${Math.floor(minutes / 60)} h ${rest} min` : `${minutes / 60} h`;
}

function compactMinutes(ms) {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

function parseDay(day) {
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date);
}

function render(state) {
  currentState = state;
  const limitMs = state.limitMinutes * 60_000;
  const hasBonus = state.usedMs >= limitMs && !state.blocked;
  $('used').textContent = duration(state.usedMs);
  $('progress').value = Math.min(100, state.usedMs / limitMs * 100);
  $('remaining').textContent = state.blocked ? 'Daily limit reached' : hasBonus ? `${state.bonusRemaining} bonus Shorts left` : `${duration(limitMs - state.usedMs)} left`;
  $('limit-label').textContent = `${state.limitMinutes} min limit`;
  $('status-title').textContent = state.blocked ? 'Your daily time is up.' : hasBonus ? 'You earned a little extra.' : 'Make room for something else.';
  $('status-copy').textContent = state.blocked ? 'Solve the Sudoku on Shorts to unlock 3 more, or return tomorrow.' : hasBonus ? 'The feed blocks again after your bonus Shorts.' : 'Shorts will pause when your time is up.';
  $('status-dot').classList.toggle('blocked', state.blocked);
}

async function send(message) {
  const response = await extensionApi.runtime.sendMessage(message);
  if (response?.error || !response?.state) throw new Error(response?.error || 'Could not load your timer. Reopen the extension to try again.');
  render(response.state);
  return response;
}

function feedback(message, error = false) {
  $('feedback').textContent = message;
  $('feedback').classList.toggle('error', error);
}

// Menu and views

function setMenu(open) {
  $('menu').hidden = !open;
  $('menu-button').setAttribute('aria-expanded', String(open));
  if (open) $('menu').querySelector('button').focus();
}

function showView(view) {
  setMenu(false);
  currentView = view;
  for (const section of document.querySelectorAll('[data-view]')) section.hidden = section.dataset.view !== view;
  if (view === 'limit') {
    cancelRaise();
    feedback('');
    if (currentState) $('minutes').value = currentState.limitMinutes;
  }
  if (view === 'history') {
    historyKey = '';
    refreshHistory();
  }
  const focusTarget = document.querySelector(`[data-view="${view}"] .back`);
  focusTarget?.focus();
}

$('menu-button').addEventListener('click', () => setMenu($('menu').hidden));
document.addEventListener('click', (event) => {
  const opener = event.target.closest('[data-open]');
  if (opener) showView(opener.dataset.open);
  else if (!event.target.closest('.menu-wrap')) setMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('menu').hidden) {
    setMenu(false);
    $('menu-button').focus();
  }
});

// Daily limit. Lowering saves immediately; raising needs a short cool-off.

function cancelRaise() {
  clearInterval(raiseTimer);
  raiseTimer = null;
  pendingMinutes = null;
  $('confirm').hidden = true;
  $('save').disabled = false;
}

function startRaise(minutes) {
  cancelRaise();
  pendingMinutes = minutes;
  let remaining = RAISE_DELAY_SECONDS;
  $('confirm').hidden = false;
  $('save').disabled = true;
  $('confirm-title').textContent = `Raise your limit to ${minutes} min?`;
  const tick = () => {
    $('confirm-copy').textContent = remaining > 0
      ? `Take a breath. Is this what you want to spend the time on? You can confirm in ${remaining} s.`
      : `Your limit goes from ${currentState.limitMinutes} to ${minutes} minutes a day.`;
    $('confirm-raise').disabled = remaining > 0;
    $('confirm-raise').textContent = remaining > 0 ? `Raise in ${remaining} s` : `Raise to ${minutes} min`;
    if (remaining <= 0) {
      clearInterval(raiseTimer);
      raiseTimer = null;
    }
    remaining -= 1;
  };
  tick();
  raiseTimer = setInterval(tick, 1000);
  $('confirm-cancel').focus();
}

async function saveLimit(minutes) {
  $('save').disabled = true;
  try {
    await send({ type: 'setLimit', minutes });
    feedback('Daily limit saved.');
  } catch (error) {
    feedback(error.message, true);
  } finally {
    $('save').disabled = false;
  }
}

$('limit-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const minutes = Number($('minutes').value);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
    feedback('Choose a whole number from 1 to 1440.', true);
    return;
  }
  feedback('');
  // Compare against the stored limit, not a cached one, so a stale or
  // still-loading popup cannot skip the confirmation.
  try { await send({ type: 'getState' }); } catch (error) { feedback(error.message, true); return; }
  if (minutes > currentState.limitMinutes) {
    startRaise(minutes);
    return;
  }
  await saveLimit(minutes);
});

$('confirm-cancel').addEventListener('click', () => {
  cancelRaise();
  if (currentState) $('minutes').value = currentState.limitMinutes;
  feedback('Limit unchanged. Nice.');
});

$('confirm-raise').addEventListener('click', async () => {
  const minutes = pendingMinutes;
  if (minutes === null || $('confirm-raise').disabled) return;
  cancelRaise();
  await saveLimit(minutes);
});

$('minutes').addEventListener('input', () => {
  if (pendingMinutes !== null) cancelRaise();
});

// Usage history chart

function niceStep(maxMinutes) {
  for (const step of [1, 2, 5, 10, 15, 20, 30, 60, 120, 180, 240, 360]) {
    if (maxMinutes / step <= 3) return step;
  }
  return 480;
}

function svg(name, attributes = {}, parent) {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
  parent?.append(node);
  return node;
}

function dayLabel(day, range) {
  const date = parseDay(day);
  return range <= 7
    ? date.toLocaleDateString(undefined, { weekday: 'short' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderStats(days, limitMinutes) {
  const total = days.reduce((sum, entry) => sum + entry.usedMs, 0);
  const over = days.filter((entry) => entry.usedMs > limitMinutes * 60_000).length;
  $('stat-average').textContent = compactMinutes(total / days.length);
  $('stat-total').textContent = compactMinutes(total);
  $('stat-over').textContent = `${over} of ${days.length}`;
}

function renderHistory(days, limitMinutes) {
  const width = 312;
  const height = 168;
  const pad = { top: 12, right: 6, bottom: 22, left: 30 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;
  const maxMinutes = Math.max(limitMinutes, ...days.map((d) => d.usedMs / 60_000));
  const step = niceStep(maxMinutes);
  const top = Math.max(step, Math.ceil(maxMinutes / step) * step);
  const y = (minutes) => pad.top + plotH - (minutes / top) * plotH;
  const slot = plotW / days.length;
  const gap = days.length > 7 ? 2 : 8;
  const barW = Math.max(2, slot - gap);

  const root = $('chart-svg');
  root.replaceChildren();
  root.setAttribute('viewBox', `0 0 ${width} ${height}`);

  for (let tick = 0; tick <= top; tick += step) {
    svg('line', { class: 'grid', x1: pad.left, x2: width - pad.right, y1: y(tick), y2: y(tick) }, root);
    const label = svg('text', { class: 'axis-label', x: pad.left - 6, y: y(tick) + 3, 'text-anchor': 'end' }, root);
    label.textContent = tick >= 60 && tick % 60 === 0 ? `${tick / 60}h` : `${tick}m`;
  }

  const labelEvery = days.length <= 7 ? 1 : 7;
  const tooltip = $('tooltip');
  days.forEach((entry, index) => {
    const minutes = entry.usedMs / 60_000;
    const x = pad.left + index * slot + (slot - barW) / 2;
    const barTop = y(minutes);
    const barH = pad.top + plotH - barTop;
    const radius = Math.min(4, barW / 2, barH);
    const hit = svg('rect', { class: 'hit', x: pad.left + index * slot, y: pad.top, width: slot, height: plotH + pad.bottom }, root);
    let bar = null;
    if (barH > 0.5) {
      // Rounded top, square baseline.
      bar = svg('path', {
        class: 'bar',
        d: `M${x},${barTop + barH}V${barTop + radius}Q${x},${barTop} ${x + radius},${barTop}H${x + barW - radius}Q${x + barW},${barTop} ${x + barW},${barTop + radius}V${barTop + barH}Z`,
      }, root);
    }
    const fromEnd = days.length - 1 - index;
    if (fromEnd % labelEvery === 0) {
      const label = svg('text', { class: 'axis-label', x: pad.left + index * slot + slot / 2, y: height - 6, 'text-anchor': fromEnd === 0 && days.length > 7 ? 'end' : 'middle' }, root);
      label.textContent = fromEnd === 0 ? 'Today' : dayLabel(entry.day, days.length);
      if (fromEnd === 0 && days.length > 7) label.setAttribute('x', pad.left + plotW);
    }
    hit.addEventListener('mouseenter', () => {
      bar?.classList.add('active');
      const date = parseDay(entry.day).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      const over = entry.usedMs > limitMinutes * 60_000 ? ' · over limit' : '';
      tooltip.replaceChildren();
      const strong = document.createElement('strong');
      strong.textContent = minutesLabel(entry.usedMs);
      tooltip.append(strong, `${fromEnd === 0 ? 'Today' : date}${over}`);
      tooltip.hidden = false;
      const scale = root.getBoundingClientRect().width / width;
      const center = (x + barW / 2) * scale;
      const half = tooltip.offsetWidth / 2;
      tooltip.style.left = `${Math.min(Math.max(center, half), root.getBoundingClientRect().width - half)}px`;
      tooltip.style.top = `${(Math.min(barTop, y(limitMinutes)) - 6) * scale}px`;
    });
    hit.addEventListener('mouseleave', () => {
      bar?.classList.remove('active');
      tooltip.hidden = true;
    });
  });

  // Limit reference line, drawn above the bars and labeled in the legend.
  svg('line', { class: 'limit-line', x1: pad.left, x2: width - pad.right, y1: y(limitMinutes), y2: y(limitMinutes) }, root).style.pointerEvents = 'none';
  $('legend-limit').textContent = `${limitMinutes} min limit`;

  $('chart-svg').setAttribute('aria-label', `Bar chart of Shorts time over the last ${days.length} days`);

  $('history-table').replaceChildren(...days.map((entry) => {
    const row = document.createElement('tr');
    const day = document.createElement('td');
    day.textContent = entry.day;
    const time = document.createElement('td');
    time.textContent = minutesLabel(entry.usedMs);
    row.append(day, time);
    return row;
  }));
}

async function refreshHistory() {
  const range = historyRange;
  const response = await send({ type: 'getHistory', days: range });
  if (range !== historyRange) return;
  renderStats(response.days, response.state.limitMinutes);
  // Only redraw when what is shown changes, so an open tooltip is not lost.
  const limitMs = response.state.limitMinutes * 60_000;
  const key = JSON.stringify([
    response.state.limitMinutes,
    response.days.map((d) => [d.day, Math.round(d.usedMs / 60_000), d.usedMs > limitMs]),
  ]);
  if (key === historyKey) return;
  historyKey = key;
  $('tooltip').hidden = true;
  renderHistory(response.days, response.state.limitMinutes);
}

for (const button of document.querySelectorAll('[data-range]')) {
  button.addEventListener('click', () => {
    historyRange = Number(button.dataset.range);
    for (const other of document.querySelectorAll('[data-range]')) other.setAttribute('aria-pressed', String(other === button));
    historyKey = '';
    refreshHistory().catch(() => {});
  });
}

async function refresh() {
  try {
    if (currentView === 'history') await refreshHistory();
    else await send({ type: 'getState' });
    $('load-error').hidden = true;
  } catch (error) {
    // Shown outside the views so it is visible on every screen.
    $('load-error').textContent = error.message;
    $('load-error').hidden = false;
  }
}
refresh();
setInterval(refresh, 1000);
