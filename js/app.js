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
    cache.set(path, fetch(path).then((r) => {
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

// 받침이 있으면 앞 조사, 없으면 뒤 조사. 영문과 숫자는 끝 글자를 읽는 소리로 가린다(SQLD는 "디", Python은 "썬").
function josa(word, withFinal, without) {
  const last = word.trim().slice(-1);
  const code = last.charCodeAt(0) - 0xac00;
  if (code >= 0 && code <= 11171) return code % 28 ? withFinal : without;
  if (/[a-z0-9]/i.test(last)) return /[lmnr013678]/i.test(last) ? withFinal : without;
  return `${withFinal}(${without})`;
}

function fmtWeek(start) {
  const d = new Date(`${start}T00:00:00+09:00`);
  const e = new Date(d.getTime() + 6 * 864e5);
  const kst = (x) => new Date(x.getTime() + 9 * 36e5); // 한국 시간으로 날짜를 읽는다
  const a = kst(d), b = kst(e);
  const end = a.getUTCMonth() === b.getUTCMonth() ? `${b.getUTCDate()}일` : `${b.getUTCMonth() + 1}월 ${b.getUTCDate()}일`;
  return `${a.getUTCFullYear()}년 ${a.getUTCMonth() + 1}월 ${a.getUTCDate()}일~${end}`;
}

function sourceLine(week) {
  return `출처: <a href="https://www.genrank.com/ko-kr" rel="noopener">GenRank.com</a>, ${esc(fmtWeek(week))} 주 측정.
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
// 같은 순위에 이름이 여럿 올 수 있어(공동 순위) 그 순위의 이름을 모두 적는다.
const atRank = (sheet, n) => sheet.entities.filter((e) => e.rank === n).map((e) => e.name).join(", ");
const avg = (ranks) => [...ranks.values()].reduce((x, y) => x + y, 0) / ranks.size;

// 이 질문의 답들이 든 출처를 도메인별로 묶는다.
function sources(sheets) {
  const map = new Map();
  for (const s of sheets) {
    for (const c of (s.response?.citations ?? [])) {
      if (!map.has(c.domain)) map.set(c.domain, { domain: c.domain, type: c.type, title: c.title, url: c.url, by: new Set() });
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
  let h = esc(String(md ?? "").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1"));
  h = h.replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>").replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>").replace(/^[*-]\s+/gm, "• ");
  if (mark) {
    const re = new RegExp(esc(mark).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "g");
    h = h.replace(re, (m) => `<mark>${m}</mark>`);
  }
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

function route() {
  const [kind, topic, slug, entity] = location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  if ((kind === "q" || kind === "sheet") && topic && slug) return { kind, topic, slug, entity };
  return { kind: "home" };
}
const link = (kind, topic, slug, entity) =>
  `#/${kind}/${encodeURIComponent(topic)}/${encodeURIComponent(slug)}${entity ? "/" + encodeURIComponent(entity) : ""}`;

async function render() {
  const r = route();
  document.body.dataset.view = r.kind;
  try {
    const index = await getJSON("data/latest.json");
    if (r.kind === "home") return renderHome(index);
    const topic = index.topics.find((t) => t.id === r.topic);
    if (!topic) return fail("이 주제는 아직 자료가 없습니다.", true);
    const data = await getJSON(`data/${topic.file}`);
    const q = data.questions.find((x) => x.question.slug === r.slug);
    if (!q) return fail("이 질문의 결과를 찾지 못했습니다. 질문이 바뀌었을 수 있습니다.", true);
    const s = shape(q);
    if (!s.answered) return fail(`${fmtWeek(q.week_start)} 주에는 이 질문에 AI 답이 없었습니다.`, true);
    const picked = s.entities.find((e) => e.slug === r.entity) ?? s.entities[0];
    if (r.kind === "sheet") return renderSheet(topic, data, s, picked);
    renderCompare(topic, data, s, picked);
  } catch (e) {
    console.error(e);
    fail("자료를 불러오지 못했습니다. 인터넷 연결을 확인하고 새로고침해 주세요.", false);
  }
}

function fail(msg, home) {
  main.innerHTML = `<div class="wrap"><p class="state">${esc(msg)}</p>${home ? '<p><a href="#/">질문 고르기로</a></p>' : ""}</div>`;
}

function topBar(topic) {
  return `<header class="top no-print"><a href="#/" class="brand">같은 질문, 다른 AI</a>${topic ? `<span>${esc(topic.title)}</span>` : ""}</header>`;
}

async function renderHome(index) {
  const week = index.topics.map((t) => t.week_start).sort().pop();
  const first = index.topics[0];
  main.innerHTML = `<div class="wrap">
    ${topBar()}
    <h1>같은 질문에<br>AI 6곳은 다르게 답해요</h1>
    <p class="lead">GenRank.com이 매주 ChatGPT, Claude, Gemini, 구글 AI 개요, 네이버 AI 브리핑, 네이버 AI탭에 똑같이 묻고 공개한 답을 수업 자료로 씁니다.
      질문을 고르면 여섯 답을 나란히 보고, 학생 활동지로 인쇄할 수 있습니다.</p>
    <section class="teaser" aria-labelledby="teaser-h"><h2 id="teaser-h">이번 주 예시</h2><div id="teaser"><p class="state">불러오는 중</p></div></section>
    <section aria-labelledby="pick-h"><h2 id="pick-h">수업 주제로 질문 고르기</h2>
      ${index.topics.map((t) => `<div class="topic"><h3>${esc(t.title)} <small>${esc(t.subject)}</small></h3>
        <ul class="qs">${t.questions.map((q) => `<li><a href="${link("q", t.id, q.slug)}">${esc(q.text)}</a></li>`).join("")}</ul></div>`).join("")}
    </section>
    <section class="howto" aria-labelledby="how-h"><h2 id="how-h">수업에서 쓰는 순서</h2>
      <ol><li>학생에게 질문만 먼저 보여 주고, 어떤 답이 나올지 적게 합니다.</li>
      <li>비교 화면에서 AI마다 꼽은 순서와 답 원문, 근거로 든 출처를 함께 봅니다.</li>
      <li>활동지를 인쇄해 "왜 다를까", "많이 나온 것이 좋은 것일까"를 모둠별로 따져 봅니다.</li></ol>
    </section>
    <footer class="src">${sourceLine(week)}</footer>
  </div>`;
  try {
    const data = await getJSON(`data/${first.file}`);
    const s = shape(data.questions[0]);
    document.getElementById("teaser").innerHTML = `<p class="tq">“${esc(s.q.question.text)}”</p>
      <ul class="firsts">${s.sheets.map((x) => `<li><span>${esc(x.name)}</span><b>${x.ok ? esc(atRank(x, 1)) : "답 없음"}</b></li>`).join("")}</ul>
      <a class="btn" href="${link("q", first.id, s.q.question.slug)}">이 질문 비교하기</a>`;
  } catch {
    document.getElementById("teaser").innerHTML = '<p class="state">예시를 불러오지 못했습니다. 아래에서 질문을 골라 주세요.</p>';
  }
}

function renderCompare(topic, data, s, picked) {
  const q = s.q;
  const count = picked.ranks.size;
  const cells = (q.cells_4w?.cells ?? []).filter((c) => c.entity_id === picked.id);
  const src = sources(s.sheets);
  const weeks = comparableWeeks(data.history);
  const hist = data.history.entities ?? [];
  const sheet = (x) => {
    const mine = x.entities.slice(0, SHOW);
    const extra = x.entities.slice(SHOW).find((e) => e.slug === picked.slug);
    const row = (e) => `<li><button type="button" data-e="${esc(e.slug)}" aria-pressed="${e.slug === picked.slug}"><i>${e.rank}</i><span>${esc(e.name)}</span></button></li>`;
    const miss = x.ok && !picked.ranks.has(x.model.model_id);
    return `<div class="sheet${miss ? " miss" : ""}"><h3>${esc(x.name)}${miss ? ` <em>${esc(picked.name)} 없음</em>` : ""}</h3>
      ${x.ok ? `<ol>${mine.map(row).join("")}${extra ? `<li class="gap" aria-hidden="true">⋯</li>${row(extra)}` : ""}</ol>`
        : `<p class="none">이번 주에는 답이 없었습니다.</p>`}</div>`;
  };
  main.innerHTML = `<div class="wrap">
    ${topBar(topic)}
    <h1 class="qtitle">${esc(q.question.text)}</h1>
    <p class="meta">AI ${s.sheets.length}곳의 답안지, ${esc(fmtWeek(q.week_start))} 주 측정</p>
    <p class="hint">이름을 누르면 다른 AI에서 몇 번째인지 칠해집니다. 지금 <b>${esc(picked.name)}</b></p>
    <div class="grid" id="grid">${s.sheets.map(sheet).join("")}</div>

    <section aria-labelledby="w4-h"><h2 id="w4-h">4주 동안 ${esc(picked.name)}${josa(picked.name, "을", "를")} 몇 번 꼽았나</h2>
      <p class="note">같은 질문을 매주 다시 물어도 답이 바뀝니다. ${esc(fmtWeek(q.cells_4w?.from_week ?? q.week_start)).split("~")[0]}부터 4주 동안 물은 횟수 중 이 이름이 나온 횟수입니다.</p>
      <ul class="bars">${s.sheets.map((x) => {
        const c = cells.find((y) => y.model_id === x.model.model_id);
        const t = c?.trials ?? 0, m = c?.mentions ?? 0;
        return `<li><span>${esc(x.name)}</span><span class="bar" aria-hidden="true"><span style="width:${t ? (m / t) * 100 : 0}%"></span></span><b>${t ? `${t}번 중 ${m}번` : "기록 없음"}</b></li>`;
      }).join("")}</ul>
    </section>

    <section aria-labelledby="ans-h"><h2 id="ans-h">답 원문</h2>
      ${s.sheets.map((x) => x.ok ? `<details><summary>${esc(x.name)} <small>${esc(x.model.name)}</small></summary>
        <div class="answer">${answerHTML(x.response.response_text, picked.name)}</div></details>` : "").join("")}
    </section>

    <section aria-labelledby="src-h"><h2 id="src-h">답이 근거로 든 출처</h2>
      <ul class="cites">${s.sheets.map((x) => {
        const n = new Set((x.response?.citations ?? []).map((c) => c.domain)).size;
        return `<li><span>${esc(x.name)}</span><b>${!x.ok ? "답 없음" : n ? `출처 ${n}곳` : "출처를 달지 않음"}</b></li>`;
      }).join("")}</ul>
      ${src.length ? `<ul class="domains">${src.slice(0, 8).map((d) => `<li><a href="${esc(d.url)}" rel="noopener nofollow">${esc(d.domain)}</a>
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
    <p><b>${s.answered}곳 중 ${count}곳</b>이 ${esc(picked.name)}${josa(picked.name, "을", "를")} 꼽았습니다</p>
    <a class="btn" href="${link("sheet", topic.id, q.question.slug, picked.slug)}">이 대조로 활동지 만들기</a>
  </div></div>`;
  document.getElementById("grid").addEventListener("click", (ev) => {
    const b = ev.target.closest("button[data-e]");
    if (b) history.replaceState(null, "", link("q", topic.id, q.question.slug, b.dataset.e)), render().then(() => {
      document.querySelector(`#grid button[data-e="${CSS.escape(b.dataset.e)}"]`)?.focus();
    });
  });
}

function renderSheet(topic, data, s, picked) {
  const q = s.q;
  const cells = (q.cells_4w?.cells ?? []).filter((c) => c.entity_id === picked.id);
  const src = sources(s.sheets).slice(0, 6);
  // 1위가 서로 다른 두 답을 골라 앞부분을 싣는다
  const ok = s.sheets.filter((x) => x.ok);
  const a = ok[0];
  const b = ok.find((x) => x.entities[0].slug !== a.entities[0].slug) ?? ok[1];
  const lines = (n) => `<div class="lines">${'<span></span>'.repeat(n)}</div>`;
  main.innerHTML = `<div class="paper">
    <div class="tools no-print"><a href="${link("q", topic.id, q.question.slug, picked.slug)}">비교 화면으로</a>
      <button type="button" class="btn" id="print">인쇄하기</button></div>
    <header class="ph"><p>같은 질문, 다른 AI 활동지</p><p>___학년 ___반 이름 ________</p></header>
    <h1>“${esc(q.question.text)}”</h1>
    <p class="meta">${esc(fmtWeek(q.week_start))} 주에 AI ${s.sheets.length}곳에 똑같이 물은 결과입니다.</p>

    <h2>1. AI마다 꼽은 순서</h2>
    <table class="ptable"><thead><tr><th scope="col">AI</th><th scope="col">1위</th><th scope="col">2위</th><th scope="col">3위</th></tr></thead>
    <tbody>${s.sheets.map((x) => `<tr><th scope="row">${esc(x.name)}</th>${[1, 2, 3].map((n) => `<td>${x.ok ? esc(atRank(x, n)) : n > 1 ? "" : "답 없음"}</td>`).join("")}</tr>`).join("")}</tbody></table>
    <p class="ask">AI끼리 1위가 같은 것과 다른 것을 찾아 보세요. 왜 다르게 답했을까요?</p>${lines(3)}

    ${a && b ? `<h2>2. 두 AI의 답 일부</h2>
    <div class="quotes"><blockquote><b>${esc(a.name)}</b> ${esc(excerpt(a.response.response_text))}</blockquote>
    <blockquote><b>${esc(b.name)}</b> ${esc(excerpt(b.response.response_text))}</blockquote></div>
    <p class="ask">두 답은 무엇을 기준으로 골랐나요? 답 속에서 기준을 말한 낱말에 밑줄을 그어 보세요.</p>${lines(2)}` : ""}

    <h2>${a && b ? 3 : 2}. ${esc(picked.name)}${josa(picked.name, "은", "는")} 매주 나왔을까</h2>
    <p>이번 주에는 ${s.answered}곳 중 ${picked.ranks.size}곳이 꼽았습니다. 4주 동안 물은 횟수 중 나온 횟수:</p>
    <p class="w4">${s.sheets.map((x) => {
      const c = cells.find((y) => y.model_id === x.model.model_id);
      return `${esc(x.name)} ${c?.trials ? `${c.trials}번 중 ${c.mentions}번` : "기록 없음"}`;
    }).join("<span> / </span>")}</p>
    <p class="ask">같은 질문인데 주마다 답이 달라진다면, AI 답을 수업 자료나 근거로 쓸 때 무엇을 함께 적어야 할까요?</p>${lines(2)}

    <h2>${a && b ? 4 : 3}. 답이 근거로 든 출처</h2>
    ${src.length ? `<table class="ptable srcs"><thead><tr><th scope="col">사이트와 그 사이트를 든 AI</th><th scope="col">종류</th><th scope="col">누가 썼을까</th></tr></thead>
    <tbody>${src.map((d) => `<tr><td>${esc(d.domain)}<small>${esc([...d.by].join(", "))}</small></td><td>${esc(SOURCE_TYPES[d.type] ?? "분류 전")}</td><td></td></tr>`).join("")}</tbody></table>`
      : "<p>이번 주 답들은 출처를 달지 않았습니다. 출처 없는 답은 어떻게 확인할 수 있을까요?</p>"}
    <p class="ask">출처마다 개인 블로그, 회사, 언론, 공공 기관 중 누가 썼을지 적고, 광고일 수 있는 곳에 표시해 보세요.</p>

    <h2>${a && b ? 5 : 4}. 많이 나온 것이 좋은 것일까</h2>
    <p class="ask">AI 답에 자주 나온 이름이 가장 좋거나 옳은 것이라고 할 수 있을까요? 내 생각과 그 까닭을 쓰세요.</p>${lines(5)}

    <footer class="src">${sourceLine(q.week_start)}</footer>
  </div>`;
  document.getElementById("print").addEventListener("click", () => window.print());
}

if (main) {
  window.addEventListener("hashchange", () => render().then(() => { window.scrollTo(0, 0); main.focus({ preventScroll: true }); }));
  render();
} else {
  module.exports = { shape, atRank, sources, comparableWeeks, excerpt, answerHTML, josa, fmtWeek, surfaceName }; // node 시험용
}
