"""키 없이 도는 시험: python -m unittest discover tests"""
import io
import json
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))
import fetch  # noqa: E402


class Res(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *a):
        self.close()


def http_error(status, code, retry_after=None):
    body = io.BytesIO(json.dumps({"error": "x", "code": code}).encode())
    headers = {"Retry-After": retry_after} if retry_after else {}
    return urllib.error.HTTPError("u", status, "x", headers, body)


def opener_from(answers):
    """answers: 경로 앞부분 -> 돌려줄 dict 또는 낼 예외"""
    def opener(req, timeout):
        path = req.full_url.split("/api/v2", 1)[1].split("?", 1)[0]
        for prefix, ans in answers.items():
            if path.startswith(prefix):
                if isinstance(ans, list):
                    ans = ans.pop(0)
                if isinstance(ans, Exception):
                    raise ans
                return Res(json.dumps(ans).encode())
        raise AssertionError(path)
    return opener


TOPIC = {"id": "science", "title": "t", "subject": "s", "category": "c1", "questions": ["q1"]}
RUNS = {"runs": [{"week_start": "2026-12-13", "status": "completed"},
                 {"week_start": "2026-12-20", "status": "running"}]}


class FetchTest(unittest.TestCase):
    def setUp(self):
        self.slept = []

    def client(self, answers):
        return fetch.Client("grk_test", opener=opener_from(answers), sleep=self.slept.append, gap=0)

    def test_rate_limit_waits_retry_after(self):
        c = self.client({"/runs": [http_error(429, "RATE_LIMITED", "3"), RUNS]})
        self.assertEqual(fetch.latest_week(c), "2026-12-13")  # running인 주는 건너뜀
        self.assertIn(3, self.slept)

    def test_read_timeout_retries(self):
        c = self.client({"/runs": [TimeoutError("read"), RUNS]})
        self.assertEqual(fetch.latest_week(c), "2026-12-13")
        self.assertIn(10, self.slept)

    def test_retry_after_date_falls_back_to_10s(self):
        c = self.client({"/runs": [http_error(429, "RATE_LIMITED", "Wed, 21 Oct 2026 07:28:00 GMT"), RUNS]})
        self.assertEqual(fetch.latest_week(c), "2026-12-13")
        self.assertIn(10, self.slept)

    def test_quota_exceeded_is_not_retried(self):
        c = self.client({"/runs": [http_error(429, "QUOTA_EXCEEDED", "999"), RUNS]})
        with self.assertRaises(fetch.ApiError):
            fetch.latest_week(c)
        self.assertNotIn(999, self.slept)

    def test_failed_topic_keeps_last_week_file(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            old = d / "weeks" / "2026-12-06" / "science.json"
            fetch.save(old, {"week_start": "2026-12-06"})
            c = self.client({"/runs": RUNS, "/categories": {"ok": 1},
                             "/questions": http_error(404, "NOT_FOUND")})
            self.assertEqual(fetch.run(c, [TOPIC], d), 1)
            self.assertFalse((d / "weeks" / "2026-12-13" / "science.json").exists())
            index = json.loads((d / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(index["topics"][0]["weeks"], ["2026-12-06"])

    def test_saves_week_and_skips_when_done(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            q1 = {"question": {"slug": "q1", "text": "질문 하나"}, "responses": []}
            answers = {"/runs": RUNS, "/categories": {"ok": 1}, "/questions": q1}
            fetch.run(self.client(answers), [TOPIC], d)
            saved = json.loads((d / "weeks" / "2026-12-13" / "science.json").read_text(encoding="utf-8"))
            self.assertEqual((saved["source"], len(saved["questions"])), ("GenRank.com", 1))
            index = json.loads((d / "latest.json").read_text(encoding="utf-8"))
            self.assertEqual(index["topics"][0]["questions"], [{"slug": "q1", "text": "질문 하나"}])
            c = self.client(answers)
            fetch.run(c, [TOPIC], d)
            self.assertEqual(c.calls, 1)  # 이미 받은 주는 /runs만 부름


if __name__ == "__main__":
    unittest.main()
