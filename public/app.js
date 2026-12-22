const $ = (id) => document.getElementById(id);

/** Ники приходят из демки, поэтому весь текст вставляется только через textContent. */
function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
}

const SEVERITY = { high: ['error', 'Серьёзная'], medium: ['warning', 'Средняя'], low: ['info', 'Незначительная'] };
const clock = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
const mapTitle = (map) => (map ?? '').replace(/^(de|cs|ar)_/, '') || 'Карта';
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let current = null;
let report = null;
let teamFilter = 'all';
let openMistake = null;

function scrollToSection(id) {
  $(id).scrollIntoView({ behavior: 'smooth' });
}

/* ---------- Отчёт ---------- */

function showTab(name) {
  document.querySelector('.clip-video')?.pause();
  document.querySelectorAll('.dash-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.dash-content-pane').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
}

function renderReport(match) {
  current = match;
  current.clips ??= {};
  report = match.result;
  teamFilter = 'all';
  const { teams, rounds, mistakes, players } = report;

  $('reportNote').textContent = match.sample
    ? 'Это пример с вымышленными данными. Загрузите свою демку, чтобы увидеть настоящий разбор.'
    : `${match.fileName}. Ссылка в адресной строке открывает этот разбор.`;
  $('mapName').textContent = mapTitle(report.map);
  $('matchMeta').replaceChildren(
    el('span', '', `Длительность: ${clock(report.durationSec)}`),
    el('span', '', `Сыграно раундов: ${rounds.length}`),
    ...(report.surrendered ? [el('span', '', `Сдалась: ${teams[report.surrendered].name}`)] : []),
  );
  const block = (t) => el('div', 'team-block',
    el('span', 'team-name', `${t.name} (старт за ${t.startSide})`), el('span', 'team-score', String(t.score)));
  $('scoreboard').replaceChildren(block(teams.a), el('div', 'vs-divider', 'VS'), block(teams.b));
  $('roundCount').textContent = rounds.length;
  $('mistakeCount').textContent = mistakes.length;

  $('teamFilter').replaceChildren(...[['all', 'Все игроки'], ['a', teams.a.name], ['b', teams.b.name]].map(([key, label]) => {
    const button = el('button', 'team-filter-btn', label);
    button.dataset.team = key;
    button.addEventListener('click', () => { teamFilter = key; renderPlayers(); });
    return button;
  }));
  renderPlayers();
  $('roundsGrid').replaceChildren(...rounds.map(roundCard));

  const select = $('playerSelect');
  select.replaceChildren(new Option('Все игроки', ''), ...players.map((p) => new Option(`${p.name} (${p.mistakes})`, p.id)));
  renderMistakes();
  renderChat();
  showTab('teams');
  $('report').hidden = false;
}

function renderPlayers() {
  document.querySelectorAll('#teamFilter button').forEach((b) => b.classList.toggle('active', b.dataset.team === teamFilter));
  $('playersBody').replaceChildren(...report.players
    .filter((p) => teamFilter === 'all' || p.team === teamFilter)
    .map((p) => {
      const link = el('button', 'player-link', p.name);
      const badge = p.mistakes <= 2 ? 'badge-green' : p.mistakes <= 5 ? 'badge-yellow' : 'badge-red';
      const row = el('tr', '',
        el('td', '', el('div', 'player-cell',
          el('div', `avatar ${p.team}`, [...p.name][0]?.toUpperCase() ?? '?'),
          el('div', '', link, el('span', '', report.teams[p.team].name)))),
        el('td', '', `${p.kills} / ${p.deaths} / ${p.assists}`),
        el('td', 'highlight-score', p.rating.toFixed(2)),
        el('td', '', p.adr.toFixed(1)),
        el('td', '', `${p.kast}%`),
        el('td', '', `${p.hsPct}%`),
        el('td', '', `${p.openingKills} / ${p.openingDeaths}`),
        el('td', '', el('span', badge, String(p.mistakes))));
      row.addEventListener('click', () => {
        $('playerSelect').value = p.id;
        renderMistakes();
        showTab('mistakes');
        document.querySelector('.dash-tabs').scrollIntoView({ behavior: 'smooth' });
      });
      return row;
    }));
}

function roundCard(r) {
  const { teams, players } = report;
  const name = (id) => players.find((p) => p.id === id)?.name ?? 'Игрок';
  return el('div', `round-card ${r.winner}`,
    el('div', 'round-num', `Раунд ${r.number} • ${r.score.a}:${r.score.b}`),
    el('div', 'round-type', `${r.reason} • ${clock(r.durationSec)}`),
    el('div', 'round-winner', `Победа: ${teams[r.winner].name} (${r.winnerSide})`),
    el('p', '', `${teams.a.name}: ${r.buy.a}, $${r.equip.a}`),
    el('p', '', `${teams.b.name}: ${r.buy.b}, $${r.equip.b}`),
    r.opening && el('p', '', `Первое убийство: ${name(r.opening.killer)} → ${name(r.opening.victim)} (${clock(r.opening.timeSec)})`));
}

function renderMistakes(selectedId = null) {
  const id = $('playerSelect').value;
  const list = report.mistakes.filter((m) => !id || m.player === id);
  const player = (m) => report.players.find((p) => p.id === m.player);
  const detail = $('mistakeDetail');

  if (!list.length) {
    $('mistakesList').replaceChildren(el('p', 'empty', 'Ошибок по нашим правилам не найдено.'));
    detail.hidden = true;
    return;
  }
  detail.hidden = false;
  const items = list.map((m) => {
    const [style, label] = SEVERITY[m.severity];
    const item = el('button', 'mistake-item',
      el('span', `mistake-badge ${style}`, `${label} • ${m.side}`),
      el('h4', '', `Раунд ${m.round} • ${player(m).name}`),
      el('p', '', m.title));
    if (current.clips[m.id]) item.prepend(el('span', 'clip-tag', 'видео'));
    item.addEventListener('click', () => open(m, item));
    return item;
  });
  function open(m, item) {
    openMistake = m.id;
    items.forEach((i) => i.classList.toggle('active', i === item));
    detail.replaceChildren(
      clipBox(m),
      el('h4', '', m.title),
      el('p', '', [player(m).name, `раунд ${m.round}`, `${clock(m.timeSec)} от начала раунда`, m.place, `тик ${m.tick}`].filter(Boolean).join(' • ')),
      el('p', '', m.text),
      el('p', '', el('strong', '', 'Совет: '), m.advice),
      el('p', '', `Посмотреть в CS2: откройте демку и введите в консоли demo_gototick ${Math.max(0, m.tick - 320)}`));
  }
  $('mistakesList').replaceChildren(...items);
  const index = Math.max(0, list.findIndex((m) => m.id === selectedId));
  open(list[index], items[index]);
}

/* ---------- Видео к ошибке ---------- */

const ownerKey = (id) => localStorage.getItem(`owner:${id}`);
const clipUrl = (match, m) => `/api/matches/${match.id}/clips/${m.id}`;

function clipBox(m) {
  const match = current;
  const canEdit = !match.sample && Boolean(ownerKey(match.id));
  const expires = match.clips[m.id];
  const status = el('p', 'clip-status');
  status.setAttribute('role', 'status');
  const box = el('div', 'clip-box');

  if (expires) {
    const video = el('video', 'clip-video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.src = `${clipUrl(match, m)}?v=${encodeURIComponent(expires)}`;
    video.addEventListener('error', () => {
      status.textContent = 'Браузер не смог открыть видео. Сохраните его в MP4 с кодеком H.264 и загрузите снова.';
    });
    const speeds = [0.25, 0.5, 1].map((rate) => {
      const button = el('button', `team-filter-btn${rate === 1 ? ' active' : ''}`, `${String(rate).replace('.', ',')}×`);
      button.addEventListener('click', () => {
        video.playbackRate = rate;
        speeds.forEach((b) => b.classList.toggle('active', b === button));
      });
      return button;
    });
    const download = el('a', 'team-filter-btn', 'Скачать MP4');
    download.href = clipUrl(match, m);
    download.download = `round-${m.round}-${m.id}.mp4`;
    box.append(video, el('div', 'clip-controls', ...speeds, download));
    status.textContent = `Видео хранится до ${new Date(expires).toLocaleDateString('ru-RU')}.`;
  } else {
    box.append(el('div', 'clip-empty', match.sample
      ? 'Здесь будет видео момента. Загрузите свою демку, чтобы прикреплять клипы.'
      : canEdit ? 'Запишите этот момент в CS2 и прикрепите видео MP4.' : 'Видео к этому моменту не прикреплено.'));
  }

  if (canEdit) {
    const input = el('input', 'visually-hidden');
    input.type = 'file';
    input.accept = 'video/mp4,.mp4';
    const pick = el('button', 'btn btn-primary', expires ? 'Заменить видео' : 'Прикрепить MP4');
    const remove = expires && el('button', 'btn btn-outline', 'Удалить видео');
    const run = async (action) => {
      pick.disabled = true;
      if (remove) remove.disabled = true;
      try {
        match.clips = (await action()).clips;
        // Пока шла загрузка, пользователь мог открыть другую ошибку или матч.
        if (current === match) renderMistakes(openMistake);
      } catch (err) {
        status.textContent = err.message;
        pick.disabled = false;
        if (remove) remove.disabled = false;
      }
    };
    pick.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      if (!/\.mp4$/i.test(file.name)) {
        status.textContent = 'Нужен файл MP4.';
        return;
      }
      run(() => sendFile(file, clipUrl(match, m), (p) => { status.textContent = `Загрузка видео: ${p}%`; }, ownerKey(match.id)));
    });
    remove?.addEventListener('click', () => {
      if (!confirm('Удалить видео? Восстановить его не получится.')) return;
      run(async () => {
        const res = await fetch(clipUrl(match, m), { method: 'DELETE', headers: { 'X-Owner-Key': ownerKey(match.id) } });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error);
        return body;
      });
    });
    box.append(el('div', 'clip-controls', pick, remove, input));
  }
  box.append(status);
  return box;
}

/* ---------- ИИ-ассистент ---------- */

const SUGGESTIONS = ['Почему закончилось с таким счётом?', 'Кто сыграл лучше всех?', 'Над чем поработать каждой команде?'];
const chats = new Map();

function chatOf(match) {
  if (!chats.has(match.id)) chats.set(match.id, { messages: [], pending: null, error: '' });
  return chats.get(match.id);
}

function chatBlockedReason(match) {
  if (match.sample) return 'Загрузите свою демку, чтобы задавать вопросы о матче.';
  if (!ownerKey(match.id)) return 'Задавать вопросы может только тот, кто загрузил матч.';
  if (!match.assistant) return 'Ассистент не настроен: на сервере не задан ключ API.';
  return '';
}

function renderChat() {
  const match = current;
  const chat = chatOf(match);
  const blocked = chatBlockedReason(match);
  const bubble = (role, text) => el('div', `chat-msg ${role === 'user' ? 'user' : 'ai'}`, el('div', 'msg-text', text));
  const nodes = [bubble('assistant', blocked || 'Спросите что-нибудь об этом матче: я вижу статистику, раунды и найденные ошибки.')];
  if (!blocked && !chat.messages.length) {
    nodes.push(el('div', 'chat-suggestions', ...SUGGESTIONS.map((text) => {
      const button = el('button', 'team-filter-btn', text);
      button.addEventListener('click', () => ask(text));
      return button;
    })));
  }
  nodes.push(...chat.messages.map((m) => bubble(m.role, m.content)));
  if (chat.pending !== null) nodes.push(bubble('assistant', chat.pending || 'Думаю...'));
  if (chat.error) nodes.push(el('p', 'upload-error', chat.error));
  const box = $('chatMessages');
  box.replaceChildren(...nodes);
  box.scrollTop = box.scrollHeight;
  $('chatInput').disabled = Boolean(blocked);
  $('chatSend').disabled = Boolean(blocked) || chat.pending !== null;
}

async function* readLines(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buffer += value;
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) if (line) yield JSON.parse(line);
  }
}

async function ask(question) {
  const match = current;
  const chat = chatOf(match);
  const text = question.trim();
  if (!text || chat.pending !== null || chatBlockedReason(match)) return;
  const refresh = () => { if (current === match) renderChat(); };
  const history = [...chat.messages, { role: 'user', content: text }];
  const before = chat.messages;
  Object.assign(chat, { messages: history, pending: '', error: '' });
  $('chatInput').value = '';
  refresh();
  let finished = false;
  try {
    const res = await fetch(`/api/matches/${match.id}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Owner-Key': ownerKey(match.id) },
      body: JSON.stringify({ messages: history }),
    });
    if (!res.ok) throw new Error((await res.json()).error);
    for await (const event of readLines(res.body)) {
      if (event.text) {
        chat.pending += event.text;
        refresh();
      } else if (event.error) {
        chat.error = event.error;
      } else if (event.done) {
        finished = true;
      }
    }
    if (!finished && !chat.error) chat.error = 'Ответ оборвался. Попробуйте ещё раз.';
  } catch (err) {
    chat.error = err instanceof TypeError ? 'Связь с сервером прервалась. Попробуйте ещё раз.' : err.message;
  }
  const answer = chat.pending;
  chat.pending = null;
  if (answer.trim()) {
    chat.messages = [...history, { role: 'assistant', content: answer }];
  } else {
    // Без ответа вопрос возвращается в поле ввода, чтобы его можно было повторить.
    chat.messages = before;
    chat.error ||= 'Ассистент не дал ответа. Попробуйте ещё раз.';
    if (current === match && !$('chatInput').value) $('chatInput').value = text;
  }
  refresh();
}

/* ---------- Загрузка ---------- */

function setUploading(text, percent = null) {
  $('dropzoneContent').hidden = true;
  $('uploadingState').hidden = false;
  $('uploadError').hidden = true;
  $('uploadStatusText').textContent = text;
  $('progressFill').style.width = `${percent ?? 100}%`;
  $('progressPercent').textContent = percent === null ? '' : `${percent}%`;
}

function resetUpload(error) {
  $('dropzoneContent').hidden = false;
  $('uploadingState').hidden = true;
  $('fileInput').value = '';
  $('uploadError').hidden = !error;
  $('uploadError').textContent = error ?? '';
}

/** Показывает, остановлена ли загрузка на сервере. */
async function checkPaused() {
  const status = await fetch('/api/status').then((r) => r.json()).catch(() => null);
  const paused = status?.uploadsPaused === true;
  $('uploadPaused').hidden = !paused;
  return paused;
}

async function sendFile(file, url, onProgress, key) {
  // Проверка до отправки, чтобы не передавать большой файл впустую.
  if (await checkPaused()) throw new Error('Загрузка временно остановлена. Попробуйте позже.');
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    if (key) xhr.setRequestHeader('X-Owner-Key', key);
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve(xhr.response) : reject(new Error(xhr.response?.error ?? 'Не удалось загрузить файл.')));
    xhr.onerror = () => reject(new Error('Связь с сервером прервалась. Попробуйте ещё раз.'));
    xhr.send(form);
  });
}

async function fetchMatch(id) {
  const res = await fetch(`/api/matches/${encodeURIComponent(id)}`);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error);
  return body;
}

async function waitForMatch(id) {
  for (;;) {
    const match = await fetchMatch(id);
    if (match.status === 'done') return match;
    if (match.status === 'failed') throw new Error(match.error);
    setUploading(match.ahead ? `В очереди, впереди матчей: ${match.ahead}` : 'Анализируем матч...');
    await wait(1500);
  }
}

let busy = false;
async function upload(file) {
  if (busy || !file) return;
  if (!/\.dem$/i.test(file.name)) return resetUpload('Нужен файл .dem. Если демка в архиве, сначала распакуйте её.');
  busy = true;
  try {
    setUploading(`Загрузка ${file.name}`, 0);
    const { id, ownerKey: key } = await sendFile(file, '/api/matches', (p) => setUploading(`Загрузка ${file.name}`, p));
    localStorage.setItem(`owner:${id}`, key);
    history.pushState(null, '', `?match=${id}`);
    renderReport(await waitForMatch(id));
    resetUpload();
    scrollToSection('dashboard');
  } catch (err) {
    resetUpload(err.message);
  } finally {
    busy = false;
  }
}

/* ---------- Запуск ---------- */

async function openFromUrl() {
  const id = new URLSearchParams(location.search).get('match');
  if (id) {
    try {
      const match = await waitForMatch(id);
      resetUpload();
      renderReport(match);
      scrollToSection('dashboard');
      return;
    } catch (err) {
      resetUpload(err.message);
      scrollToSection('upload');
    }
  }
  await openSample();
}

async function openSample() {
  try {
    renderReport(await fetchMatch('sample'));
  } catch {
    $('reportNote').textContent = 'Не удалось загрузить разбор. Обновите страницу.';
  }
}

document.querySelectorAll('[data-scroll]').forEach((b) => b.addEventListener('click', () => scrollToSection(b.dataset.scroll)));
document.querySelectorAll('.dash-tab').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('sampleBtn').addEventListener('click', async () => {
  history.pushState(null, '', location.pathname);
  await openSample();
  scrollToSection('dashboard');
});
$('chatForm').addEventListener('submit', (e) => {
  e.preventDefault();
  ask($('chatInput').value);
});
$('playerSelect').addEventListener('change', () => renderMistakes());
$('fileInput').addEventListener('change', (e) => upload(e.target.files[0]));

const dropzone = $('dropzone');
dropzone.addEventListener('dragover', (e) => { e.preventDefault(); dropzone.classList.add('dragover'); });
dropzone.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  upload(e.dataTransfer.files[0]);
});
window.addEventListener('popstate', openFromUrl);
checkPaused();
openFromUrl();
