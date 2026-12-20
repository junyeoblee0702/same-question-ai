"use strict";
// 화면은 data/에 저장된 GenRank.com API 응답만 읽는다. API 키가 브라우저에 오지 않는다.

// model_id 앞부분으로 서비스 이름을 붙인다. 모르는 모델은 API가 준 name을 그대로 쓴다.
const SURFACES = [
  ["openai/", "ChatGPT"],
  ["anthropic/", "Claude"],
  ["google/gemini", "Gemini"],
  ["serpapi/google-ai-overview", "구글 AI 개요"],
  ["serpapi/naver-ai-overview", "네이버 AI 브리핑"],
  ["serpapi/naver-ai-mode", "네이버 AI탭"],
];
const SOURCE_TYPES = {
  portal: "포털", social: "SNS", community: "커뮤니티", directory: "모음 사이트", shopping: "쇼핑",
  media: "언론", reference: "참고 자료", public: "공공 기관", other: "기타",
};
const SHOW = 5; // 답안지마다 보여 줄 순서 수

const main = typeof document !== "undefined" ? document.getElementById("main") : null;
const cache = new Map();

function getJSON(path) {
  if (!cache.has(path)) {
    // 15초 안에 오지 않으면 오류 안내로 넘어간다
    cache.set(path, fetch(path, { signal: AbortSignal.timeout(15000) }).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${path}`);
      return r.json();
    }).catch((e) => { cache.delete(path); throw e; }));
  }
  return cache.get(path);
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

function surfaceName(model) {
  const hit = SURFACES.find(([prefix]) => model.model_id.startsWith(prefix));
  return hit ? hit[1] : model.name;
}

function fmtWeek(start) {
  const d = new Date(`${start}T00:00:00+09:00`);
  const e = new Date(d.getTime() + 6 * 864e5);
  const kst = (x) => new Date(x.getTime() + 9 * 36e5); // 한국 시간으로 날짜를 읽는다
  const a = kst(d), b = kst(e);
  const end = a.getUTCMonth() === b.getUTCMonth() ? `${b.getUTCDate()}일` : `${b.getUTCMonth() + 1}월 ${b.getUTCDate()}일`;
  return `${a.getUTCFullYear()}년 ${a.getUTCMonth() + 1}월 ${a.getUTCDate()}일~${end}`;
}

function sourceLine(weeks) {
  const ws = [].concat(weeks).sort();
  const label = ws[0] === ws[ws.length - 1] ? `${fmtWeek(ws[0])} 주` : `${fmtWeek(ws[0])} 주부터 ${fmtWeek(ws[ws.length - 1])} 주까지`;
  return `출처: <a href="https://www.genrank.com/ko-kr" rel="noopener">GenRank.com</a>, ${esc(label)} 측정.
    순서와 횟수는 AI 답에 이름이 나온 차례와 횟수일 뿐, 좋고 나쁨을 뜻하지 않습니다.`;
}

// ---- 데이터 풀기 ----

// 한 질문의 결과를 화면에 쓰기 좋은 모양으로 바꾼다. 숫자는 고치지 않고 순서만 따른다.
function shape(q) {
  const models = [...q.models].sort((a, b) => b.weight - a.weight);
  const sheets = models.map((m) => {
    const r = q.responses.find((x) => x.model_id === m.model_id);
    const ok = r && r.status === "ok" && r.entities.length > 0;
    return { model: m, name: surfaceName(m), response: r, ok, entities: ok ? r.entities : [] };
  });
  const byEntity = new Map();
  for (const s of sheets) {
    for (const e of s.entities) {
      if (!byEntity.has(e.slug)) byEntity.set(e.slug, { ...e, ranks: new Map() });
      const row = byEntity.get(e.slug);
      if (!row.ranks.has(s.model.model_id)) row.ranks.set(s.model.model_id, e.rank);
    }
  }
  const entities = [...byEntity.values()].sort((a, b) =>
    b.ranks.size - a.ranks.size || avg(a.ranks) - avg(b.ranks));
  return { q, sheets, entities, answered: sheets.filter((s) => s.ok).length };
}
// 답에 나온 차례대로 묶는다. 공동 순위는 한 묶음이고, API 순위가 1, 1, 2, 5처럼 건너뛰어도 빈 묶음이 없다.
function rankGroups(sheet) {
  const groups = [];
  for (const e of sheet.entities) {
    if (groups.length && groups[groups.length - 1][0].rank === e.rank) groups[groups.length - 1].push(e);
    else groups.push([e]);
  }
  return groups;
}
const groupNames = (g) => (g ?? []).map((e) => e.name).join(", ");
const avg = (ranks) => [...ranks.values()].reduce((x, y) => x + y, 0) / ranks.size;

// 이 질문의 답들이 든 출처를 도메인별로 묶는다.
function sources(sheets) {
  const map = new Map();
  for (const s of sheets) {
    for (const c of (s.response?.citations ?? [])) {
      if (!map.has(c.domain)) map.set(c.domain, { domain: c.domain, type: c.type, url: c.url, by: new Set() });
      map.get(c.domain).by.add(s.name);
    }
  }
  return [...map.values()].sort((a, b) => b.by.size - a.by.size || a.domain.localeCompare(b.domain));
}

// 방법론의 큰 판이 바뀐 주 앞은 서로 견줄 수 없어 뺀다(GenRank.com API 문서).
function comparableWeeks(history) {
  const weeks = history.weeks ?? [];
  if (!weeks.length) return [];
  const major = (w) => String(w.methodology_version).split(".")[0];
  const last = major(weeks[weeks.length - 1]);
  let i = weeks.length;
  while (i > 0 && major(weeks[i - 1]) === last) i--;
  return weeks.slice(i).map((w) => w.week_start);
}
// 이 질문의 4주 횟수가 계산 방법이 크게 바뀐 주를 걸치는가
function mixedMethod(q, data) {
  const weeks = comparableWeeks(data.history ?? {});
  return Boolean(weeks.length && q.cells_4w?.from_week && q.cells_4w.from_week < weeks[0]);
}

function plainText(md) {
  return String(md ?? "")
    .replace(/^\s*\|.*$/gm, "") // 마크다운 표 줄
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\[\d+(,\s*\d+)*\]/g, "") // 답 속 출처 번호 [1]
    .replace(/[*_#>`]+/g, "")
    .replace(/\s+/g, " ").trim();
}

function excerpt(md, max = 120) {
  const t = plainText(md);
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf(". ");
  return end > 40 ? cut.slice(0, end + 1) : cut + "…"; // 문장 끝에서 자르면 말줄임표를 달지 않는다
}

// 답 원문을 읽기 좋게: HTML은 모두 지우고 굵은 글과 줄바꿈만 살린다. 고른 이름은 칠한다.
function answerHTML(md, mark) {
  let raw = String(md ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[\u0001\u0002]/g, "");
  if (mark) {
    // 글자로 바꾸기 전에 표시를 넣어 둔다. "Jarrod's Tech"의 '처럼 바뀌는 글자가 있어도 칠해진다.
    const pat = mark.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(/^[\w ]+$/.test(mark) ? `\\b${pat}\\b` : pat, "g"); // "C"가 "CSS" 안에서 칠해지지 않게
    raw = raw.replace(re, "\u0001$&\u0002");
  }
  let h = esc(raw).replace(/\u0001/g, "<mark>").replace(/\u0002/g, "</mark>");
  h = h.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>").replace(/^[*-]\s+/gm, "• ");
  // 줄마다 문단으로, 마크다운 표(| 칸 | 칸 |)는 표로 그린다
  const out = [];
  let rows = [];
  const flush = () => {
    if (rows.length) out.push(`<div class="scroll"><table>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table></div>`);
    rows = [];
  };
  for (const line of h.split("\n")) {
    if (/^\s*\|/.test(line)) {
      if (!/^[\s|:-]+$/.test(line)) rows.push(line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim()));
      continue;
    }
    flush();
    if (line.trim()) out.push(`<p>${line}</p>`);
  }
  flush();
  return out.join("");
}

// ---- 화면 ----

// 활동지의 탐구 질문. 첫 화면 미리보기와 활동지 제목이 같은 글을 쓴다.
const ASKS = ["AI마다 첫째로 꼽은 것이 왜 다를까", "두 답은 무엇을 기준으로 골랐을까", "같은 이름이 매주 나왔을까", "답의 근거는 누가 쓴 글일까", "많이 나온 것이 좋은 것일까"];

// 주소: #/q/<측정 주>/<주제>/<질문>/<고른 이름>. 주를 주소에 넣어, 다음 주에 데이터가 바뀌어도 교사가 나눠 준 링크는 같은 자료를 연다.
function route() {
  const [kind, week, topic, slug, entity, blind] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if ((kind === "q" || kind === "sheet") && /^\d{4}-\d{2}-\d{2}$/.test(week) && topic && slug) return { kind, week, topic, slug, entity, blind };
  return { kind: "home" };
}
const link = (kind, week, topic, slug, entity, blind) =>
  `#/${kind}/${week}/${encodeURIComponent(topic)}/${encodeURIComponent(slug)}${entity ? "/" + encodeURIComponent(entity) : ""}${entity && blind ? "/blind" : ""}`;
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : null);

let renderSeq = 0;
async function render() {
  const my = ++renderSeq; // 불러오는 사이 다른 화면으로 가면 늦게 온 결과로 덮어쓰지 않는다
  let r = { kind: "home" };
  try {
    r = route();
    document.body.dataset.view = r.kind;
    const index = await getJSON("data/latest.json");
    if (my !== renderSeq) return;
    if (!index.topics?.length) return fail("아직 받은 자료가 없습니다. 잠시 뒤 다시 열어 주세요.", false);
    if (r.kind === "home") return renderHome(index);
    const topic = index.topics.find((t) => t.id === r.topic);
    if (!topic) return fail("이 주제는 아직 자료가 없습니다.", true);
    // 주제와 주는 색인에 있는 값만 받는다(주소로 아무 파일이나 열지 않게)
    if (!topic.weeks.includes(r.week)) return fail(`${r.week} 주 자료는 없습니다. 첫 화면에서 최근 주를 골라 주세요.`, true);
    const data = await getJSON(`data/weeks/${r.week}/${topic.id}.json`);
    if (my !== renderSeq) return;
    const q = data.questions.find((x) => x.question.slug === r.slug);
    if (!q) return fail("이 질문의 결과를 찾지 못했습니다. 질문이 바뀌었을 수 있습니다.", true);
    const s = shape(q);
    if (!s.answered) return fail(`${fmtWeek(q.week_start)} 주에는 이 질문에 AI 답이 없었습니다.`, true);
    const picked = s.entities.find((e) => e.slug === r.entity) ?? s.entities[0];
    const ctx = { topic, week: r.week, data, s, picked };
    if (r.kind === "sheet") return renderSheet({ ...ctx, blind: r.blind === "blind" });
    renderCompare(ctx);
  } catch (e) {
    console.error(e);
    fail(e.name === "TimeoutError" ? "자료가 늦게 와서 멈췄습니다. 잠시 뒤 새로고침해 주세요."
      : e instanceof URIError ? "주소가 잘못되었습니다." : "자료를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.", r.kind !== "home");
  }
}

function fail(msg, home) {
  main.innerHTML = `<div class="wrap"><p class="state">${esc(msg)}</p>${home ? '<p><a href="#/">질문 고르기로</a></p>' : ""}</div>`;
}

function topBar(topic) {
  return `<header class="top no-print"><a href="#/" class="brand">같은 질문, 다른 AI</a>${topic ? `<span>${esc(topic.title)}</span>` : ""}</header>`;
}

async function renderHome(index) {
  const first = index.topics[0];
  main.innerHTML = `<div class="wrap">
    ${topBar()}
    <h1>AI 6곳의 서로 다른 답으로<br>수업 활동지를 만들어요</h1>
    <p class="lead">같은 질문을 ChatGPT, Claude, Gemini, 구글 AI 개요, 네이버 AI 브리핑, 네이버 AI탭에 물으면 답이 다릅니다.
      GenRank.com이 매주 똑같이 묻고 공개한 답으로, 학생이 왜 다른지와 그 근거가 어디서 왔는지 따져 보는 활동지를 만듭니다.</p>
    <section class="teaser" aria-labelledby="teaser-h"><h2 id="teaser-h">활동지 미리보기</h2><div id="teaser"><p class="state">불러오는 중</p></div></section>
    <section aria-labelledby="pick-h"><h2 id="pick-h">수업 주제로 질문 고르기</h2>
      ${index.topics.map((t) => `<div class="topic"><h3>${esc(t.title)} <small>${esc(t.subject)}</small></h3>
        <ul class="qs">${t.questions.map((q) => `<li><a href="${link("q", t.week_start, t.id, q.slug)}">${esc(q.text)}</a></li>`).join("")}</ul></div>`).join("")}
    </section>
    <section class="howto" aria-labelledby="how-h"><h2 id="how-h">수업에서 쓰는 순서</h2>
      <ol><li>학생에게 질문만 먼저 보여 주고, 어떤 답이 나올지 적게 합니다.</li>
      <li>비교 화면에서 AI마다 꼽은 순서와 답 원문, 근거로 든 출처를 함께 봅니다.</li>
      <li>활동지를 인쇄해 모둠별로 탐구 질문 다섯 개를 따져 봅니다. 활동지 주소에는 측정 주가 들어 있어 다음 주에 열어도 같은 자료가 나옵니다.</li></ol>
    </section>
    <footer class="src">${sourceLine(index.topics.map((t) => t.week_start))}</footer>
  </div>`;
  try {
    const data = await getJSON(`data/weeks/${first.week_start}/${first.id}.json`);
    const box = document.getElementById("teaser");
    if (!box) return; // 그사이 다른 화면으로 옮겨 감
    const s = shape(data.questions[0]);
    const slug = s.q.question.slug;
    box.innerHTML = `<div class="mini" aria-label="활동지 첫 부분">
        <p class="tq">“${esc(s.q.question.text)}”</p>
        <p class="meta">${esc(fmtWeek(s.q.week_start))} 주에 AI ${s.sheets.length}곳에 똑같이 물은 결과</p>
        <table><thead><tr><th scope="col">AI</th><th scope="col">첫째로 꼽은 것</th></tr></thead>
        <tbody>${s.sheets.map((x) => `<tr><th scope="row">${esc(x.name)}</th><td>${x.ok ? esc(groupNames(rankGroups(x)[0])) : "답 없음"}</td></tr>`).join("")}</tbody></table>
        <ol class="asks">${ASKS.map((a) => `<li>${esc(a)}</li>`).join("")}</ol>
      </div>
      <a class="btn" href="${link("sheet", first.week_start, first.id, slug)}">이 질문으로 활동지 만들기</a>
      <a class="sub" href="${link("q", first.week_start, first.id, slug)}">AI 답 먼저 비교하기</a>`;
  } catch {
    const box = document.getElementById("teaser");
    if (box) box.innerHTML = '<p class="state">미리보기를 불러오지 못했습니다. 아래에서 질문을 골라 주세요.</p>';
  }
}

function renderCompare({ topic, week, data, s, picked }) {
  const q = s.q;
  const count = picked.ranks.size;
  const cells = (q.cells_4w?.cells ?? []).filter((c) => c.entity_id === picked.id);
  const src = sources(s.sheets);
  const weeks = comparableWeeks(data.history);
  // 카테고리 순위에는 이 질문과 무관한 이름(같은 카테고리의 다른 질문)이 섞이므로 이 질문의 답에 나온 이름만 싣는다
  const hist = (data.history.entities ?? []).filter((e) => s.entities.some((x) => x.id === e.id));
  const sheet = (x) => {
    const mine = x.entities.slice(0, SHOW);
    const at = x.entities.findIndex((e) => e.slug === picked.slug);
    const extra = at >= SHOW ? x.entities[at] : null;
    const row = (e) => `<li><button type="button" data-e="${esc(e.slug)}" aria-pressed="${e.slug === picked.slug}"><i>${e.rank}</i><span>${esc(e.name)}</span></button></li>`;
    const miss = x.ok && !picked.ranks.has(x.model.model_id);
    return `<div class="sheet${miss ? " miss" : ""}" data-m="${esc(x.model.model_id)}"><h3>${esc(x.name)}${miss ? ` <em>${esc(picked.name)} 없음</em>` : ""}</h3>
      ${x.ok ? `<ol>${mine.map(row).join("")}${extra ? `${at > SHOW ? '<li class="gap" aria-hidden="true">⋯</li>' : ""}${row(extra)}` : ""}</ol>`
        : `<p class="none">이 주에는 답이 없었습니다.</p>`}</div>`;
  };
  main.innerHTML = `<div class="wrap">
    ${topBar(topic)}
    <h1 class="qtitle">${esc(q.question.text)}</h1>
    <p class="meta">AI ${s.sheets.length}곳의 답안지, ${esc(fmtWeek(q.week_start))} 주 측정</p>
    ${topic.weeks.length > 1 ? `<p class="weeks">다른 주 보기 ${topic.weeks.map((w) => w === week ? `<b>${Number(w.slice(5, 7))}/${Number(w.slice(8))}</b>`
      : `<a href="${link("q", w, topic.id, q.question.slug, picked.slug)}">${Number(w.slice(5, 7))}/${Number(w.slice(8))}</a>`).join(" ")}</p>` : ""}
    <p class="hint">이름을 누르면 다른 AI에서 몇 번째인지 칠해집니다. 지금 <b>${esc(picked.name)}</b></p>
    <div class="grid" id="grid">${s.sheets.map(sheet).join("")}</div>

    <section aria-labelledby="w4-h"><h2 id="w4-h">${esc(picked.name)}, 4주 동안 몇 번 나왔나</h2>
      <p class="note">같은 질문을 매주 다시 물어도 답이 바뀝니다. ${esc(fmtWeek(q.cells_4w?.from_week ?? q.week_start).split("~")[0])}부터 4주 동안 물은 횟수 중 이 이름이 나온 횟수입니다.${
        mixedMethod(q, data) ? " 이 4주에는 GenRank.com 계산 방법이 크게 바뀐 주가 섞여 있습니다." : ""}</p>
      <ul class="bars">${s.sheets.map((x) => {
        const c = cells.find((y) => y.model_id === x.model.model_id);
        const t = c?.trials ?? 0, m = c?.mentions ?? 0;
        return `<li><span>${esc(x.name)}</span><span class="bar" aria-hidden="true"><span style="width:${t ? (m / t) * 100 : 0}%"></span></span><b>${t ? `${t}번 중 ${m}번` : "기록 없음"}</b></li>`;
      }).join("")}</ul>
    </section>

    <section aria-labelledby="ans-h"><h2 id="ans-h">답 원문</h2>
      ${s.sheets.map((x) => x.ok ? `<details data-m="${esc(x.model.model_id)}"><summary>${esc(x.name)} <small>${esc(x.model.name)}</small></summary>
        <div class="answer">${answerNote(x, picked)}</div></details>` : "").join("")}
    </section>

    <section aria-labelledby="src-h"><h2 id="src-h">답이 근거로 든 출처</h2>
      <ul class="cites">${s.sheets.map((x) => {
        const n = new Set((x.response?.citations ?? []).map((c) => c.domain)).size;
        return `<li><span>${esc(x.name)}</span><b>${!x.ok ? "답 없음" : n ? `출처 ${n}곳` : "출처를 달지 않음"}</b></li>`;
      }).join("")}</ul>
      ${src.length ? `<ul class="domains">${src.slice(0, 8).map((d) => `<li>${safeUrl(d.url) ? `<a href="${esc(d.url)}" rel="noopener nofollow">${esc(d.domain)}</a>` : esc(d.domain)}
        <small>${esc(SOURCE_TYPES[d.type] ?? "분류 전")}, ${esc([...d.by].join(", "))}</small></li>`).join("")}</ul>` : ""}
    </section>

    ${weeks.length > 1 && hist.length ? `<section aria-labelledby="hist-h"><h2 id="hist-h">${esc(data.history.category.name_ko)} 카테고리 순위 변화</h2>
      <p class="note">이 질문 하나가 아니라 카테고리의 질문을 모두 합친 순위입니다. 계산 방법이 크게 바뀐 주부터 보여 줍니다.</p>
      <div class="scroll"><table><thead><tr><th scope="col">이름</th>${weeks.map((w) => `<th scope="col">${Number(w.slice(5, 7))}/${Number(w.slice(8))}</th>`).join("")}</tr></thead>
      <tbody>${hist.slice(0, 5).map((e) => `<tr><th scope="row">${esc(e.name)}</th>${weeks.map((w) => {
        const p = data.history.points.find((x) => x.entity_id === e.id && x.week_start === w);
        return `<td>${p ? p.rank : "–"}</td>`;
      }).join("")}</tr>`).join("")}</tbody></table></div>
    </section>` : ""}

    <footer class="src">${sourceLine(q.week_start)}</footer>
  </div>
  <div class="bar-fixed no-print"><div class="in">
    <p>${esc(picked.name)}: <b>답한 ${s.answered}곳 중 ${count}곳</b>이 꼽음</p>
    <a class="btn" href="${link("sheet", week, topic.id, q.question.slug, picked.slug)}">이 대조로 활동지 만들기</a>
  </div></div>`;
  document.getElementById("grid").addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-e]");
    if (!b) return;
    const slug = b.dataset.e;
    const from = b.closest(".sheet").dataset.m; // 누른 답안지의 같은 버튼으로 초점을 돌려준다
    const open = [...document.querySelectorAll("details[open]")].map((d) => d.dataset.m);
    history.replaceState(null, "", link("q", week, topic.id, q.question.slug, slug));
    render().then(() => {
      open.forEach((m) => document.querySelector(`details[data-m="${CSS.escape(m)}"]`)?.setAttribute("open", ""));
      document.querySelector(`#grid .sheet[data-m="${CSS.escape(from)}"] button[data-e="${CSS.escape(slug)}"]`)?.focus();
      // 화면을 새로 그려도 화면 낭독기가 바뀐 결과를 읽도록, 그리기 밖에 둔 알림 칸에 적는다
      const live = document.getElementById("live");
      if (live) live.textContent = document.querySelector(".bar-fixed p")?.textContent ?? "";
    });
  });
}

// 꼽은 이름이 답 원문에 다른 표기로 나오면(예: '세균 이론'과 '세균설') 칠할 곳이 없다. 표기를 짐작해 바꾸지 않고 알린다.
function answerNote(x, picked) {
  const html = answerHTML(x.response.response_text, picked.name);
  const missing = picked.ranks.has(x.model.model_id) && !html.includes("<mark>");
  return (missing ? `<p class="note">이 답에는 다른 표기로 나와 칠하지 못했습니다. GenRank.com 표기: ${esc(picked.name)}</p>` : "") + html;
}

// 가리기 이름: 질문마다 섞되, 같은 질문은 늘 같은 짝이 나오게 질문 slug로 순서를 정한다.
function blindLabels(names, seed) {
  let h = 0;
  for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const letters = [..."가나다라마바사아자차"].slice(0, names.length);
  for (let i = letters.length - 1; i > 0; i--) {
    h = (h * 1103515245 + 12345) >>> 0;
    const j = h % (i + 1);
    [letters[i], letters[j]] = [letters[j], letters[i]];
  }
  return new Map(names.map((n, i) => [n, `AI ${letters[i] ?? i + 1}`]));
}

function renderSheet({ topic, week, data, s, picked, blind }) {
  // 가리기: AI 이름 대신 가~바로 적어, 학생이 답만 보고 따져 보게 한다. 짝은 화면에만 보이고 인쇄되지 않는다.
  const names = s.sheets.map((x) => x.name);
  const label = blind ? blindLabels(names, s.q.question.slug) : new Map(names.map((n) => [n, n]));
  const nm = (x) => label.get(x.name);
  const q = s.q;
  const cells = (q.cells_4w?.cells ?? []).filter((c) => c.entity_id === picked.id);
  const src = sources(s.sheets).slice(0, 6);
  // 1위 묶음이 서로 겹치지 않는 두 답을 고른다. 없으면 1위가 같은 두 답을 싣고 질문을 바꾼다.
  const ok = s.sheets.filter((x) => x.ok);
  const top = (x) => new Set(rankGroups(x)[0].map((e) => e.slug));
  const a = ok[0];
  const differ = a && ok.find((x) => x !== a && ![...top(x)].some((slug) => top(a).has(slug)));
  const b = differ ?? ok[1];
  const lines = (n) => `<div class="lines">${'<span></span>'.repeat(n)}</div>`;
  let n = 0;
  const h = (text) => `<h2>${++n}. ${esc(text)}</h2>`;
  main.innerHTML = `<div class="paper">
    <div class="tools no-print"><a href="${link("q", week, topic.id, q.question.slug, picked.slug)}">비교 화면으로</a>
      <button type="button" class="btn" id="print">인쇄하기</button></div>
    <div class="opts no-print">
      <a href="${link("sheet", week, topic.id, q.question.slug, picked.slug, !blind)}">${blind ? "AI 이름 보이기" : "AI 이름 가리기"}</a>
      <p>굵은 질문은 눌러서 고쳐 쓸 수 있고, 고친 대로 인쇄됩니다.</p>
      ${blind ? `<p class="key">교사용 짝: ${esc(s.sheets.map((x) => `${nm(x)} ${x.name}`).sort().join(", "))}</p>` : ""}
    </div>
    <header class="ph"><p>같은 질문, 다른 AI 활동지</p><p>___학년 ___반 이름 ________</p></header>
    <h1>“${esc(q.question.text)}”</h1>
    <p class="meta">${esc(fmtWeek(q.week_start))} 주에 AI ${s.sheets.length}곳에 똑같이 물은 결과입니다.</p>

    ${h(ASKS[0])}
    <table class="ptable"><thead><tr><th scope="col">AI</th><th scope="col">첫째</th><th scope="col">둘째</th><th scope="col">셋째</th></tr></thead>
    <tbody>${s.sheets.map((x) => {
      const g = x.ok ? rankGroups(x) : [];
      return `<tr><th scope="row">${esc(nm(x))}</th>${[0, 1, 2].map((i) => `<td>${x.ok ? esc(groupNames(g[i])) : i ? "" : "답 없음"}</td>`).join("")}</tr>`;
    }).join("")}</tbody></table>
    <p class="small">답에 나온 차례입니다. 같은 차례로 꼽은 이름은 한 칸에 함께 적었고, 빈칸은 그 AI가 이름을 그만큼 들지 않은 것입니다.</p>
    <p class="ask" contenteditable="true">AI끼리 첫째가 같은 것과 다른 것을 찾아 보세요. 왜 다르게 답했을까요?</p>${lines(3)}

    ${a && b ? `${h(differ ? ASKS[1] : "첫째가 같은 두 답, 까닭도 같을까")}
    <div class="quotes"><blockquote><b>${esc(nm(a))}</b> ${esc(excerpt(a.response.response_text))}</blockquote>
    <blockquote><b>${esc(nm(b))}</b> ${esc(excerpt(b.response.response_text))}</blockquote></div>
    <p class="ask" contenteditable="true">${differ ? "두 답은 무엇을 기준으로 골랐나요? 답 속에서 기준을 말한 낱말에 밑줄을 그어 보세요."
      : `이 주에는 답한 ${s.answered}곳의 첫째가 모두 겹쳤습니다. 두 답이 그 이름을 꼽은 까닭은 같은가요? 까닭을 말한 낱말에 밑줄을 그어 보세요.`}</p>${lines(2)}` : ""}

    ${h(ASKS[2])}
    <p>${esc(picked.name)}: 이 주에는 ${s.answered}곳 중 ${picked.ranks.size}곳이 꼽았습니다. 4주 동안 물은 횟수 중 나온 횟수:${mixedMethod(q, data) ? " (이 4주에는 GenRank.com 계산 방법이 크게 바뀐 주가 섞여 있습니다)" : ""}</p>
    <p class="w4">${s.sheets.map((x) => {
      const c = cells.find((y) => y.model_id === x.model.model_id);
      return `${esc(nm(x))} ${c?.trials ? `${c.trials}번 중 ${c.mentions}번` : "기록 없음"}`;
    }).join("<span> / </span>")}</p>
    <p class="ask" contenteditable="true">같은 질문인데 주마다 답이 달라진다면, AI 답을 수업 자료나 근거로 쓸 때 무엇을 함께 적어야 할까요?</p>${lines(2)}

    ${h(ASKS[3])}
    ${src.length ? `<table class="ptable srcs"><thead><tr><th scope="col">사이트와 그 사이트를 든 AI</th><th scope="col">종류</th><th scope="col">누가 썼을까</th></tr></thead>
    <tbody>${src.map((d) => `<tr><td>${esc(d.domain)}<small>${esc([...d.by].map((n) => label.get(n)).join(", "))}</small></td><td>${esc(SOURCE_TYPES[d.type] ?? "분류 전")}</td><td></td></tr>`).join("")}</tbody></table>`
      : "<p>이 주의 답들은 출처를 달지 않았습니다. 출처 없는 답은 어떻게 확인할 수 있을까요?</p>"}
    <p class="ask" contenteditable="true">출처마다 개인 블로그, 회사, 언론, 공공 기관 중 누가 썼을지 적고, 광고일 수 있는 곳에 표시해 보세요.</p>

    ${h(ASKS[4])}
    <p class="ask" contenteditable="true">AI 답에 자주 나온 이름이 가장 좋거나 옳은 것이라고 할 수 있을까요? 내 생각과 그 까닭을 쓰세요.</p>${lines(5)}

    <footer class="src">${sourceLine(q.week_start)}</footer>
  </div>`;
  document.getElementById("print").addEventListener("click", () => window.print());
  // 고쳐 쓴 질문은 이 탭이 열려 있는 동안 남긴다(이름 가리기를 바꿔 다시 그려도 그대로)
  const key = `asks:${week}/${topic.id}/${q.question.slug}`;
  const asks = [...main.querySelectorAll(".ask")];
  const saved = JSON.parse(sessionStorage.getItem(key) ?? "{}");
  asks.forEach((el, i) => { if (saved[i] != null) el.textContent = saved[i]; });
  main.querySelector(".paper").addEventListener("input", () => {
    sessionStorage.setItem(key, JSON.stringify(Object.fromEntries(asks.map((el, i) => [i, el.textContent]))));
  });
}

if (main) {
  window.addEventListener("hashchange", () => render().then(() => { window.scrollTo(0, 0); main.focus({ preventScroll: true }); }));
  render();
} else {
  module.exports = { blindLabels, shape, rankGroups, sources, comparableWeeks, mixedMethod, excerpt, answerHTML, fmtWeek, surfaceName }; // node 시험용
}
