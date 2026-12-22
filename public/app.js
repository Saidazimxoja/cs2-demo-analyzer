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

let report = null;
let teamFilter = 'all';

function scrollToSection(id) {
  $(id).scrollIntoView({ behavior: 'smooth' });
}

/* ---------- Отчёт ---------- */

function showTab(name) {
  document.querySelectorAll('.dash-tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === name));
  document.querySelectorAll('.dash-content-pane').forEach((p) => { p.hidden = p.id !== `tab-${name}`; });
}

function renderReport(match) {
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

function renderMistakes() {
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
    item.addEventListener('click', () => open(m, item));
    return item;
  });
  function open(m, item) {
    items.forEach((i) => i.classList.toggle('active', i === item));
    detail.replaceChildren(
      el('h4', '', m.title),
      el('p', '', [player(m).name, `раунд ${m.round}`, `${clock(m.timeSec)} от начала раунда`, m.place, `тик ${m.tick}`].filter(Boolean).join(' • ')),
      el('p', '', m.text),
      el('p', '', el('strong', '', 'Совет: '), m.advice),
      el('p', '', `Посмотреть в CS2: откройте демку и введите в консоли demo_gototick ${Math.max(0, m.tick - 320)}`));
  }
  $('mistakesList').replaceChildren(...items);
  open(list[0], items[0]);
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

function sendFile(file) {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append('demo', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/matches');
    xhr.responseType = 'json';
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) setUploading(`Загрузка ${file.name}`, Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => (xhr.status === 202 ? resolve(xhr.response) : reject(new Error(xhr.response?.error ?? 'Не удалось загрузить файл.')));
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
    const { id } = await sendFile(file);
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
$('playerSelect').addEventListener('change', renderMistakes);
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
openFromUrl();
