"""Offline UI fixture for README. Build the Web app first. No listening socket."""
from pathlib import Path
import io, wave
from playwright.sync_api import sync_playwright
Path(".local/director-v2").mkdir(parents=True,exist_ok=True)
base="https://radio.invalid"
dist=Path("apps/web/dist")
voices=[dict(id="zh-CN-YunxiNeural",label="云希",gender="male",styleHint="温和、活泼"),dict(id="zh-CN-XiaoxiaoNeural",label="晓晓",gender="female",styleHint="温暖、适合叙述")]
calls=[]
preview_ready=False
silence=io.BytesIO()
with wave.open(silence,"wb") as fixture:
    fixture.setparams((1,2,8000,0,"NONE",""))
    fixture.writeframes(bytes(8000*2*60))
def route(r):
    u=r.request.url
    if not u.startswith(base+"/"): return r.abort()
    path=u[len(base):].split("?")[0]
    if path=="/":return r.fulfill(path=dist/"index.html")
    if path.startswith("/assets/"):return r.fulfill(path=dist/"assets"/Path(path).name)
    if path=="/auth/session":return r.fulfill(json={"authenticated":True})
    if path=="/auth/login":return r.fulfill(status=204)
    if path=="/settings":return r.fulfill(json=dict(eligibleFolders=["散步"],availableFolders=["散步"],defaultVoice=voices[0]["id"],availableVoices=voices,ttsProvider="edge"))
    if path=="/media/voice-preview":
        calls.append(r.request.post_data_json)
        if preview_ready:return r.fulfill(json={"audioUrl":"/media/preview.wav"})
        return r.fulfill(status=502,json={"message":"试听暂不可用"})
    if path=="/programs":
        return r.fulfill(json=[dict(id="walk",mode="daily",title="晨间散步",summary="虚构节目",
            status="ready",audioUrl="/media/walk.wav",transcript=None,createdAt=None,updatedAt=None)])
    if path in ("/media/walk.wav","/media/preview.wav"):
        data=silence.getvalue()
        start=int(r.request.headers.get("range","bytes=0-")[6:].split("-")[0])
        return r.fulfill(status=206,body=data[start:],content_type="audio/wav",
            headers={"Accept-Ranges":"bytes","Content-Range":f"bytes {start}-{len(data)-1}/{len(data)}"})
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
    page.get_by_role("button",name="节目库",exact=True).click()
    program=page.locator('[aria-label="Audio player"] audio')
    program.wait_for(state="attached")
    program.evaluate("a=>a.play()")
    program.evaluate("a=>a.currentTime=14")
    page.get_by_role("button",name="生成",exact=True).click()
    page.get_by_text("试听原声 · Edge",exact=True).click()
    page.get_by_text("试听暂不可用",exact=True).wait_for()
    assert program.evaluate("a=>!a.paused")
    preview_ready=True
    page.get_by_text("试听原声 · Edge",exact=True).click()
    sample=page.get_by_label("短稿试听")
    sample.evaluate("a=>a.play()")
    page.wait_for_function("() => document.querySelector('[aria-label=\"Audio player\"] audio').paused")
    assert program.evaluate("a=>a.currentTime>=14") and sample.evaluate("a=>!a.paused")
    page.wait_for_function("() => JSON.parse(localStorage.getItem('or.player.v1')).positions.walk?.seconds >= 14")
    page.get_by_role("button",name="播放节目",exact=True).click()
    page.wait_for_function("() => document.querySelector('[aria-label=短稿试听]').paused")
    assert program.evaluate("a=>!a.paused && a.currentTime>=14")
    page.get_by_role("button",name="设置",exact=True).click()
    page.get_by_label("settings password").fill("fixture")
    page.get_by_role("button",name="settings sign in",exact=True).click()
    page.get_by_role("button",name="preview 云希",exact=True).click()
    settings=page.locator(".settings-voices__preview audio")
    settings.evaluate("a=>a.play()")
    page.get_by_role("button",name="播放节目",exact=True).click()
    page.wait_for_function("() => document.querySelector('.settings-voices__preview audio').paused")
    assert program.evaluate("a=>!a.paused && a.currentTime>=14")
    print("offline playback focus and resume OK")
    browser.close()
