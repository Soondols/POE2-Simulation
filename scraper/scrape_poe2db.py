#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
poe2db.tw ModifiersCalc 스크레이퍼
==================================
poe2db의 접두/접미 속성 테이블은 자바스크립트로 렌더링되므로
Playwright(헤드리스 크롬)로 페이지를 렌더링한 뒤 파싱합니다.

사용법 (Mac Studio 터미널):
  cd scraper
  pip3 install -r requirements.txt
  python3 -m playwright install chromium

  # 1) 한 분류만 테스트 (디버그 HTML도 함께 저장)
  python3 scrape_poe2db.py --only crossbows --dump

  # 2) 전체 분류 수집 (../data/ 에 js 파일 생성, manifest.js 자동 갱신)
  python3 scrape_poe2db.py

처음 실행 시 파서가 일부 분류에서 0개를 반환할 수 있습니다.
그 경우 debug/{id}.html 파일을 Claude에게 보여주면 셀렉터를 바로 고칠 수 있습니다.
"""
import argparse
import json
import re
import sys
import time
from pathlib import Path

from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright

BASE = "https://poe2db.tw/kr/"
OUT_DIR = Path(__file__).resolve().parent.parent / "data"
DEBUG_DIR = Path(__file__).resolve().parent / "debug"

# 분류 목록: id → (slug, 한글 이름, weapon 여부)
CLASSES = {
    # 한손 무기
    "claws":            ("Claws", "클로", True),
    "daggers":          ("Daggers", "단검", True),
    "wands":            ("Wands", "마법봉", True),
    "one_hand_swords":  ("One_Hand_Swords", "한손 검", True),
    "one_hand_axes":    ("One_Hand_Axes", "한손 도끼", True),
    "one_hand_maces":   ("One_Hand_Maces", "한손 철퇴", True),
    "sceptres":         ("Sceptres", "셉터", True),
    "spears":           ("Spears", "창", True),
    "flails":           ("Flails", "도리깨", True),
    # 양손 무기
    "bows":             ("Bows", "활", True),
    "staves":           ("Staves", "지팡이", True),
    "two_hand_swords":  ("Two_Hand_Swords", "양손 검", True),
    "two_hand_axes":    ("Two_Hand_Axes", "양손 도끼", True),
    "two_hand_maces":   ("Two_Hand_Maces", "양손 철퇴", True),
    "quarterstaves":    ("Quarterstaves", "육척봉", True),
    "crossbows":        ("Crossbows", "석궁", True),
    "traps":            ("Traps", "덫", True),
    "talismans":        ("Talismans", "부적", True),
    # 장신구
    "amulets":          ("Amulets", "목걸이", False),
    "rings":            ("Rings", "반지", False),
    "belts":            ("Belts", "허리띠", False),
    # 장갑
    "gloves_str":       ("Gloves_str", "장갑(힘)", False),
    "gloves_dex":       ("Gloves_dex", "장갑(민첩)", False),
    "gloves_int":       ("Gloves_int", "장갑(지능)", False),
    "gloves_str_dex":   ("Gloves_str_dex", "장갑(힘/민첩)", False),
    "gloves_str_int":   ("Gloves_str_int", "장갑(힘/지능)", False),
    "gloves_dex_int":   ("Gloves_dex_int", "장갑(민첩/지능)", False),
    # 장화
    "boots_str":        ("Boots_str", "장화(힘)", False),
    "boots_dex":        ("Boots_dex", "장화(민첩)", False),
    "boots_int":        ("Boots_int", "장화(지능)", False),
    "boots_str_dex":    ("Boots_str_dex", "장화(힘/민첩)", False),
    "boots_str_int":    ("Boots_str_int", "장화(힘/지능)", False),
    "boots_dex_int":    ("Boots_dex_int", "장화(민첩/지능)", False),
    # 갑옷
    "body_str":         ("Body_Armours_str", "갑옷(힘)", False),
    "body_dex":         ("Body_Armours_dex", "갑옷(민첩)", False),
    "body_int":         ("Body_Armours_int", "갑옷(지능)", False),
    "body_str_dex":     ("Body_Armours_str_dex", "갑옷(힘/민첩)", False),
    "body_str_int":     ("Body_Armours_str_int", "갑옷(힘/지능)", False),
    "body_dex_int":     ("Body_Armours_dex_int", "갑옷(민첩/지능)", False),
    # 투구
    "helm_str":         ("Helmets_str", "투구(힘)", False),
    "helm_dex":         ("Helmets_dex", "투구(민첩)", False),
    "helm_int":         ("Helmets_int", "투구(지능)", False),
    "helm_str_dex":     ("Helmets_str_dex", "투구(힘/민첩)", False),
    "helm_str_int":     ("Helmets_str_int", "투구(힘/지능)", False),
    "helm_dex_int":     ("Helmets_dex_int", "투구(민첩/지능)", False),
    # 보조 장비
    "quivers":          ("Quivers", "화살통", False),
    "shields_str":      ("Shields_str", "방패(힘)", False),
    "shields_str_dex":  ("Shields_str_dex", "방패(힘/민첩)", False),
    "shields_str_int":  ("Shields_str_int", "방패(힘/지능)", False),
    "bucklers":         ("Bucklers", "버클러", False),
    "foci":             ("Foci", "집중구", False),
}

RANGE_RE = re.compile(r"\((\d+)\s*[—–-]\s*(\d+)\)")
ILVL_ROW_RE = re.compile(r"^\s*(\d{1,3})\s+(.+)$")


def fetch_rendered(page, slug: str) -> str:
    """페이지 로드 후 ModifiersCalc 영역이 채워질 때까지 대기, 전체 HTML 반환"""
    url = BASE + slug
    page.goto(url, wait_until="domcontentloaded", timeout=60000)
    # 계산기 영역이 JS로 채워질 시간 확보
    try:
        page.wait_for_selector("#ModifiersCalc", timeout=20000)
    except Exception:
        pass
    page.wait_for_timeout(3500)
    # 아이템 레벨을 100으로 설정해 모든 티어가 노출되도록 시도
    try:
        il = page.query_selector("#ModifiersCalc input[type=number], #ModifiersCalc input")
        if il:
            il.fill("100")
            page.wait_for_timeout(800)
    except Exception:
        pass
    # 접힌 티어 테이블을 모두 펼치기 시도
    try:
        page.eval_on_selector_all(
            "#ModifiersCalc ~ * details, #ModifiersCalc details",
            "els => els.forEach(e => e.open = true)")
    except Exception:
        pass
    return page.content()


def section_between(soup, start_texts, stop_texts):
    """start_texts 중 하나가 들어간 헤더부터 stop_texts 헤더 전까지의 요소들"""
    # 단순화: 전체 텍스트 흐름 기준으로 처리하므로 여기서는 사용하지 않음
    return None


def parse_mod_blocks(html: str):
    """
    렌더링된 HTML에서 접두/접미 모드 그룹을 휴리스틱으로 추출.
    구조 가정:
      - 각 모드 그룹은 템플릿 텍스트('#' 포함)와
        '아이템 레벨'을 포함한 티어 테이블을 가진 블록으로 렌더링됨
      - 접두/접미 구분은 그룹 블록 또는 조상 요소의 클래스/헤더 텍스트에
        'prefix'/'suffix' 혹은 '접두'/'접미'가 포함됨
    실패 시 빈 리스트 반환 → debug HTML 확인 후 보정.
    """
    soup = BeautifulSoup(html, "lxml")
    calc = soup.select_one("#ModifiersCalc")
    if not calc:
        return [], []

    prefixes, suffixes = [], []

    # 후보 블록: '#'이 들어간 템플릿 텍스트와 (a—b) 범위를 모두 포함하는 테이블 주변
    candidates = []
    for tbl in soup.find_all("table"):
        txt = tbl.get_text(" ", strip=True)
        if "아이템 레벨" in txt and RANGE_RE.search(txt):
            candidates.append(tbl)

    for tbl in candidates:
        block = tbl
        # 템플릿/사이드 정보를 찾기 위해 조상으로 거슬러 올라감
        template, side = None, None
        node = tbl
        for _ in range(6):
            node = node.parent
            if node is None:
                break
            cls = " ".join(node.get("class", [])).lower()
            txt = node.get_text(" ", strip=True)
            if template is None:
                m = re.search(r"([^|]*#[^|]*)", txt)
                if m and "#" in m.group(1):
                    template = m.group(1).strip()
            if side is None:
                if "prefix" in cls or "접두" in txt[:200]:
                    side = "prefix"
                elif "suffix" in cls or "접미" in txt[:200]:
                    side = "suffix"
            if template and side:
                break

        tiers = []
        for tr in tbl.find_all("tr"):
            row = tr.get_text(" ", strip=True)
            m = ILVL_ROW_RE.match(row)
            if not m:
                continue
            ilvl, text = int(m.group(1)), m.group(2).strip()
            if not RANGE_RE.search(text) and not re.search(r"\d", text):
                continue
            # Weight/태그 등 꼬리 텍스트 정리
            text = re.sub(r"\s+(피해|원소|공격|속도|치명타|능력치|물리|화염|냉기|번개|카오스|생명력|마나|방어력|저항)(\s+\S+)*\s*\d*\s*$",
                          "", text).strip()
            if ilvl > 100:
                continue
            tiers.append({"ilvl": ilvl, "text": text})

        if not tiers:
            continue
        tiers.sort(key=lambda t: t["ilvl"])
        group = {
            "group": re.sub(r"\W+", "_", (template or tiers[-1]["text"]))[:60],
            "text": template or tiers[-1]["text"],
            "calc": guess_calc(template or tiers[-1]["text"]),
            "tags": [],
            "tiers": tiers,
        }
        (prefixes if side == "prefix" else suffixes if side == "suffix"
         else prefixes).append(group)  # 사이드 불명 시 일단 접두로, 디버그로 확인

    return prefixes, suffixes


def guess_calc(text: str):
    t = text or ""
    if "물리 피해" in t and "% 증가" in t and "명중" in t: return "inc_phys_acc"
    if "물리 피해" in t and "% 증가" in t: return "inc_phys"
    if "물리 피해" in t and "추가" in t: return "flat_phys"
    if "화염 피해" in t and "추가" in t: return "flat_fire"
    if "냉기 피해" in t and "추가" in t: return "flat_cold"
    if "번개 피해" in t and "추가" in t: return "flat_lightning"
    if "카오스 피해" in t and "추가" in t: return "flat_chaos"
    if "공격 속도" in t: return "inc_aspd"
    return None


def parse_bases(html: str, is_weapon: bool):
    """정적 영역의 베이스 아이템 파싱 (이름/레벨/기본 속성/내재 옵션)"""
    soup = BeautifulSoup(html, "lxml")
    bases = []
    # 베이스 블록: 아이템 상세 페이지 링크 + 속성 라인들
    for a in soup.select("a[href]"):
        name = a.get_text(strip=True)
        if not name or len(name) > 30:
            continue
        block = a.find_parent()
        if not block:
            continue
        txt = block.get_text("\n", strip=True)
        if is_weapon and "물리 피해:" not in txt:
            continue
        if not is_weapon and not re.search(r"(방어도|회피|에너지 보호막|요구 사항):", txt):
            continue
        props, implicit, lvl = {}, None, 1
        for line in txt.split("\n"):
            line = line.strip()
            m = re.match(r"물리 피해:\s*([\d]+-[\d]+)", line)
            if m: props["phys"] = m.group(1); continue
            m = re.match(r"치명타.*확률:\s*([\d.]+%)", line)
            if m: props["crit"] = m.group(1); continue
            m = re.match(r"초당 공격 횟수:\s*([\d.]+)", line)
            if m: props["aps"] = float(m.group(1)); continue
            m = re.match(r"재장전 시간:\s*([\d.]+)", line)
            if m: props["reload"] = float(m.group(1)); continue
            m = re.match(r"방어도:\s*(\d+)", line)
            if m: props["armour"] = int(m.group(1)); continue
            m = re.match(r"회피:\s*(\d+)", line)
            if m: props["evasion"] = int(m.group(1)); continue
            m = re.match(r"에너지 보호막:\s*(\d+)", line)
            if m: props["es"] = int(m.group(1)); continue
            m = re.match(r"요구 사항:\s*레벨\s*(\d+)", line)
            if m: lvl = int(m.group(1)); continue
            if RANGE_RE.search(line) or re.search(r"(추가 장전|관통|토템|투사체)", line):
                if name not in line:
                    implicit = line
        if props:
            bases.append({"name": name, "lvl": lvl, "props": props, "implicit": implicit})
    # 중복 제거 (고유 아이템 중복 노출 방지: 이름 기준 첫 항목만)
    seen, out = set(), []
    for b in bases:
        if b["name"] in seen:
            continue
        seen.add(b["name"]); out.append(b)
    return out


def write_data_js(cid: str, name: str, slug: str, bases, prefixes, suffixes):
    obj = {
        "id": cid, "name": name, "domain": "auto",
        "source": BASE + slug,
        "note": f"poe2db 스크레이핑 {time.strftime('%Y-%m-%d')}",
        "bases": bases, "prefixes": prefixes, "suffixes": suffixes,
        "essences": [], "vaalEnchants": [],
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"{cid}.js"
    with open(path, "w", encoding="utf-8") as f:
        f.write('window.POE2_DATA = window.POE2_DATA || {};\n')
        f.write(f'window.POE2_DATA["{cid}"] = ')
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write(";\n")
    return path


def update_manifest(done: dict):
    path = OUT_DIR / "manifest.js"
    lines = ["/* 스크레이퍼가 자동 생성한 매니페스트 */",
             "window.POE2_MANIFEST = ["]
    for cid, name in done.items():
        lines.append(f'  {{ id: "{cid}", name: "{name}", file: "{cid}.js" }},')
    lines.append("];\n")
    path.write_text("\n".join(lines), encoding="utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--only", help="특정 분류 id만 수집 (예: crossbows)")
    ap.add_argument("--dump", action="store_true", help="렌더링 HTML을 debug/ 에 저장")
    ap.add_argument("--delay", type=float, default=2.0, help="요청 간 대기(초)")
    args = ap.parse_args()

    targets = {args.only: CLASSES[args.only]} if args.only else CLASSES
    done = {}

    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1600, "height": 1200})
        for cid, (slug, name, is_weapon) in targets.items():
            print(f"[{cid}] {name} ... ", end="", flush=True)
            try:
                html = fetch_rendered(page, slug)
                if args.dump:
                    DEBUG_DIR.mkdir(exist_ok=True)
                    (DEBUG_DIR / f"{cid}.html").write_text(html, encoding="utf-8")
                bases = parse_bases(html, is_weapon)
                prefixes, suffixes = parse_mod_blocks(html)
                write_data_js(cid, name, slug, bases, prefixes, suffixes)
                done[cid] = name
                print(f"베이스 {len(bases)} · 접두 {len(prefixes)} · 접미 {len(suffixes)}")
                if len(prefixes) + len(suffixes) == 0:
                    print(f"    ⚠ 모드 0개 — debug/{cid}.html 을 --dump 로 저장해 확인하세요")
            except Exception as e:
                print(f"실패: {e}")
            time.sleep(args.delay)
        browser.close()

    if done:
        update_manifest(done)
        print(f"\nmanifest.js 갱신 완료 ({len(done)}개 분류)")
    print("끝. index.html 을 열어 확인하세요.")


if __name__ == "__main__":
    sys.exit(main())
