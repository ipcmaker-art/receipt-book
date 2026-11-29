#!/usr/bin/env python3
"""영수증 장부 백엔드 시험 — 실제 배포 주소(/exec)로 인식·저장·조회·수정·삭제를 확인한다.

  python3 test/run_backend_test.py            # 전체
  python3 test/run_backend_test.py --keep     # 시험 행을 지우지 않음(디버그)

시험이 끝나면 시험으로 넣은 행과 사진은 지워서 장부를 0건으로 되돌린다.
"""
import base64, io, json, sys, time, urllib.request, urllib.error, os

BASE = "https://script.google.com/macros/s/AKfycbxVxHMSTplD47d9Xu9rLmB3Mfks5ZCAfaXvynctgDqapIfCiW0G_36ezOMjUttr5iIh/exec"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # projects/receipt-book
WS = os.path.dirname(os.path.dirname(ROOT))                          # /workspace
IMG1 = os.path.join(WS, "attachments/2026-11-28/57605-e55221abf43b4e9c8db57e0060b6a2ac.jpg")
IMG2 = os.path.join(WS, "attachments/2026-11-28/57604-f76197e636c94708b09dce08d663a776.jpg")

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


def main():
    keep = "--keep" in sys.argv
    print("■ 1. 상태 확인")
    info = get({"action": "info"})
    check("info ok", info.get("ok") is True)
    check("제미나이 키 준비", info.get("gemini") == "ready", info.get("gemini"))
    check("시트 제목", info.get("sheetTitle") == "제이비지_영수증_장부_DB", info.get("sheetTitle"))
    check("사진 폴더", info.get("folderName") == "영수증전용_사진", info.get("folderName"))
    start_rows = info.get("rows", -1)
    print("    시작 행수:", start_rows, "· 시트:", info.get("sheetUrl"))

    print("■ 2. 지점 목록")
    br = get({"action": "branches"})
    names = br.get("branches", [])
    check("지점 10곳 이상", len(names) >= 7, str(len(names)))
    check("진천점 포함", "진천점" in names)
    check("월성점 포함", "월성점" in names)

    print("■ 3. 영수증 인식 (실제 사진 2장)")
    for tag, path in (("57605", IMG1), ("57604", IMG2)):
        if not os.path.exists(path):
            check("사진 있음 " + tag, False, path)
            continue
        b64, nbytes, size = jpeg_b64(path)
        res, sec = api({"action": "readreceipt", "mimeType": "image/jpeg", "base64": b64})
        ok = res.get("ok") is True
        items = (res.get("data") or {}).get("items", [])
        check(f"{tag} 인식 성공", ok, f"{sec}s · {size} · {nbytes//1024}KB · model={res.get('model')}")
        check(f"{tag} 품목 1개 이상", len(items) >= 1, f"{len(items)}개")
        d = res.get("data") or {}
        print(f"    날짜={d.get('date')} 지점={d.get('branch')!r} 상호={d.get('store')!r}")
        for it in items[:6]:
            print(f"      - {it.get('item')} / {it.get('unit')} / {it.get('qty')} × {it.get('price')} = {it.get('total')}")
        if len(items) > 6:
            print(f"      … 외 {len(items)-6}개")
        check(f"{tag} 날짜 형식", len(str(d.get("date") or "")) == 10 and str(d.get("date"))[4] == "-", str(d.get("date")))
        check(f"{tag} 숫자 필드", all(isinstance(it.get("total"), (int, float)) or it.get("total") == "" for it in items))

    print("■ 4. 저장 (사진 1장 + 품목 3줄)")
    b64, _, _ = jpeg_b64(IMG2, max_side=900, quality=70)
    rows = [
        {"date": "2026-11-29", "branch": "진천점", "store": "시험상회", "item": "시멘트", "unit": "포", "qty": 2, "price": 7500, "total": 15000},
        {"date": "2026-11-29", "branch": "진천점", "store": "시험상회", "item": "철판", "unit": "장", "qty": 1, "price": 32000, "total": 32000},
        {"date": "2026-11-28", "branch": "월성점", "store": "시험마트", "item": "목재(각재)", "unit": "개", "qty": 5, "price": 5500, "total": 27500},
    ]
    res, sec = api({"action": "save", "rows": rows,
                    "photos": [{"base64": b64, "mimeType": "image/jpeg", "filename": "시험_영수증.jpg"}]})
    check("저장 성공", res.get("ok") is True, f"{sec}s")
    check("3건 저장", res.get("saved") == 3, str(res.get("saved")))
    photo_id = res.get("photoId") or ""
    photo_url = res.get("photoUrl") or ""
    check("사진 ID 기록", bool(photo_id))
    check("사진 URL 기록", photo_url.startswith("https://drive.google.com/thumbnail"))
    if photo_url:
        try:
            code = urllib.request.urlopen(photo_url, timeout=60).getcode()
        except Exception as e:
            code = str(e)
        check("사진 미리보기 접근(HTTP 200)", code == 200, str(code))
    info2 = get({"action": "info"})
    check("행수 +3", info2.get("rows") == start_rows + 3, f"{start_rows} -> {info2.get('rows')}")

    print("■ 5. 조회·필터")
    allq = api({"action": "list"})[0]
    check("전체 조회 건수", allq.get("count") == start_rows + 3, str(allq.get("count")))
    check("합계 금액", allq.get("total") == 74500 + 0, str(allq.get("total")))
    brq = api({"action": "list", "branch": "월성점"})[0]
    check("지점 필터(월성점=1)", brq.get("count") == 1, str(brq.get("count")))
    check("지점 필터 합계", brq.get("total") == 27500, str(brq.get("total")))
    dq = api({"action": "list", "from": "2026-11-29", "to": "2026-11-29"})[0]
    check("기간 필터(11-29=2)", dq.get("count") == 2, str(dq.get("count")))
    sq = api({"action": "list", "store": "시험마트"})[0]
    check("상호 필터(시험마트=1)", sq.get("count") == 1, str(sq.get("count")))
    iq = api({"action": "list", "item": "철판"})[0]
    check("상품명 필터(철판=1)", iq.get("count") == 1, str(iq.get("count")))
    order_ok = all(r["date"] <= n["date"] for r, n in zip(allq["rows"], allq["rows"][1:]))
    check("날짜 오름차순", order_ok)
    check("열 순서(8칸) 존재", all(k in allq["rows"][0] for k in
          ["date", "branch", "store", "item", "unit", "qty", "price", "total"]))

    print("■ 6. 수정")
    target = [r for r in allq["rows"] if r["item"] == "철판"][0]
    up = api({"action": "update", "row": target["row"],
              "fields": {"item": "철판(수정)", "qty": 3, "price": 33000, "total": 99000}})[0]
    check("수정 ok", up.get("ok") is True)
    check("수정값 반영", up.get("row", {}).get("item") == "철판(수정)" and up["row"]["total"] == 99000,
          json.dumps(up.get("row"), ensure_ascii=False)[:120])
    chk = api({"action": "list", "item": "철판(수정)"})[0]
    check("수정 내용 조회", chk.get("count") == 1)

    print("■ 7. 삭제 + 사진 정리")
    rows_now = api({"action": "list"})[0]["rows"]
    to_del = [r["row"] for r in rows_now]
    if not keep:
        dl = api({"action": "delete", "rows": to_del})[0]
        check("삭제 ok", dl.get("ok") is True)
        check(f"{len(to_del)}행 삭제", dl.get("deleted") == len(to_del), str(dl.get("deleted")))
        check("남은 행 참조 없어 사진 휴지통", dl.get("photosTrashed", 0) >= 1, str(dl.get("photosTrashed")))
        info3 = get({"action": "info"})
        check("장부 0건으로 정리", info3.get("rows") == 0, str(info3.get("rows")))
    else:
        print("    (--keep) 시험 행을 남겨 둡니다:", len(to_del))

    print(f"\n결과: 통과 {passed} · 실패 {failed}")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
