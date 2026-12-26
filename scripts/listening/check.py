"""Run on a local pair made by build.mjs. No microphone, server or cloud."""
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

root = Path("output/blue-chair")
report = json.loads((root / "timings.json").read_text("utf8"))
tracks = report["tracks"]
assert len(tracks) == 2 and {t["sid"] for t in tracks} == {29, 63}
assert report["lines"][report["pivot"]].startswith("不过，")
for t in tracks:
    assert t["seconds"] >= 300 and not t.get("fallback")
    assert abs(t["loudness"]["integratedLufs"] + 16) <= 0.5
    assert t["loudness"]["truePeakDb"] <= -1.5
    starts = t["starts"]
    assert len(starts) == len(report["lines"]) and starts[0] == 0
    assert all(a < b for a, b in zip(starts, starts[1:]))
    assert starts[-1] < t["seconds"] * 1000
assert abs(tracks[0]["loudness"]["integratedLufs"] - tracks[1]["loudness"]["integratedLufs"]) <= 0.5

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page()
    errors = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.set_default_timeout(6000)

    def wait_for(test):
        # Poll through Playwright without relaxing the offline page CSP.
        for _ in range(120):
            if page.evaluate(test):
                return
            page.wait_for_timeout(50)
        raise AssertionError(test)

    page.goto((root / "index.html").resolve().as_uri())
    wait_for("document.querySelector('audio').readyState >= 1")
    for width in (320, 390, 768, 1024, 1280):
        page.set_viewport_size({"width": width, "height": 800})
        assert page.evaluate("document.body.scrollWidth<=innerWidth")
        assert page.locator("#a").inner_text() == "声音 A"
        page.click("#pivot")
        for name in ("a", "b"):
            page.click("#" + name)
            wait_for("""player.readyState>=2 && !player.paused && current===pivot
                && Math.abs(player.currentTime-tracks[active].starts[pivot]/1000)<1""")
            assert page.locator("#script [aria-current=true]").inner_text().find("不过，") >= 0
        page.click("#play")
        assert page.evaluate("player.paused")
        page.click("#save")
        assert "已选声音 B" in page.locator("#result").inner_text()
        page.click("#reveal")
        assert "LUFS" in page.locator("#result").inner_text()
        page.click("#reveal")
        page.click("#last")
        wait_for("current===lines.length-1 && !player.paused")
        page.click("#start")
        wait_for("player.currentTime<1 && current===0")
        page.click("#play")
        print("OK", width)
    page.evaluate("""()=>{for(const id of ['a','b','a','b'])document.getElementById(id).click()}""")
    wait_for("!player.paused && active===1 && player.readyState>=2")
    page.evaluate("player.src='missing-file.mp3'")
    wait_for("document.querySelector('#notice').textContent.includes('无法读取')")
    page.click("#a")
    wait_for("player.readyState>=2 && !player.paused && !player.error")
    assert not errors, errors
    browser.close()
