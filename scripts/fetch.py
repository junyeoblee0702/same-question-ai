"""GenRank.com API에서 수업 주제별 데이터를 받아 data/에 저장한다.

화면은 API를 직접 부르지 않고 여기서 저장한 JSON만 읽는다.
API에 CORS가 없고 키를 브라우저에 둘 수 없어서다.
GitHub Actions가 매일 한 번 돌리지만, 새로 끝난 주가 없으면 /runs 한 번만 부르고 끝난다.

    python scripts/fetch.py               # 새 주가 있으면 받기
    python scripts/fetch.py --force       # 이미 받은 주도 다시 받기
    python scripts/fetch.py --find 언어    # 카테고리 키 찾기
    python scripts/fetch.py --questions KEY  # 그 카테고리의 질문 보기
"""
import argparse
import http.client
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://www.genrank.com/api/v2"
ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
GAP = 6.5  # 분당 10건 한도 아래로 간격을 둔다


class ApiError(Exception):
    pass


def load_key():
    key = os.environ.get("GENRANK_API_KEY", "").strip()
    env = ROOT / ".env"
    if not key and env.exists():
        for line in env.read_text(encoding="utf-8").splitlines():
            if line.startswith("GENRANK_API_KEY="):
                key = line.split("=", 1)[1].strip().strip("'\"")
    if not key.startswith("grk_"):
        sys.exit("GENRANK_API_KEY가 없습니다. .env.example을 .env로 복사해 키를 넣으세요.")
    return key


class Client:
    def __init__(self, key, opener=urllib.request.urlopen, sleep=time.sleep, gap=GAP):
        self.key, self.opener, self.sleep, self.gap = key, opener, sleep, gap
        self.calls = 0

    def get(self, path, **params):
        params["language"] = "ko"
        url = f"{BASE}{path}?{urllib.parse.urlencode(params)}"
        for attempt in range(4):
            if self.calls:
                self.sleep(self.gap)
            self.calls += 1
            req = urllib.request.Request(url, headers={
                "Authorization": f"Bearer {self.key}",
                "Accept": "application/json",
                "User-Agent": "same-question-ai",
            })
            try:
                with self.opener(req, timeout=30) as res:
                    return json.load(res)
            except urllib.error.HTTPError as e:
                try:
                    code = json.load(e).get("code", "")
                except (ValueError, AttributeError):
                    code = ""
                # 분당 한도와 일시 장애만 기다렸다 다시 한다. 하루 한도는 자정까지 풀리지 않는다.
                if e.code in (429, 503) and code != "QUOTA_EXCEEDED" and attempt < 3:
                    wait = e.headers.get("Retry-After") or ""
                    self.sleep(int(wait) if wait.isdigit() else 10)  # 날짜 꼴이나 빈 값이면 10초
                    continue
                raise ApiError(f"{e.code} {code} {path}") from None
            except (urllib.error.URLError, TimeoutError, ConnectionError, http.client.IncompleteRead) as e:
                # 연결뿐 아니라 응답을 읽다 끊기거나 늦어도 다시 한다
                if attempt < 3:
                    self.sleep(10)
                    continue
                raise ApiError(f"연결 실패 {path}: {getattr(e, 'reason', e)}") from None
        raise ApiError(f"다시 해도 실패 {path}")


def latest_week(client):
    """한 주의 숫자는 /runs가 completed라고 할 때 확정된다."""
    runs = client.get("/runs", weeks=4)["runs"]
    done = [r["week_start"] for r in runs if r["status"] == "completed"]  # scope 기본값이 national
    return max(done) if done else None


def collect(client, topic, week):
    key = topic["category"]
    return {
        "source": "GenRank.com",
        "week_start": week,
        "topic": {k: topic[k] for k in ("id", "title", "subject")},
        # 화면이 쓰는 것만 받는다: 카테고리 순위 변화와 질문별 결과
        "history": client.get(f"/categories/{key}/history", weeks=8, top=5),
        "questions": [client.get(f"/questions/{s}/results", week=week) for s in topic["questions"]],
    }


def save(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)  # 다 쓴 뒤에 바꿔 끼워서, 중간에 끊겨도 지난 파일이 남는다


def write_index(data_dir, topics):
    """주제마다 가장 최근에 받은 파일을 가리킨다. 이번 주에 실패한 주제는 지난주 파일이 그대로 쓰인다."""
    items = []
    for t in topics:
        files = sorted((data_dir / "weeks").glob(f"*/{t['id']}.json"))
        if files:
            week = files[-1].parent.name
            saved = json.loads(files[-1].read_text(encoding="utf-8"))
            # 첫 화면이 주제 파일 여덟 개(각 200KB 안팎)를 다 받지 않도록 질문 글만 색인에 옮긴다
            questions = [{"slug": q["question"]["slug"], "text": q["question"]["text"]}
                         for q in saved.get("questions", []) if "question" in q and q["question"]["slug"] in t["questions"]]
            items.append({"id": t["id"], "title": t["title"], "subject": t["subject"], "week_start": week,
                          "weeks": [f.parent.name for f in files], "questions": questions})
    save(data_dir / "latest.json", {
        "source": "GenRank.com",
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "topics": items,
    })
    return items


def run(client, topics, data_dir=DATA, force=False):
    ready = [t for t in topics if t["category"] and t["questions"]]
    if not ready:
        print("받을 주제가 없습니다. data/topics.json의 category와 questions를 채우세요.")
        return 0
    week = latest_week(client)
    if not week:
        print("확정된 주가 아직 없습니다.")
        return 0
    todo = [t for t in ready if force or not (data_dir / "weeks" / week / f"{t['id']}.json").exists()]
    if not todo:
        print(f"{week} 주는 이미 받았습니다.")
        return 0
    failed = []
    for t in todo:
        try:
            save(data_dir / "weeks" / week / f"{t['id']}.json", collect(client, t, week))
            print(f"받음 {week} {t['id']}")
        except ApiError as e:
            failed.append(t["id"])
            print(f"실패 {t['id']}: {e}", file=sys.stderr)
    write_index(data_dir, topics)
    print(f"API 호출 {client.calls}건")
    return 1 if failed and len(failed) == len(todo) else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--find")
    ap.add_argument("--questions")
    a = ap.parse_args()
    client = Client(load_key())
    if a.find:
        for c in client.get("/categories", q=a.find, limit=20)["categories"]:
            print(c["key"], c["name_ko"], f"질문 {c['questions']}", sep="\t")
        return 0
    if a.questions:
        for q in client.get(f"/categories/{a.questions}/questions", limit=50)["questions"]:
            if q["status"] == "active":
                print(q["slug"], q["text"], sep="\t")
        return 0
    topics = json.loads((DATA / "topics.json").read_text(encoding="utf-8"))["topics"]
    return run(client, topics, force=a.force)


if __name__ == "__main__":
    sys.exit(main())
