'use strict';

const $ = selector => document.querySelector(selector);
let state = null;
let view = 'all';
let busy = false;
let revision = 0;
let pendingAction = null;
let noticeTimer;
const themes = {
  'Food & drink': '♨',
  'Adventure': '☀',
  'Creative': '✦',
  'Games': '⚄',
  'Give back': '♥',
  'Other': '☺'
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

function card(a, leader) {
  const icon = themes[a.category] || '☺';
  const themeIndex = Object.keys(themes).indexOf(a.category);
  const theme = themeIndex >= 0 ? themeIndex : 5;
  const actions = a.can_manage
    ? `<div class="card-actions"><button type="button" class="card-action" data-edit="${a.id}" aria-label="Edit ${escape(a.title)}">Edit</button><button type="button" class="card-action danger" data-delete="${a.id}" aria-label="Delete ${escape(a.title)}">Delete</button></div>`
    : '';
  return `<article class="activity-card">
    <div class="card-banner theme-${theme}"><span class="category-icon" aria-hidden="true">${icon}</span><span class="category-tag">${escape(a.category)}</span></div>
    <div class="card-content"><h3>${escape(a.title)}</h3>
    ${a.description ? `<p class="description">${escape(a.description)}</p>` : ''}
    <div class="details">${a.location ? `<span>⌖ ${escape(a.location)}</span>` : ''}${a.cost ? `<span>◈ ${escape(a.cost)}</span>` : ''}</div>
    <div class="card-meta"><p class="suggested-by">Suggested by <strong>${escape(a.suggested_by)}</strong></p>${actions}</div>
    <div class="vote-row"><span class="vote-count"><strong>${a.votes}</strong> ${a.votes === 1 ? 'vote' : 'votes'}</span>
    <button class="vote-button ${a.voted ? 'selected' : ''}" data-vote="${a.id}" aria-pressed="${a.voted}" aria-label="${a.voted ? 'Remove vote for' : 'Vote for'} ${escape(a.title)}">${a.voted ? '✓ Voted' : '＋ Vote'}</button></div>
    ${leader ? '<span class="leader-label">✧ A team favorite</span>' : ''}</div></article>`;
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
  $('#identity-button').textContent = state.member ? `☺ ${state.member.name}` : 'Join the team';
  $('#round-label').textContent = `ROUND ${state.round} · THE NEXT TEAM BUILDER`;
  $('#idea-count').textContent = state.activities.length;
  $('#voter-count').textContent = `${state.voters} ${state.voters === 1 ? 'person' : 'people'} voting`;
  $('#my-votes-count').textContent = state.activities.filter(a => a.voted).length;
  $('#sort').closest('label').hidden = view === 'past';
  const focusedVote = document.activeElement?.dataset.vote;
  if (view === 'past') {
    $('#board').innerHTML = state.events.length
      ? state.events.map(eventCard).join('')
      : '<div class="empty"><strong>The good times are ahead.</strong>Decided team builders and their results will live here.</div>';
  } else {
    let list = state.activities.filter(a => view !== 'mine' || a.voted);
    if ($('#sort').value === 'newest') list = [...list].sort((a, b) => b.id - a.id);
    const maxVotes = Math.max(0, ...state.activities.map(a => a.votes));
    $('#board').innerHTML = list.length ? list.map(a => card(a, maxVotes > 0 && a.votes === maxVotes)).join('')
      : `<div class="empty"><strong>${view === 'mine' ? 'Your favorites go here.' : 'Every great team day starts with an idea.'}</strong>${view === 'mine' ? 'Vote on the idea board to add your favorites.' : 'Be the first to suggest something fun for the team.'}<br><button class="button subtle" data-empty-action>${view === 'mine' ? 'Explore the ideas →' : '＋ Suggest the first activity'}</button></div>`;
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
  badge.lastElementChild.textContent = live ? 'Live' : 'Reconnecting…';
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
