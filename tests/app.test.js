// 화면 계산 시험: node --test tests/
const test = require("node:test");
const assert = require("node:assert");
const app = require("../js/app.js");

const model = (id, weight) => ({ model_id: id, name: id, weight });
const ent = (slug, rank) => ({ id: slug, slug, name: slug, rank });
const Q = {
  question: { slug: "q", text: "질문" },
  week_start: "2026-12-20",
  models: [model("serpapi/naver-ai-mode", 0.08), model("openai/gpt-x", 0.25), model("anthropic/claude-x", 0.19)],
  responses: [
    { model_id: "openai/gpt-x", status: "ok", response_text: "", entities: [ent("가", 1), ent("나", 2)], citations: [] },
    { model_id: "anthropic/claude-x", status: "ok", response_text: "", entities: [ent("나", 1), ent("다", 1), ent("가", 2)],
      citations: [{ domain: "a.kr", type: "public", url: "https://a.kr", title: "" }] },
    { model_id: "serpapi/naver-ai-mode", status: "failed", response_text: "", entities: [], citations: [] },
  ],
};

test("가중치 순으로 답안지를 놓고, 답이 없는 곳은 따로 센다", () => {
  const s = app.shape(Q);
  assert.deepStrictEqual(s.sheets.map((x) => x.name), ["ChatGPT", "Claude", "네이버 AI탭"]);
  assert.strictEqual(s.answered, 2);
  assert.strictEqual(s.sheets[2].ok, false);
});

test("여러 AI가 꼽은 이름이 먼저, 같으면 평균 순위가 높은 것이 먼저", () => {
  const s = app.shape(Q);
  assert.deepStrictEqual(s.entities.map((e) => e.slug), ["가", "나", "다"]); // 가 1.5, 나 1.5 → 넣은 순서
  assert.strictEqual(s.entities[0].ranks.get("anthropic/claude-x"), 2);
});

test("공동 순위는 한 묶음, 건너뛴 순위는 빈 묶음 없이 이어 적는다", () => {
  const s = app.shape(Q);
  assert.deepStrictEqual(app.rankGroups(s.sheets[1]).map((g) => g.map((e) => e.slug)), [["나", "다"], ["가"]]);
  const gap = { entities: [ent("a", 1), ent("b", 1), ent("c", 5), ent("d", 11)] };
  assert.deepStrictEqual(app.rankGroups(gap).map((g) => g.length), [2, 1, 1]);
});

test("출처는 도메인별로 묶고 든 AI를 적는다", () => {
  const src = app.sources(app.shape(Q).sheets);
  assert.strictEqual(src.length, 1);
  assert.deepStrictEqual([...src[0].by], ["Claude"]);
});

test("방법론 큰 판이 바뀐 주 앞은 순위 변화에서 뺀다", () => {
  const weeks = [["11-29", "4.3"], ["12-06", "7.0"], ["12-13", "7.1"]].map(([w, v]) => ({ week_start: `2026-${w}`, methodology_version: v }));
  assert.deepStrictEqual(app.comparableWeeks({ weeks }), ["2026-12-06", "2026-12-13"]);
  assert.deepStrictEqual(app.comparableWeeks({}), []);
});

test("답 원문의 HTML은 글자로 바꾸고 고른 이름만 칠한다", () => {
  const h = app.answerHTML('<img src=x onerror=alert(1)> **진화론**', "진화론");
  assert.ok(!h.includes("<img"));
  assert.ok(h.includes("<b><mark>진화론</mark></b>"));
  // 영문 이름은 낱말 안에서 칠하지 않고, 태그 이름과 겹쳐도 태그가 깨지지 않는다
  const c = app.answerHTML("**C** 와 CSS, C++", "C");
  assert.strictEqual((c.match(/<mark>/g) || []).length, 2);
  assert.ok(c.includes("<b><mark>C</mark></b>"));
  assert.ok(!app.answerHTML("**굵게** 글", "b").includes("<<mark>"));
  // 글자로 바뀌는 '가 든 이름도 칠한다
  assert.ok(app.answerHTML("1. **Jarrod's Tech** 채널", "Jarrod's Tech").includes("<b><mark>Jarrod&#39;s Tech</mark></b>"));
});

test("답 속 마크다운 표는 표로 그리고, 발췌에서는 뺀다", () => {
  const md = "앞 문장\n| 목표 | 언어 |\n|---|---|\n| 웹 | 자바스크립트 |\n뒤 문장";
  const h = app.answerHTML(md);
  assert.ok(h.includes("<td>웹</td><td>자바스크립트</td>"));
  assert.ok(!h.includes("---"));
  assert.strictEqual(app.excerpt(md), "앞 문장 뒤 문장");
});

test("발췌는 출처 번호를 지우고 문장 끝에서 자른다", () => {
  const t = "첫 문장은 충분히 길게 써서 사십 자를 넘기도록 만든 문장입니다.[1] 둘째 문장도 이어서 아주 길게 씁니다. 셋째 문장이 이어지고 또 이어지고 계속 이어집니다.";
  const e = app.excerpt(t, 80);
  assert.ok(!e.includes("[1]"));
  assert.ok(e.endsWith("씁니다."));
});

test("측정 주 표기와 계산 방법이 바뀐 4주 알림", () => {
  assert.strictEqual(app.fmtWeek("2026-12-20"), "2026년 12월 20일~26일");
  assert.strictEqual(app.fmtWeek("2026-12-27"), "2026년 12월 27일~1월 2일");
  const history = { weeks: [{ week_start: "2026-11-29", methodology_version: "4.3" }, { week_start: "2026-12-06", methodology_version: "7.0" }] };
  assert.strictEqual(app.mixedMethod({ cells_4w: { from_week: "2026-11-29" } }, { history }), true);
  assert.strictEqual(app.mixedMethod({ cells_4w: { from_week: "2026-12-06" } }, { history }), false);
  assert.strictEqual(app.mixedMethod({}, {}), false);
});

test("가리기 이름은 질문마다 섞이고, 같은 질문은 늘 같은 짝", () => {
  const names = ["ChatGPT", "Claude", "Gemini", "구글 AI 개요", "네이버 AI 브리핑", "네이버 AI탭"];
  const a = app.blindLabels(names, "q1"), b = app.blindLabels(names, "q1");
  assert.deepStrictEqual([...a], [...b]);
  assert.deepStrictEqual(new Set(a.values()).size, 6);
  const orders = new Set(["q1", "q2", "q3", "q4", "q5"].map((k) => [...app.blindLabels(names, k).values()].join()));
  assert.ok(orders.size > 1);
});
