"""Offline UI fixture for README. Build the Web app first. No listening socket."""
from pathlib import Path
from playwright.sync_api import sync_playwright
Path(".local/director-v2").mkdir(parents=True,exist_ok=True)
base="https://radio.invalid"
dist=Path("apps/web/dist")
voices=[dict(id="zh-CN-YunxiNeural",label="云希",gender="male",styleHint="温和、活泼"),dict(id="zh-CN-XiaoxiaoNeural",label="晓晓",gender="female",styleHint="温暖、适合叙述")]
calls=[]
def route(r):
    u=r.request.url
    if not u.startswith(base+"/"): return r.abort()
    path=u[len(base):].split("?")[0]
    if path=="/":return r.fulfill(path=dist/"index.html")
    if path.startswith("/assets/"):return r.fulfill(path=dist/"assets"/Path(path).name)
    if path=="/auth/session":return r.fulfill(json={"authenticated":True})
    if path=="/settings":return r.fulfill(json=dict(eligibleFolders=["散步"],availableFolders=["散步"],defaultVoice=voices[0]["id"],availableVoices=voices,ttsProvider="edge"))
    if path=="/media/voice-preview":
        calls.append(r.request.post_data_json)
        return r.fulfill(status=502,json={"message":"试听暂不可用"})
    if path=="/generate/revisions":
        return r.fulfill(json=[dict(title="新版",filename="新版.md",digest="fixture")])
    if path=="/uploads":
        calls.append(r.request.post_data_json)
        return r.fulfill(status=201,json={"upload":{"id":"edit"}})
    if path=="/generate":
        calls.append(r.request.post_data_json)
        return r.fulfill(status=202,json={"status":"queued","jobId":"demo"})
    return r.fulfill(json=[])
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",args=["--host-resolver-rules=MAP * ~NOTFOUND"])
    page=browser.new_page(viewport={"width":1100,"height":960},service_workers="block")
    page.route("**/*",route)
    page.set_default_timeout(5000)
    page.goto(base+"/#generate")
    page.get_by_role("button",name="故事",exact=True).click()
    panel=page.locator("section").filter(has_text="声音导演").last
    for w in [360,1100]:
        page.set_viewport_size({"width":w,"height":960})
        page.wait_for_timeout(300)
        assert page.locator("body").evaluate("e=>e.scrollWidth")<=w
        panel.evaluate("e=>e.scrollIntoView({block:'center',behavior:'instant'})")
        panel.screenshot(path=f".local/director-v2/screen-{w}.png")
    assert not calls
    page.get_by_text("检查长期授权目录中的新版笔记",exact=True).click()
    page.get_by_text("生成新版 · 新版.md",exact=True).click()
    page.get_by_text("已排队",exact=False).first.wait_for()
    assert len(calls)==1 and calls[0]["revision"]=="fixture" and "uploadIds" not in calls[0]
    calls.clear()
    page.get_by_label("选择笔记文件").set_input_files(dict(name="fixture.md",mimeType="text/markdown",buffer=b"omit this"))
    page.get_by_text("核对与编辑",exact=True).click()
    field=page.get_by_label("本次文稿 fixture.md")
    field.fill("")
    assert page.get_by_text("加入生成队列",exact=True).is_disabled()
    field.fill("只提交这个版本")
    page.get_by_text("试听故事 · Edge",exact=True).click()
    page.get_by_text("试听暂不可用",exact=True).wait_for()
    assert not page.get_by_text("生成新版 · 新版.md",exact=True).count()
    page.get_by_text("加入生成队列",exact=True).click()
    page.get_by_text("已排队",exact=False).first.wait_for()
    assert calls[0]==dict(sample="director",voiceId=voices[0]["id"],consent="edge",direction="story")
    assert len(calls)==3 and calls[1]["content"]=="只提交这个版本"
    assert calls[2]["direction"]=="story" and calls[2]["uploadIds"]==["edit"]
    print("offline failure and queue OK")
    browser.close()
