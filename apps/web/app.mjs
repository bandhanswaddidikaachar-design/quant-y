import { QuantIdSession } from './quant-id.mjs';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const state = { focus: 'web', deepResearch: false, sources: [], steps: [], controller: null };
const focusNames = { web: 'Web', academic: 'Academic', news: 'News', finance: 'Finance', social: 'Social', video: 'Video', docs: 'Docs' };

function resetSearch() {
  state.controller?.abort();
  $('#inspector').classList.remove('open');
  $('#home-view').hidden = false;
  $('#answer-view').hidden = true;
  $('#query').value = '';
  $('#query').focus();
}

function selectFocus(focus) {
  state.focus = focus;
  $('#active-focus').textContent = focusNames[focus];
  $$('.focus-pill').forEach((button) => button.classList.toggle('selected', button.dataset.focus === focus));
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('quanty.theme', theme);
}

function inspectSource(id) {
  const card = $(`[data-source-card="${id}"]`);
  if (!card) return;
  $('#inspector').classList.add('open');
  $$('.source-card').forEach((element) => element.classList.toggle('highlighted', element === card));
  card.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  const excerpt = card.querySelector('blockquote');
  excerpt.tabIndex = -1;
  excerpt.focus({ preventScroll: true });
}

function sourceElement(source, preview = false) {
  const button = document.createElement('button');
  button.className = 'source-preview';
  button.dataset.source = source.id;
  const index = document.createElement('span');
  index.textContent = `[${source.id}] ${new URL(source.url).hostname}`;
  const title = document.createElement('strong');
  title.textContent = source.title;
  button.append(index, title);
  button.addEventListener('click', () => inspectSource(source.id));
  return button;
}

function renderSources(sources) {
  state.sources = sources;
  $('#source-strip').replaceChildren(...sources.slice(0, 4).map((source) => sourceElement(source, true)));
  $('#source-count').textContent = String(sources.length);
  $('#inspector-empty').hidden = sources.length > 0;
  const cards = sources.map((source) => {
    const card = document.createElement('article');
    card.className = 'source-card';
    card.dataset.sourceCard = source.id;
    card.id = `source-${source.id}`;
    const meta = document.createElement('div');
    meta.className = 'source-meta';
    const index = document.createElement('span');
    index.className = 'source-index';
    index.textContent = source.id;
    const publisher = document.createElement('span');
    publisher.textContent = `${source.publisher} · ${new URL(source.url).hostname}`;
    meta.append(index, publisher);
    const title = document.createElement('h3');
    title.textContent = source.title;
    const time = document.createElement('div');
    time.className = 'source-time';
    const published = source.publishedAt ? `Published ${source.publishedAt.slice(0, 10)} · ` : '';
    time.textContent = `${published}Retrieved ${source.fetchedAt.replace('T', ' ').replace('Z', ' UTC')}`;
    const excerpt = document.createElement('blockquote');
    excerpt.textContent = source.excerpt;
    const hash = document.createElement('div');
    hash.className = 'source-hash';
    hash.title = source.hash;
    hash.textContent = `SHA-256 ${source.hash}`;
    const link = document.createElement('a');
    link.className = 'source-link';
    link.href = source.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = 'Open Original ↗';
    card.append(meta, title, time, excerpt, hash, link);
    return card;
  });
  $('#source-cards').replaceChildren(...cards);
}

function renderAnswer(text) {
  const fragment = document.createDocumentFragment();
  const citationPattern = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
  let cursor = 0;
  for (const match of text.matchAll(citationPattern)) {
    fragment.append(document.createTextNode(text.slice(cursor, match.index)));
    const ids = match[1].split(',').map((id) => Number(id.trim()));
    ids.forEach((id, index) => {
      if (index > 0) fragment.append(document.createTextNode(', '));
      const button = document.createElement('button');
      button.className = 'citation';
      button.dataset.citation = id;
      button.textContent = id;
      button.setAttribute('aria-label', `Inspect source ${id}`);
      button.addEventListener('click', () => inspectSource(id));
      fragment.append(button);
    });
    cursor = match.index + match[0].length;
  }
  fragment.append(document.createTextNode(text.slice(cursor)));
  const prose = $('#answer-prose');
  prose.replaceChildren(fragment);
  prose.style.whiteSpace = 'pre-wrap';
}

function renderSteps() {
  const items = state.steps.map((step) => {
    const item = document.createElement('li');
    item.textContent = `${step.phase}: ${step.id ? `${step.id} ` : ''}${step.query ?? ''} — ${step.status}${step.sourceCount === undefined ? '' : ` (${step.sourceCount} sources)`}`;
    return item;
  });
  $('#research-tree').replaceChildren(...items);
}

function handleEvent(event, data) {
  if (event === 'step') {
    state.steps.push(data);
    if (data.phase === 'plan' && data.plan) $('#research-summary').textContent = `${data.plan.subQueries.length} research sub-queries`;
    if (state.deepResearch) renderSteps();
    $('#status-line').textContent = `${data.phase} · ${data.status}`;
  } else if (event === 'sources') {
    renderSources(data.sources);
  } else if (event === 'delta') {
    renderAnswer(data.text);
    $('#status-line').textContent = 'Answer grounded in retrieved sources';
  } else if (event === 'citation_fault') {
    $('#status-line').textContent = `${data.faults.length} ungrounded citation marker(s) blocked`;
  } else if (event === 'error') {
    $('#answer-error').textContent = data.message;
    $('#answer-error').hidden = false;
    $('#status-line').textContent = 'No unverified answer was rendered';
  } else if (event === 'done') {
    $('#status-line').textContent = data.citationFaultCount ? `Complete · ${data.citationFaultCount} citation fault(s) blocked` : 'Complete · citations verified';
  }
}

async function consumeSse(response) {
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(payload.error ?? `Request failed with HTTP ${response.status}`);
  }
  if (!response.body) throw new Error('Streaming response is unavailable');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { value, done } = await reader.read();
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });
    const events = buffer.split(/\r?\n\r?\n/);
    buffer = events.pop() ?? '';
    for (const block of events) {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const raw = block.match(/^data: (.+)$/m)?.[1];
      if (event && raw) handleEvent(event, JSON.parse(raw));
    }
    if (done) break;
  }
}

async function submitSearch(event) {
  event.preventDefault();
  const query = $('#query').value.trim();
  if (query.length < 2) return;
  state.controller?.abort();
  state.controller = new AbortController();
  state.steps = [];
  state.sources = [];
  $('#home-view').hidden = true;
  $('#answer-view').hidden = false;
  $('#answer-query').textContent = query;
  $('#answer-focus').textContent = focusNames[state.focus];
  $('#answer-tier').textContent = state.deepResearch ? 'Core' : $('#tier').selectedOptions[0].text;
  $('#answer-research').hidden = !state.deepResearch;
  $('#research-panel').hidden = !state.deepResearch;
  $('#answer-prose').replaceChildren();
  $('#source-strip').replaceChildren();
  $('#source-cards').replaceChildren();
  $('#source-count').textContent = '0';
  $('#inspector-empty').hidden = false;
  $('#answer-error').hidden = true;
  $('#status-line').textContent = 'Retrieving provenance-verified sources…';
  $('#search-form button[type="submit"]').disabled = true;
  try {
    const headers = { 'content-type': 'application/json', accept: 'text/event-stream' };
    const bearer = identity.session?.idToken ?? identity.session?.accessToken;
    if (bearer) headers.authorization = `Bearer ${bearer}`;
    const response = await fetch('/api/answer', {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, focus: state.focus, tier: $('#tier').value, deepResearch: state.deepResearch }),
      signal: state.controller.signal,
    });
    await consumeSse(response);
  } catch (error) {
    if (error.name !== 'AbortError') {
      $('#answer-error').textContent = error.message;
      $('#answer-error').hidden = false;
      $('#status-line').textContent = 'Answer request failed';
    }
  } finally {
    $('#search-form button[type="submit"]').disabled = false;
  }
}

const commands = [
  { label: 'New search', hint: 'Home', run: resetSearch },
  { label: 'Toggle Deep Research', hint: 'Core', run: () => $('#deep-toggle').click() },
  { label: 'Switch light / dark theme', hint: 'Appearance', run: () => $('#theme-toggle').click() },
  { label: 'QuantID sign in / account', hint: 'Identity', run: () => $('#identity-button').click() },
  ...Object.entries(focusNames).map(([value, label]) => ({ label: `${label} focus`, hint: 'Focus mode', run: () => selectFocus(value) })),
];

function renderCommands(filter = '') {
  const matches = commands.filter((command) => command.label.toLowerCase().includes(filter.toLowerCase()));
  $('#command-results').replaceChildren(...matches.map((command) => {
    const button = document.createElement('button');
    button.className = 'command-item';
    const label = document.createElement('span');
    label.textContent = command.label;
    const hint = document.createElement('small');
    hint.textContent = command.hint;
    button.append(label, hint);
    button.addEventListener('click', () => { $('#command-palette').close(); command.run(); });
    return button;
  }));
}

function openCommands() {
  renderCommands();
  $('#command-palette').showModal();
  $('#command-input').value = '';
  $('#command-input').focus();
}

$('#search-form').addEventListener('submit', submitSearch);
$('#query').addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); $('#search-form').requestSubmit(); }
});
$$('.focus-pill').forEach((button) => button.addEventListener('click', () => selectFocus(button.dataset.focus)));
$('#deep-toggle').addEventListener('click', () => {
  state.deepResearch = !state.deepResearch;
  $('#deep-toggle').setAttribute('aria-pressed', String(state.deepResearch));
  if (state.deepResearch) $('#tier').value = 'core';
});
$('#new-search').addEventListener('click', resetSearch);
$('#mobile-new').addEventListener('click', resetSearch);
$('#focus-scroll').addEventListener('click', () => $('#focus-modes').scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
$('#theme-toggle').addEventListener('click', () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'));
$('#inspector-close')?.addEventListener('click', () => $('#inspector').classList.remove('open'));
$('#command-trigger').addEventListener('click', openCommands);
$('#command-input').addEventListener('input', (event) => renderCommands(event.target.value));
$('#research-summary').addEventListener('click', () => { $('#research-tree').hidden = !$('#research-tree').hidden; });
document.addEventListener('keydown', (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); openCommands(); }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') { event.preventDefault(); resetSearch(); }
  if (event.key === 'Escape') $('#inspector').classList.remove('open');
});

setTheme(localStorage.getItem('quanty.theme') ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
const identity = new QuantIdSession(null, (session) => {
  const displayName = session?.claims.name ?? session?.claims.preferred_username ?? session?.claims.email ?? 'QuantID';
  const email = session?.claims.email;
  const secondary = session
    ? (email && email !== displayName ? email : (session.claims.org ?? 'Personal · sign out'))
    : 'Sign in';
  const avatar = $('#identity-button .avatar');
  if (avatar) avatar.textContent = session ? (displayName.trim().slice(0, 1).toUpperCase() || 'Q') : 'Q';
  $('#identity-button strong').textContent = displayName;
  $('#identity-button small').textContent = secondary;
  $('#identity-button').title = session
    ? `${displayName}${email && email !== displayName ? ` (${email})` : ''} — click to sign out`
    : 'Sign in with QuantID';
});
$('#identity-button').addEventListener('click', async () => {
  try {
    if (identity.session) identity.signOut();
    else await identity.signIn();
  } catch (error) {
    $('#identity-button small').textContent = error.message;
  }
});
const config = await fetch('/api/config').then((response) => response.json()).catch(() => ({ quantId: null }));
identity.config = config.quantId;
await identity.completeCallback().catch((error) => { $('#identity-button small').textContent = error.message; });
