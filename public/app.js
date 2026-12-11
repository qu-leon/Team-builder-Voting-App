'use strict';

const $ = selector => document.querySelector(selector);
let state = null;
let view = 'all';
let categoryFilter = 'all';
let busy = false;
let revision = 0;
let pendingAction = null;
let noticeTimer;
const categoryIcons = {
  'Food & drink': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 8h1a4 4 0 1 1 0 8h-1"/><path d="M3 8h14v9a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4Z"/><line x1="6" y1="2" x2="6" y2="4"/><line x1="10" y1="2" x2="10" y2="4"/><line x1="14" y1="2" x2="14" y2="4"/></svg>',
  'Adventure': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>',
  'Creative': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/></svg>',
  'Games': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="3" rx="4"/><circle cx="8.5" cy="8.5" r="1" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/></svg>',
  'Other': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" y1="9" x2="9.01" y2="9"/><line x1="15" y1="9" x2="15.01" y2="9"/></svg>'
};
const escape = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

function notify(message, error = false) {
  clearTimeout(noticeTimer);
  $('#notice').textContent = message;
  $('#notice').classList.toggle('error', error);
  $('#notice').hidden = false;
  if (!error) noticeTimer = setTimeout(() => { $('#notice').hidden = true; }, 6000);
}

async function api(endpoint, body, key, method) {
  const httpMethod = method || (body !== undefined ? 'POST' : 'GET');
  if (httpMethod !== 'GET') revision++;
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['X-Organizer-Key'] = key;
  const response = await fetch(`/api/${endpoint}`, {
    method: httpMethod,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const data = await response.json();
  if (!response.ok) {
    if (response.status === 409) {
      state = await api('state');
      render();
    }
    throw new Error(data.error || 'The request failed.');
  }
  return data;
}

function card(a, leader, maxVotes) {
  const icon = categoryIcons[a.category] || categoryIcons.Other;
  const themeIndex = Object.keys(categoryIcons).indexOf(a.category);
  const theme = themeIndex >= 0 ? themeIndex : 4;
  const pct = maxVotes > 0 ? Math.round((a.votes / maxVotes) * 100) : 0;
  const actions = a.can_manage
    ? `<div class="card-actions"><button type="button" class="card-action" data-edit="${a.id}" aria-label="Edit ${escape(a.title)}">Edit</button><button type="button" class="card-action danger" data-delete="${a.id}" aria-label="Delete ${escape(a.title)}">Delete</button></div>`
    : '';
  return `<article class="activity-card${leader ? ' is-leader' : ''}">
    <div class="card-banner theme-${theme}">
      <span class="category-icon" aria-hidden="true">${icon}</span>
      <div class="banner-right">
        ${leader ? '<span class="leader-label">★ Leading pick</span>' : ''}
        <span class="category-tag">${escape(a.category)}</span>
      </div>
    </div>
    <div class="card-content"><h3>${escape(a.title)}</h3>
    ${a.description ? `<p class="description">${escape(a.description)}</p>` : ''}
    <div class="details">${a.location ? `<span>⌖ ${escape(a.location)}</span>` : ''}${a.cost ? `<span>◈ ${escape(a.cost)}</span>` : ''}</div>
    <div class="card-meta"><p class="suggested-by">Suggested by <strong>${escape(a.suggested_by)}</strong></p>${actions}</div>
    <div class="vote-meter" aria-hidden="true"><span class="vote-meter-fill" style="width:${pct}%"></span></div>
    <div class="vote-row"><span class="vote-count"><strong>${a.votes}</strong> ${a.votes === 1 ? 'vote' : 'votes'}</span>
    <button class="vote-button ${a.voted ? 'selected' : ''}" data-vote="${a.id}" aria-pressed="${a.voted}" aria-label="${a.voted ? 'Remove vote for' : 'Vote for'} ${escape(a.title)}">${a.voted ? '✓ Voted' : '＋ Vote'}</button></div>
    </div></article>`;
}

function eventCard(event) {
  const a = event.winner;
  return `<article class="activity-card event-card"><div class="card-content">
    <p class="event-date">ROUND ${event.round} · Decided ${escape(new Date(event.decided_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }))}</p>
    <h3>${escape(a.title)}</h3><p><span class="category-tag">${escape(a.category)}</span></p>
    ${a.description ? `<p class="description">${escape(a.description)}</p>` : ''}
    <div class="details">${a.location ? `<span>⌖ ${escape(a.location)}</span>` : ''}${a.cost ? `<span>◈ ${escape(a.cost)}</span>` : ''}</div>
    <p class="suggested-by">${plural(a.votes, 'vote')} · Suggested by <strong>${escape(a.suggested_by)}</strong></p>
    <details class="event-results"><summary>View this round's results</summary><ul>${event.results.map(result => `<li>${escape(result.title)} — ${plural(result.votes, 'vote')}</li>`).join('')}</ul></details>
    </div></article>`;
}

function render() {
  if (!state) return;
  $('#identity-button').textContent = state.member ? state.member.name : 'Join the team';
  $('#identity-button').classList.toggle('signed-in', !!state.member);
  $('#round-label').textContent = `ROUND ${state.round} · TEAM BUILDER`;
  $('#idea-count').textContent = state.activities.length;
  $('#voter-count').textContent = `${state.voters} ${state.voters === 1 ? 'person' : 'people'} voting`;
  $('#my-votes-count').textContent = state.activities.filter(a => a.voted).length;
  const maxVotes = Math.max(0, ...state.activities.map(a => a.votes));
  const leaders = maxVotes > 0 ? state.activities.filter(a => a.votes === maxVotes) : [];
  if (leaders.length === 1) {
    $('#leader-summary').textContent = `${leaders[0].title} (${plural(maxVotes, 'vote')})`;
  } else if (leaders.length > 1) {
    $('#leader-summary').textContent = `${leaders.length}-way tie (${plural(maxVotes, 'vote')})`;
  } else {
    $('#leader-summary').textContent = 'No votes yet';
  }
  $('#sort').closest('label').hidden = view === 'past';
  $('#category-filters').hidden = view === 'past';
  const focusedVote = document.activeElement?.dataset.vote;
  if (view === 'past') {
    $('#board').innerHTML = state.events.length
      ? state.events.map(eventCard).join('')
      : '<div class="empty"><strong>No past team builders yet.</strong>Completed rounds and their vote totals will appear here.</div>';
  } else {
    let list = state.activities.filter(a => (view !== 'mine' || a.voted) && (categoryFilter === 'all' || a.category === categoryFilter));
    if ($('#sort').value === 'newest') list = [...list].sort((a, b) => b.id - a.id);
    let emptyHtml;
    if (categoryFilter !== 'all' && state.activities.length > 0) {
      emptyHtml = `<div class="empty"><strong>No ${escape(categoryFilter)} ideas yet.</strong>Try another category or suggest the first one.<br><button class="button subtle" data-reset-filter>Show all categories</button></div>`;
    } else {
      emptyHtml = `<div class="empty"><strong>${view === 'mine' ? 'No votes cast yet.' : 'No ideas on the board yet.'}</strong>${view === 'mine' ? 'Vote on ideas you like to collect your favorites here.' : 'Start the round by suggesting an outing for the team.'}<br><button class="button subtle" data-empty-action>${view === 'mine' ? 'Browse all ideas →' : '＋ Suggest the first activity'}</button></div>`;
    }
    $('#board').innerHTML = list.length ? list.map(a => card(a, maxVotes > 0 && a.votes === maxVotes, maxVotes)).join('') : emptyHtml;
  }
  if (focusedVote) $(`[data-vote="${focusedVote}"]`)?.focus({ preventScroll: true });
}

function setView(next) {
  view = next;
  document.querySelectorAll('[data-view]').forEach(button => {
    const active = button.dataset.view === view;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active);
  });
  render();
}

function setCategoryFilter(next) {
  categoryFilter = next;
  document.querySelectorAll('[data-category]').forEach(button => {
    const active = button.dataset.category === categoryFilter;
    button.classList.toggle('active', active);
    button.setAttribute('aria-pressed', active);
  });
  render();
}

function openDialog(id) {
  const dialog = $(id);
  dialog.querySelector('.form-error').textContent = '';
  dialog.showModal();
}

function requireMember(action) {
  if (state?.member) return action();
  pendingAction = action;
  $('#join-form').reset();
  $('#logout-button').hidden = true;
  openDialog('#join-dialog');
}

function openSuggestDialog(activity = null) {
  const form = $('#suggest-form');
  form.reset();
  form.dataset.round = state.round;
  if (activity) {
    form.dataset.editId = activity.id;
    form.elements.title.value = activity.title;
    form.elements.description.value = activity.description;
    form.elements.category.value = activity.category;
    form.elements.cost.value = activity.cost;
    form.elements.location.value = activity.location;
    $('#suggest-title').textContent = 'Edit your idea';
    $('#suggest-subtitle').textContent = 'Update the details for the team.';
    $('#suggest-submit').textContent = 'Save changes →';
  } else {
    delete form.dataset.editId;
    $('#suggest-title').textContent = "What's your idea?";
    $('#suggest-subtitle').textContent = 'A great team day starts with one suggestion.';
    $('#suggest-submit').textContent = 'Share with the team →';
  }
  openDialog('#suggest-dialog');
}

$('#suggest-button').addEventListener('click', () => requireMember(() => openSuggestDialog()));
$('#identity-button').addEventListener('click', () => {
  pendingAction = null;
  $('#join-form').elements.name.value = state?.member?.name || '';
  $('#logout-button').hidden = !state?.member;
  openDialog('#join-dialog');
});
document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => button.closest('dialog').close()));
$('#join-dialog').addEventListener('close', () => {
  if (!state?.member) pendingAction = null;
});
document.querySelectorAll('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
document.querySelectorAll('[data-category]').forEach(button => button.addEventListener('click', () => setCategoryFilter(button.dataset.category)));
$('#sort').addEventListener('change', render);

async function submitForm(form, operation) {
  if (busy) return;
  busy = true;
  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  form.querySelector('.form-error').textContent = '';
  try {
    await operation();
  } catch (error) {
    form.querySelector('.form-error').textContent = error.message;
  } finally {
    busy = false;
    submit.disabled = false;
  }
}

$('#join-form').addEventListener('submit', event => {
  event.preventDefault();
  submitForm(event.target, async () => {
    state = await api('join', { name: event.target.elements.name.value });
    render();
    $('#join-dialog').close();
    const action = pendingAction;
    pendingAction = null;
    if (action) await action();
  });
});
$('#logout-button').addEventListener('click', () => submitForm($('#join-form'), async () => {
  state = await api('logout', {});
  pendingAction = null;
  render();
  $('#join-dialog').close();
}));
$('#suggest-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  submitForm(form, async () => {
    const payload = { ...Object.fromEntries(new FormData(form)), round: Number(form.dataset.round) };
    const editId = form.dataset.editId;
    if (editId) {
      state = await api(`activities/${editId}`, payload, null, 'PATCH');
      render();
      $('#suggest-dialog').close();
      notify('Your idea was updated for the team!');
    } else {
      state = await api('activities', payload);
      setView('all');
      $('#suggest-dialog').close();
      notify('Your idea is on the board. Let the good times begin!');
    }
  });
});
$('#delete-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  submitForm(form, async () => {
    state = await api(`activities/${form.dataset.deleteId}`, { round: Number(form.dataset.round) }, null, 'DELETE');
    render();
    $('#delete-dialog').close();
    notify('Your idea was removed from the board.');
  });
});
$('#board').addEventListener('click', event => {
  if (event.target.closest('[data-reset-filter]')) return setCategoryFilter('all');
  const emptyAction = event.target.closest('[data-empty-action]');
  if (emptyAction) return view === 'mine' ? setView('all') : $('#suggest-button').click();
  const editButton = event.target.closest('[data-edit]');
  if (editButton && !busy) {
    const activity = state.activities.find(a => a.id === Number(editButton.dataset.edit));
    if (activity) requireMember(() => openSuggestDialog(activity));
    return;
  }
  const deleteButton = event.target.closest('[data-delete]');
  if (deleteButton && !busy) {
    const activity = state.activities.find(a => a.id === Number(deleteButton.dataset.delete));
    if (activity) {
      requireMember(() => {
        $('#delete-title').textContent = activity.title;
        $('#delete-form').dataset.deleteId = activity.id;
        $('#delete-form').dataset.round = state.round;
        openDialog('#delete-dialog');
      });
    }
    return;
  }
  const button = event.target.closest('[data-vote]');
  if (!button || busy) return;
  const activity = state.activities.find(a => a.id === Number(button.dataset.vote));
  if (!activity) return;
  const requestedRound = state.round;
  requireMember(async () => {
    busy = true;
    button.disabled = true;
    try {
      state = await api('vote', { round: requestedRound, activityId: activity.id, voted: !activity.voted });
      render();
    } catch (error) {
      notify(error.message, true);
    } finally {
      busy = false;
      button.disabled = false;
    }
  });
});
$('#organizer-button').addEventListener('click', () => {
  if (!state?.activities.length) return notify('Suggest an activity before deciding on a team builder.');
  $('#organizer-form').reset();
  $('#organizer-form').dataset.round = state.round;
  $('#winner-select').innerHTML = '<option value="">Choose the decided activity</option>' + state.activities.map(a => `<option value="${a.id}">${escape(a.title)} (${plural(a.votes, 'vote')})</option>`).join('');
  openDialog('#organizer-dialog');
});
$('#organizer-form').addEventListener('submit', event => {
  event.preventDefault();
  const form = event.target;
  submitForm(form, async () => {
    state = await api('reset', { round: Number(form.dataset.round), activityId: Number(form.elements.activityId.value) }, form.elements.key.value);
    form.reset();
    $('#organizer-dialog').close();
    setView('past');
    notify('Team builder saved! The idea board is ready for a fresh round.');
  });
});

function setSyncStatus(live) {
  const badge = $('#sync-status');
  if (!badge) return;
  badge.classList.toggle('reconnecting', !live);
  badge.lastElementChild.textContent = live ? 'Synced' : 'Reconnecting…';
}

async function refresh() {
  if (busy || document.hidden) return;
  const requestedRevision = revision;
  try {
    const next = await api('state');
    if (requestedRevision !== revision || busy) return;
    const changed = JSON.stringify(next) !== JSON.stringify(state);
    state = next;
    if (changed) render();
  } catch (error) {
    notify(`Couldn't refresh the board: ${error.message}`, true);
  }
}

function connectEvents() {
  if (typeof EventSource === 'undefined') return;
  const source = new EventSource('/api/events');
  const handleSync = event => {
    setSyncStatus(true);
    try {
      const payload = JSON.parse(event.data);
      if (!state || payload.version > state.version) refresh();
    } catch {
      refresh();
    }
  };
  source.addEventListener('connected', handleSync);
  source.addEventListener('update', handleSync);
  source.addEventListener('error', () => setSyncStatus(false));
}

refresh();
connectEvents();
setInterval(refresh, 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
