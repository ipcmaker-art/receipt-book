#!/usr/bin/env python3
"""영수증 장부 백엔드 시험 — 실제 배포 주소(/exec)로 인식·저장·조회·수정·삭제·이중등록 차단을 확인한다.

  python3 test/run_backend_test.py            # 전체
  python3 test/run_backend_test.py --keep     # 시험 행을 지우지 않음(디버그)

v5: 장부 10열(날짜·지점명·거래처·명칭·규격·단위·수량·금액·합계금액·비고) + 보조 6열.
v7: 🏢 지점 관리(branchcounts/addbranch/renamebranch/deletebranch). 지점 시험은 run_branch_test.py.
    시험으로 넣은 행은 지워서 장부를 처음 상태로 되돌린다. 드라이브는 건드리지 않는다.
"""
import base64, io, json, os, re, sys, time, urllib.request, urllib.error

BASE = "https://script.google.com/macros/s/AKfycbxVxHMSTplD47d9Xu9rLmB3Mfks5ZCAfaXvynctgDqapIfCiW0G_36ezOMjUttr5iIh/exec"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # projects/receipt-book
WS = os.path.dirname(os.path.dirname(ROOT))                          # /workspace
IMG1 = os.path.join(WS, "attachments/2026-11-28/57605-e55221abf43b4e9c8db57e0060b6a2ac.jpg")
IMG2 = os.path.join(WS, "attachments/2026-11-28/57604-f76197e636c94708b09dce08d663a776.jpg")

TIME_RE = re.compile(r"^\d{2}:\d{2}:\d{2}$")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from rb_auth_helper import login as rb_login      # noqa: E402  (v8 로그인 — 비밀번호는 환경변수)

TOKEN = ""

passed, failed = 0, 0


def check(name, cond, extra=""):
    global passed, failed
    if cond:
        passed += 1
        print("  ✅", name, extra)
    else:
        failed += 1
        print("  ❌", name, extra)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


opener = urllib.request.build_opener(NoRedirect)


def api(payload, timeout=180):
    payload = dict(payload)
    if TOKEN and "token" not in payload:
        payload["token"] = TOKEN
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE, data=data, headers={"Content-Type": "text/plain;charset=utf-8"})
    t0 = time.time()
    try:
        opener.open(req, timeout=timeout)
        raise RuntimeError("no redirect")
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if not loc:
            raise
        body = urllib.request.urlopen(loc, timeout=timeout).read().decode()
    return json.loads(body), round(time.time() - t0, 1)


def get(params, timeout=120):
    import urllib.parse
    params = dict(params)
    if TOKEN and "token" not in params:
        params["token"] = TOKEN
    url = BASE + "?" + urllib.parse.urlencode(params)
    return json.loads(urllib.request.urlopen(url, timeout=timeout).read().decode())


def jpeg_b64(path, max_side=2000, quality=88):
    from PIL import Image
    im = Image.open(path).convert("RGB")
    w, h = im.size
    s = min(1.0, max_side / max(w, h))
    im2 = im.resize((max(1, int(w * s)), max(1, int(h * s))), Image.Resampling.LANCZOS)
    buf = io.BytesIO()
    im2.save(buf, format="JPEG", quality=quality)
    raw = buf.getvalue()
    return base64.b64encode(raw).decode(), len(raw), im2.size


def post_noauth(payload, timeout=120):
    """토큰 없이 부른다(차단 확인용)."""
    return _post_raw(payload, timeout)


def _post_raw(payload, timeout=120):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(BASE, data=data, headers={"Content-Type": "text/plain;charset=utf-8"})
    try:
        opener.open(req, timeout=timeout)
        raise RuntimeError("no redirect")
    except urllib.error.HTTPError as e:
        loc = e.headers.get("Location")
        if not loc:
            raise
        body = urllib.request.urlopen(loc, timeout=timeout).read().decode()
    return json.loads(body)


def rows_of(store=None):
    q = {"action": "list"}
    if store:
        q["store"] = store
    return api(q)[0]


def main():
    global TOKEN
    keep = "--keep" in sys.argv

    print("■ 0. 로그인 (v8)")
    ping = post_noauth({"action": "ping"})
    check("ping 은 로그인 없이 된다", ping.get("ok") is True, str(ping.get("version")))
    blocked = post_noauth({"action": "list"})
    check("토큰 없는 list 차단", blocked.get("code") == "auth", str(blocked.get("code")))
    TOKEN = rb_login(BASE)
    check("토큰 받음", bool(TOKEN), "len=%d" % len(TOKEN))

    print("■ 1. 상태 확인")
    info = get({"action": "info"})
    check("info ok", info.get("ok") is True)
    check("서버 v8 배포", info.get("version") == "v8", str(info.get("version")))
    check("제미나이 키 준비", info.get("gemini") == "ready", info.get("gemini"))
    check("시트 제목", info.get("sheetTitle") == "제이비지_영수증_장부_DB", info.get("sheetTitle"))
    check("사진 폴더 정보 없음(사진 저장 안 함)", "folderId" not in info and "folderName" not in info,
          str([k for k in info if "folder" in k.lower()]))
    headers = info.get("headers") or []
    check("앞 10열 순서",
          headers[:10] == ["날짜", "지점명", "거래처", "명칭", "규격", "단위", "수량", "금액", "합계금액", "비고"],
          str(headers[:10]))
    check("11번째부터 보조 열", headers[10:16] == ["영수증시간", "등록일시", "영수증사진ID", "영수증사진URL", "묶음ID", "행ID"],
          str(headers[10:16]))
    start_rows = info.get("rows", -1)
    base = rows_of()
    base_row_nums = {r["row"] for r in base["rows"]}
    base_total = base.get("total", 0)
    base_br_total = sum(r["total"] for r in base["rows"] if r["branch"] == "월성점" and isinstance(r["total"], (int, float)))
    print("    시작 행수:", start_rows, "· 시트:", info.get("sheetUrl"))

    print("■ 2. 지점 목록")
    br = get({"action": "branches"})
    names = br.get("branches", [])
    check("지점 7곳 이상", len(names) >= 7, str(len(names)))
    check("진천점 포함", "진천점" in names)
    check("월성점 포함", "월성점" in names)

    print("■ 3. 영수증 인식 (실제 사진 2장) — 거래시간까지")
    seen_times = []
    for tag, path in (("57605", IMG1), ("57604", IMG2)):
        if not os.path.exists(path):
            check("사진 있음 " + tag, False, path)
            continue
        b64, nbytes, size = jpeg_b64(path)
        res, sec = api({"action": "readreceipt", "mimeType": "image/jpeg", "base64": b64})
        ok = res.get("ok") is True
        d = res.get("data") or {}
        items = d.get("items", [])
        check(f"{tag} 인식 성공", ok, f"{sec}s · {size} · {nbytes//1024}KB · model={res.get('model')}")
        check(f"{tag} 품목 1개 이상", len(items) >= 1, f"{len(items)}개")
        check(f"{tag} 날짜 형식", len(str(d.get("date") or "")) == 10 and str(d.get("date"))[4] == "-", str(d.get("date")))
        t = d.get("time", None)
        check(f"{tag} 거래시간 필드 있음", isinstance(t, str), repr(t))
        check(f"{tag} 거래시간 형식(HH:MM:SS 또는 빈값)", t == "" or bool(TIME_RE.match(t or "")), repr(t))
        item_times = {it.get("time", "") for it in items}
        if d.get("receipts", 1) <= 1:
            check(f"{tag} 품목마다 시간 전달", item_times <= {t}, str(sorted(item_times)))
        else:
            # 사진 한 장에 영수증이 여러 장이면 장마다 시간이 다를 수 있다
            check(f"{tag} 품목마다 시간 전달(장별 분리)",
                  all(x != "" and bool(TIME_RE.match(x)) for x in item_times),
                  str(sorted(item_times)))
            check(f"{tag} 첫 영수증 시간 = 대표 시간", t in item_times, f"{t} / {sorted(item_times)}")
        check(f"{tag} 숫자 필드", all(isinstance(it.get("total"), (int, float)) or it.get("total") == "" for it in items))
        print(f"    날짜={d.get('date')} 시간={t!r} 지점={d.get('branch')!r} 상호={d.get('store')!r} · 영수증 {d.get('receipts')}장")
        for it in items[:6]:
            print(f"      - {it.get('time')} {it.get('item')} / {it.get('unit')} / {it.get('qty')} × {it.get('price')} = {it.get('total')}")
        if len(items) > 6:
            print(f"      … 외 {len(items)-6}개")
        seen_times.append(t)
    print("    인식된 시간:", seen_times)

    print("■ 4. 저장 (거래시간 포함 · 사진 없이)")
    b64, _, _ = jpeg_b64(IMG2, max_side=900, quality=70)
    rows_time = [
        {"date": "2026-11-29", "time": "10:15:00", "branch": "진천점", "store": "시험상회", "item": "시멘트", "spec": "외장형", "unit": "포", "qty": 2, "price": 7500, "total": 15000, "note": "시험비고"},
        {"date": "2026-11-29", "time": "10:15:00", "branch": "진천점", "store": "시험상회", "item": "철판", "unit": "장", "qty": 1, "price": 32000, "total": 32000},
        {"date": "2026-11-29", "time": "11:40:00", "branch": "월성점", "store": "시험마트", "item": "목재(각재)", "unit": "개", "qty": 5, "price": 5500, "total": 27500},
    ]
    # 사진 바이트를 일부러 함께 보낸다 — v3 서버는 이걸 무시해야 한다(구버전 클라이언트 호환 확인)
    res, sec = api({"action": "save", "rows": rows_time,
                    "photos": [{"base64": b64, "mimeType": "image/jpeg", "filename": "시험_영수증.jpg"}]})
    check("저장 성공", res.get("ok") is True, f"{sec}s")
    check("3건 저장", res.get("saved") == 3, str(res.get("saved")))
    check("응답에 사진 ID 없음", not res.get("photoId"), repr(res.get("photoId")))
    check("응답에 사진 URL 없음", not res.get("photoUrl"), repr(res.get("photoUrl")))
    check("사진 저장을 하지 않아 저장이 빠름(30초 이내)", sec < 30, f"{sec}s")
    info2 = get({"action": "info"})
    check("행수 +3", info2.get("rows") == start_rows + 3, f"{start_rows} -> {info2.get('rows')}")
    saved = [r for r in rows_of("시험상회")["rows"] if r.get("time") == "10:15:00"]
    check("저장된 행에 거래시간", len(saved) == 2 and {r["item"] for r in saved} == {"시멘트", "철판"},
          str([(r.get('item'), r.get('time')) for r in saved]))
    check("저장된 행에 규격·비고", any(r.get("spec") == "외장형" for r in saved) and any(r.get("note") == "시험비고" for r in saved),
          str([(r.get("item"), r.get("spec"), r.get("note")) for r in saved]))
    check("저장된 행의 사진 칸이 모두 빈 값", all(r.get("photoId") == "" and r.get("photoUrl") == "" for r in saved),
          str([(r.get("photoId"), r.get("photoUrl")) for r in saved]))

    print("■ 5. 이중등록 차단")
    res, _ = api({"action": "save", "rows": rows_time})
    check("같은 날짜·시간·상호 재저장 차단", res.get("ok") is False and res.get("code") == "duplicate", json.dumps(res, ensure_ascii=False)[:160])
    check("차단 안내 문구", "이미 등록된 영수증" in (res.get("error") or ""), res.get("error"))
    dup = res.get("duplicate") or {}
    check("차단 정보(날짜·시간·상호)", dup.get("date") == "2026-11-29" and dup.get("time") == "10:15:00" and dup.get("store") == "시험상회",
          json.dumps(dup, ensure_ascii=False)[:120])

    # 같은 날짜·시간이라도 상호가 다르면 허용
    res, _ = api({"action": "save", "rows": [
        {"date": "2026-11-29", "time": "10:15:00", "branch": "진천점", "store": "다른상회", "item": "볼트", "unit": "개", "qty": 1, "price": 500, "total": 500},
    ]})
    check("다른 상호 허용", res.get("ok") is True, str(res.get("saved")))
    res, _ = api({"action": "save", "rows": [
        {"date": "2026-11-29", "time": "10:15:00", "branch": "진천점", "store": "다른상회", "item": "볼트", "unit": "개", "qty": 1, "price": 500, "total": 500},
    ]})
    check("그 다른 상호도 재저장은 차단", res.get("ok") is False and res.get("code") == "duplicate", str(res.get("code")))

    # 같은 날짜·상호라도 시간이 다르면 허용
    res, _ = api({"action": "save", "rows": [
        {"date": "2026-11-29", "time": "16:05:00", "branch": "진천점", "store": "시험상회", "item": "시멘트", "unit": "포", "qty": 2, "price": 7500, "total": 15000},
        {"date": "2026-11-29", "time": "16:05:00", "branch": "진천점", "store": "시험상회", "item": "철판", "unit": "장", "qty": 1, "price": 32000, "total": 32000},
    ]})
    check("다른 시간 허용", res.get("ok") is True, str(res.get("saved")))

    # 시간이 없을 때 — 같은 날짜·지점·상호·총액이면 차단
    rows_notime = [
        {"date": "2026-11-28", "time": "", "branch": "본사", "store": "시간없는상회", "item": "공구", "unit": "개", "qty": 1, "price": 4000, "total": 4000},
        {"date": "2026-11-28", "time": "", "branch": "본사", "store": "시간없는상회", "item": "장갑", "unit": "켤레", "qty": 2, "price": 1500, "total": 3000},
    ]
    res, _ = api({"action": "save", "rows": rows_notime})
    check("시간 없는 영수증 저장", res.get("ok") is True, str(res.get("saved")))
    res, _ = api({"action": "save", "rows": rows_notime})
    check("시간 없음 + 같은 총액 차단", res.get("ok") is False and res.get("code") == "duplicate", str(res.get("code")))
    res, _ = api({"action": "save", "rows": [
        {"date": "2026-11-28", "time": "", "branch": "본사", "store": "시간없는상회", "item": "공구", "unit": "개", "qty": 1, "price": 4000, "total": 4000},
    ]})
    check("시간 없음 + 다른 총액 허용", res.get("ok") is True, str(res.get("saved")))

    print("■ 6. 조회·필터")
    allq = rows_of()
    new_rows = [r for r in allq["rows"] if r["row"] not in base_row_nums]
    base_br = len([r for r in base["rows"] if r["branch"] == "월성점"])
    base_day = len([r for r in base["rows"] if r["date"] == "2026-11-29"])
    base_store = len([r for r in base["rows"] if "시험마트" in r["store"]])
    # 명칭·규격 어느 쪽에 있어도 찾는다(v5) — 기준도 같은 규칙으로 센다
    base_item = len([r for r in base["rows"] if "철판" in (r.get("item") or "") or "철판" in (r.get("spec") or "")])
    check("추가된 행 수", len(new_rows) == 9, str(len(new_rows)))
    delta = allq.get("total", 0) - base_total
    check("합계 증분", delta == 15000 + 32000 + 27500 + 500 + 47000 + 7000 + 4000, str(delta))
    brq = api({"action": "list", "branch": "월성점"})[0]
    check("지점 필터(월성점)", brq.get("count") == base_br + 1, f"{brq.get('count')} (기존 {base_br})")
    check("지점 필터 합계", brq.get("total") == base_br_total + 27500, str(brq.get("total")))
    dq = api({"action": "list", "from": "2026-11-29", "to": "2026-11-29"})[0]
    check("기간 필터(11-29)", dq.get("count") == base_day + 6, f"{dq.get('count')} (기존 {base_day})")
    sq = api({"action": "list", "store": "시험마트"})[0]
    check("상호 필터(시험마트)", sq.get("count") == base_store + 1, f"{sq.get('count')} (기존 {base_store})")
    iq = api({"action": "list", "item": "철판"})[0]
    check("상품명 필터(철판)", iq.get("count") == base_item + 2, f"{iq.get('count')} (기존 {base_item})")
    order_ok = all(r["date"] <= n["date"] for r, n in zip(allq["rows"], allq["rows"][1:]))
    check("날짜 오름차순", order_ok)
    check("열 순서(10칸) 존재", all(k in allq["rows"][0] for k in
          ["date", "branch", "store", "item", "spec", "unit", "qty", "price", "total", "note"]))
    check("조회 행에 time 필드", all("time" in r for r in allq["rows"]))

    print("■ 7. 수정")
    target = [r for r in allq["rows"] if r["item"] == "철판" and r.get("time") == "10:15:00"][0]
    up = api({"action": "update", "row": target["row"],
              "fields": {"item": "철판(수정)", "spec": "수정규격", "note": "수정비고",
                         "qty": 3, "price": 33000, "total": 99000, "time": "10:21:45"}})[0]
    check("수정 ok", up.get("ok") is True)
    check("수정값 반영", up.get("row", {}).get("item") == "철판(수정)" and up["row"]["spec"] == "수정규격" and up["row"]["note"] == "수정비고"
          and up["row"]["total"] == 99000 and up["row"]["time"] == "10:21:45",
          json.dumps(up.get("row"), ensure_ascii=False)[:140])
    chk = api({"action": "list", "item": "철판(수정)"})[0]
    check("수정 내용 조회", chk.get("count") == 1)

    print("■ 8. 삭제 (사진 정리 없이 행만)")
    rows_now = rows_of()["rows"]
    to_del = [r["row"] for r in rows_now if r["row"] not in base_row_nums]
    if not keep:
        dl = api({"action": "delete", "rows": to_del})[0]
        check("삭제 ok", dl.get("ok") is True)
        check(f"{len(to_del)}행 삭제", dl.get("deleted") == len(to_del), str(dl.get("deleted")))
        check("사진 휴지통 처리 없음", "photosTrashed" not in dl, str(dl.get("photosTrashed")))
        info3 = get({"action": "info"})
        check("장부 처음 상태로 정리", info3.get("rows") == start_rows, str(info3.get("rows")))
    else:
        print("    (--keep) 시험 행을 남겨 둡니다:", len(to_del))

    print(f"\n결과: 통과 {passed} · 실패 {failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
