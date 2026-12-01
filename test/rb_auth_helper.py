#!/usr/bin/env python3
"""영수증 장부 v8 시험용 로그인 도우미.

  · 시험 계정 비밀번호는 **저장소에 두지 않는다**. 환경변수로 받는다.
      RB_TEST_PASSWORD='...' python3 test/run_auth_test.py
  · 기본 시험 계정은 `천재`(최고관리자)다.
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(NoRedirect)


def post(base, payload, timeout=180):
    """POST /exec — Apps Script 가 302 로 돌려주는 결과 주소를 따라가 JSON 을 읽는다."""
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(base, data=data,
                                 headers={"Content-Type": "text/plain;charset=utf-8"})
    try:
        _opener.open(req, timeout=timeout)
        raise RuntimeError("no redirect")
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if not loc:
            raise
        body = urllib.request.urlopen(loc, timeout=timeout).read().decode("utf-8")
    return json.loads(body)


def get(base, params, timeout=180):
    url = base + "?" + urllib.parse.urlencode(params)
    return json.loads(urllib.request.urlopen(url, timeout=timeout).read().decode("utf-8"))


def password():
    pw = (os.environ.get("RB_TEST_PASSWORD") or "").strip()
    if not pw:
        print("RB_TEST_PASSWORD 환경변수에 시험 계정 비밀번호를 넣어 주세요.")
        print("  예)  RB_TEST_PASSWORD='****' python3 test/run_auth_test.py")
        sys.exit(2)
    return pw


def login(base, pw=None):
    """로그인해서 세션 토큰을 돌려준다."""
    res = post(base, {"action": "login", "password": pw if pw is not None else password()})
    if not res.get("ok"):
        raise SystemExit("로그인 실패: %s" % (res.get("error") or res))
    return res["token"]
