# 같은 질문, 다른 AI

AI 리터러시나 과학, 진로 수업을 준비하는 중고등 교사가 같은 질문에 AI 6곳이 다르게 답한 내용을 학생과 함께 비교하고, 그 비교를 활동지로 바로 인쇄하는 웹입니다.

배포 주소: https://junyeoblee0702.github.io/same-question-ai/ (로그인 없음)

## 왜 만들었나

수업에서 "AI 답을 그대로 믿어도 될까"를 다루려면 교사가 여러 AI에 같은 질문을 넣고, 화면을 캡처하고, 활동지에 옮겨 붙여야 합니다. AI 답은 물을 때마다 달라서 수업 시간에 학생이 다시 물으면 교사가 준비한 답과 어긋나기도 합니다.

GenRank.com은 매주 같은 질문을 ChatGPT, Claude, Gemini, 구글 AI 개요, 네이버 AI 브리핑, 네이버 AI탭에 똑같이 묻고 답 원문과 계산 방법을 공개합니다. 이 웹은 그 공개 데이터를 씁니다. 측정한 주가 정해져 있어 교사와 학생이 같은 자료를 보고, 교사는 질문을 고르기만 하면 됩니다.

## 하는 일

1. **질문 고르기**: 과학사, 과학자, 외국어, 코딩 첫 언어, 진로 이론, 대학, 공부 앱, 유튜브 채널의 질문 13개 중 하나를 고릅니다. 첫 화면에서 활동지 첫 부분을 미리 볼 수 있습니다.
2. **비교하기**: AI 6곳의 답안지를 나란히 봅니다. 이름 하나를 누르면 다른 AI에서 몇 번째인지 칠해지고, 지난 4주 동안 그 AI가 이 이름을 몇 번 꼽았는지, 답 원문과 답이 근거로 든 출처가 함께 나옵니다.
3. **활동지 인쇄**: 고른 이름을 기준으로 A4 두 쪽짜리 활동지가 만들어집니다. AI별로 답에 나온 차례(공동 순위는 한 칸에), 1위가 서로 다른 두 답의 앞부분, 4주 동안 꼽은 횟수, 출처 표와 함께 탐구 질문 다섯 개와 쓸 칸이 들어갑니다.
   - **AI 이름 가리기**: AI 이름을 가~바로 바꿔 인쇄합니다. 학생은 어느 회사의 답인지 모른 채 답만 보고 따지고, 교사용 짝은 화면에만 보입니다.
   - **질문 고쳐 쓰기**: 굵은 탐구 질문은 눌러서 바꿀 수 있고, 바꾼 대로 인쇄됩니다.
   - **측정 주가 들어간 주소**: 비교 화면과 활동지 주소에 측정 주가 들어 있어, 다음 주에 데이터가 새로 들어와도 학생에게 나눠 준 링크는 같은 자료를 엽니다.

순위는 AI 답에 이름이 나온 차례와 횟수로 정한 것이고 무엇이 더 좋은지를 뜻하지 않습니다. 모든 화면과 활동지 아래에 이 문장과 출처, 측정 주를 적고, 활동지 마지막 질문도 "많이 나온 것이 좋은 것일까"입니다.

## 데이터

[GenRank.com API](https://www.genrank.com/data/api) v2에서 주제마다 아래를 받습니다.

| 화면에서 쓰는 곳 | 끝점 |
|---|---|
| AI별 답안지, 답 원문, 출처, 4주 동안 꼽은 횟수 | `GET /questions/{slug}/results` |
| 카테고리 순위 변화 | `GET /categories/{key}/history` |
| 어느 주가 확정됐는지 | `GET /runs` |

화면이 쓰는 것만 받습니다. 카테고리와 질문을 고를 때만 `GET /categories`, `GET /categories/{key}/questions`를 씁니다(`--find`, `--questions`).

API 키는 브라우저에 둘 수 없어서 화면은 API를 직접 부르지 않습니다. GitHub Actions(`.github/workflows/fetch.yml`)가 매일 한 번 `scripts/fetch.py`를 돌려, 새로 확정된 주가 있을 때만 받아 `data/weeks/<주 시작일>/`에 저장하고 커밋합니다. 확정된 주가 없으면 `/runs` 한 번만 부르고 끝납니다. 한 주에 받는 양은 주제 8개, 질문 13개, 호출 22건 안팎입니다. 수업에 쓰는 주제만 받고 지수 전체를 모으지 않습니다.

- 분당 한도 아래로 호출 간격을 6.5초 두고, 429를 받으면 `Retry-After`만큼 기다립니다. 하루 한도를 넘으면 다시 하지 않습니다.
- 한 주제가 실패하면 그 주제는 지난주 파일을 그대로 씁니다. 화면에는 그 파일의 측정 주가 적힙니다.
- 계산 방법의 큰 판(methodology_version 앞자리)이 바뀐 주 앞은 서로 견줄 수 없어 순위 변화 표에서 뺍니다.
- 화면의 숫자와 순서는 저장한 API 응답을 고치지 않고 씁니다. 같은 순위에 이름이 여럿이면 모두 적고, 순위가 1, 1, 2, 5처럼 건너뛰어도 빈칸 없이 차례대로 적습니다.
- 받은 주는 지우지 않고 `data/weeks/`에 쌓습니다. 화면은 색인(`data/latest.json`)에 있는 주제와 주만 엽니다.

## 파일

```
index.html, css/style.css, js/app.js   화면 (빌드 도구 없음)
scripts/fetch.py                        API에서 받아 data/에 저장
data/topics.json                        수업 주제와 고른 카테고리, 질문
data/latest.json                        주제마다 가장 최근 파일과 질문 글
data/weeks/<주>/<주제>.json             받은 응답
tests/                                  키 없이 도는 시험
```

## 직접 실행하기

화면만 보려면 키가 필요 없습니다. 저장된 데이터가 저장소에 들어 있습니다.

```bash
python -m http.server 8000        # 그리고 http://localhost:8000 을 연다
```

데이터를 새로 받으려면:

```bash
cp .env.example .env              # GENRANK_API_KEY에 키를 넣는다
python scripts/fetch.py           # 새로 확정된 주만 받기
python scripts/fetch.py --find 과학           # 카테고리 키 찾기
python scripts/fetch.py --questions concepts-science   # 그 카테고리의 질문 보기
```

키는 https://www.genrank.com/api-key 에서 받습니다. `.env`는 저장소에 올라가지 않고, Actions는 저장소 비밀값 `GENRANK_API_KEY`를 씁니다.

시험:

```bash
python -m unittest discover tests   # 받기 스크립트 (한도 대기, 하루 한도, 실패한 주제 처리, 색인)
node --test tests/app.test.js       # 화면 계산 (답안지 순서, 공동 순위, 방법론 판, HTML 막기, 이름 칠하기)
```

## 수업 주제 바꾸기

`data/topics.json`에 주제를 더하거나 질문을 바꾼 뒤 `python scripts/fetch.py --force`를 돌리면 됩니다. 주제마다 카테고리 하나와 질문 1~2개를 둡니다.

## 만든 방법과 쓴 것

- 코드 작성과 검토, 화면 문구 초안에 Claude Code(AI 코딩 도구)를 썼습니다.
- 데이터: GenRank.com API. 출처: GenRank.com.
- 글꼴: [Pretendard](https://github.com/orioncactus/pretendard) (SIL Open Font License 1.1), jsDelivr로 불러옵니다.
