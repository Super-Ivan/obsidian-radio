import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { api, ApiError, isAuthError, type GenerateResponse, type SettingsResponse } from "../lib/api";
import { VoiceDirector } from "../components/voice-director";
import type { Direction } from "@obsidian-radio/core/src/direction";
import { useAuth } from "../lib/auth-context";

type GenerateStatus = "idle" | "submitting" | "queued" | "error";

type LocalUpload = {
  id: string;
  file: File;
  filename: string;
  selected: boolean;
  draft?: string;
};

function readFileAsText(file: File) {
  if (typeof file.text === "function") {
    return file.text();
  }

  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(typeof reader.result === "string" ? reader.result : "");
    };
    reader.onerror = () => {
      reject(new Error(`读取 ${file.name} 失败。`));
    };
    reader.readAsText(file);
  });
}

function UploadDraft({upload,update,disabled}:{
  upload:LocalUpload;update:(value?:string)=>void;disabled:boolean
}){
  const [open,setOpen]=useState(false);
  const [error,setError]=useState("");
  const [loading,setLoading]=useState(false);
  async function toggle(){
    if(open){setOpen(false);return}
    setLoading(true);setError("");
    try{
      if(upload.draft===undefined)update(await readFileAsText(upload.file));
      setOpen(true);
    }catch{setError("读取失败，请重新选择文件。")}
    finally{setLoading(false)}
  }
  return <div className="draft-editor">
    <button type="button" className="library-link" disabled={disabled||loading} onClick={()=>void toggle()}>
      {loading?"读取中…":open?"收起文稿":upload.draft===undefined?"核对与编辑":"继续编辑"}
    </button>
    {open&&<label>仅修改本次上传，离开页面后草稿不保留。请先删去私密内容。
      <textarea aria-label={"本次文稿 "+upload.filename} rows={7} spellCheck={false} disabled={disabled}
        value={upload.draft??""} onChange={e=>update(e.target.value)}/>
    </label>}
    {upload.draft!==undefined&&<button type="button" className="library-link" disabled={disabled}
      onClick={()=>{if(confirm("放弃本次编辑并使用原文件？")){update();setOpen(false)}}}>恢复原文件</button>}
    {error&&<p role="alert">{error}</p>}
    {upload.draft!==undefined&&!upload.draft.trim()&&<p role="alert">文稿为空，请补充正文或取消勾选。</p>}
  </div>;
}

export function GeneratePage() {
  const { status: authStatus, signIn, reportAuthError } = useAuth();
  const uploadSequence = useRef(0);
  const directoryInputRef = useRef<HTMLInputElement | null>(null);
  const [sessionPassword, setSessionPassword] = useState("");
  const [sessionStatus, setSessionStatus] = useState<"signed-out" | "signing-in" | "ready" | "error">(
    "signed-out"
  );
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
  const [generateStatus, setGenerateStatus] = useState<GenerateStatus>("idle");
  const [episodes, setEpisodes] = useState<NonNullable<GenerateResponse["episodes"]>>([]);
  const [jobId, setJobId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [direction,setDirection]=useState<Direction>();
  const [selectedVoice, setSelectedVoice] = useState("zh-CN-YunyangNeural");
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [folderSelectionChanged, setFolderSelectionChanged] = useState(false);
  const [uploads, setUploads] = useState<LocalUpload[]>([]);
  const settingsLoadedRef = useRef(false);

  const isAuthenticatedNow = authStatus === "authenticated";
  const isSubmittingGeneration = generateStatus === "submitting";
  const usesDeepSeek = settings?.ttsProvider === "deepseek";

  useEffect(() => {
    if (!directoryInputRef.current) {
      return;
    }

    directoryInputRef.current.setAttribute("webkitdirectory", "");
    directoryInputRef.current.setAttribute("directory", "");
  }, [isAuthenticatedNow]);

  const selectedUploads = useMemo(
    () => uploads.filter((upload) => upload.selected),
    [uploads]
  );

  const loadSettings = useCallback(async () => {
    const payload = await api.getSettings();
    const nextSettings: SettingsResponse = {
      availableFolders: Array.from(new Set([...(payload.availableFolders ?? []), ...(payload.eligibleFolders ?? [])])),
      availableVoices: payload.availableVoices ?? [],
      eligibleFolders: payload.eligibleFolders ?? [],
      preferUnheardNotes: payload.preferUnheardNotes ?? true,
      defaultMode: payload.defaultMode === "interactive" ? "interactive" : "daily",
      defaultVoice: payload.defaultVoice ?? "zh-CN-YunyangNeural",
      editor: payload.editor,
      ttsProvider: payload.ttsProvider
    };

    setSettings(nextSettings);
    setSelectedVoice(nextSettings.defaultVoice);
    setSelectedFolders(nextSettings.eligibleFolders);
    setFolderSelectionChanged(false);
    settingsLoadedRef.current = true;
    return nextSettings;
  }, []);

  useEffect(() => {
    if (!isAuthenticatedNow || settingsLoadedRef.current) {
      return;
    }

    let isActive = true;

    void loadSettings().catch(() => {
      if (isActive) {
        setSettings(null);
      }
    });

    return () => {
      isActive = false;
    };
  }, [isAuthenticatedNow, loadSettings]);

  const signInLocally = async () => {
    setSessionStatus("signing-in");
    setSessionMessage(null);

    try {
      await signIn(sessionPassword);
      setSessionStatus("ready");
      setSessionMessage("已登录，现在可以整理并生成新节目。");

      // Await the first settings load so the workbench never renders against
      // half-loaded folder/voice data.
      if (!settingsLoadedRef.current) {
        await loadSettings().catch(() => setSettings(null));
      }
    } catch (error) {
      setSessionStatus("error");
      setSessionMessage(error instanceof ApiError ? error.message : "登录失败。");
    }
  };

  const mergeUploads = (fileList: FileList | null, directory = false) => {
    if (!fileList || fileList.length === 0) {
      return;
    }

    const files = Array.from(fileList).filter((file) =>
      /\.(md|markdown|txt)$/i.test(file.name) && file.size > 0 &&
      !(file.webkitRelativePath || file.name).split("/").some((part) => part.startsWith("."))
    );
    setEpisodes([]);
    setJobId(null);
    if (!files.length) {
      setGenerateStatus("error");
      setErrorMessage("没有找到非空的 Markdown 或文本文件。");
      return;
    }
    setGenerateStatus("idle");
    setErrorMessage(null);
    const nextEntries = files.map((file) => ({
      id: String(++uploadSequence.current),
      file,
      filename:
        typeof (file as File & { webkitRelativePath?: string }).webkitRelativePath === "string" &&
        (file as File & { webkitRelativePath?: string }).webkitRelativePath
          ? (file as File & { webkitRelativePath?: string }).webkitRelativePath
          : file.name,
      selected: !directory
    }));

    setUploads((previousUploads) => [...previousUploads, ...nextEntries]);
  };

  const toggleUploadSelection = (uploadId: string) => {
    setUploads((previousUploads) =>
      previousUploads.map((upload) =>
        upload.id === uploadId ? { ...upload, selected: !upload.selected } : upload
      )
    );
  };

  const toggleFolderSelection = (folder: string) => {
    setFolderSelectionChanged(true);
    setSelectedFolders((previousFolders) =>
      previousFolders.includes(folder)
        ? previousFolders.filter((candidate) => candidate !== folder)
        : [...previousFolders, folder]
    );
  };

  const uploadSelectedNotes = async () => {
    const uploadedIds: string[] = [];

    for (const upload of selectedUploads) {
      const content = upload.draft ?? await readFileAsText(upload.file);
      const payload = await api.uploadNote({
        filename: upload.filename,
        content,
        contentType: upload.file.type || "text/markdown"
      });

      if (!payload.upload?.id) {
        throw new ApiError(500, payload, `上传 ${upload.filename} 失败。`);
      }

      uploadedIds.push(payload.upload.id);
    }

    return uploadedIds;
  };

  const [revisions,setRevisions] = useState<Awaited<ReturnType<typeof api.revisions>>>([]);
  const [revisionStatus,setRevisionStatus] = useState("");
  const queueGeneration = async (revision?:string) => {
    setGenerateStatus("submitting");
    setJobId(null);
    setEpisodes([]);
    setErrorMessage(null);

    try {
      const uploadIds = !revision && selectedUploads.length > 0 ? await uploadSelectedNotes() : [];

      const payload = await api.queueGeneration({
        mode: "interactive",
        consent: settings?.ttsProvider ?? "edge",
        ...(revision ? {revision} : uploadIds.length ? { uploadIds } : folderSelectionChanged ? { folders: selectedFolders } : {}),
        voice: selectedVoice, direction
      });
      if (revision) setRevisions(items=>items.filter(i=>i.digest!==revision));
      setEpisodes(payload.episodes ?? []);
      if (payload.status === "queued" && uploadIds.length) {
        const submitted = new Set(selectedUploads.map((item) => item.id));
        setUploads((items) => items.map((item) =>
          submitted.has(item.id) ? { ...item, selected: false } : item));
      }
      setGenerateStatus(payload.status === "queued" ? "queued" : "error");
      setJobId(payload.jobId ?? null);

      if (payload.status !== "queued") {
        setErrorMessage("接口返回了未预期的生成状态。");
      }
    } catch (error) {
      if (isAuthError(error)) {
        reportAuthError();
        settingsLoadedRef.current = false;
        setSessionStatus("signed-out");
        setSessionMessage("登录状态已过期，请重新登录。");
      }

      setGenerateStatus("error");
      setErrorMessage(error instanceof Error ? error.message : "加入生成队列失败。");
    }
  };

  return (
    <div className="page page--generate">
      <div className="page__heading page__heading--editorial">
        <p className="page__kicker">Generate</p>
        <h2>生成新节目</h2>
        <p>选好笔记和声音，录制下一期电台。</p>
      </div>

      <div className="composer-card composer-card--stacked">
        <div>
          <span className="composer-card__label">本次来源</span>
          <strong>{uploads.length ? "上传笔记" : "笔记库自动选文"}</strong>
        </div>
        <div>
          <span className="composer-card__label">播报形式</span>
          <strong>一篇笔记生成一期单人播报</strong>
        </div>
        {!isAuthenticatedNow && <div className="session-card">
          <label className="session-card__label" htmlFor="session-password">
            登录密码
          </label>
          <div className="session-card__controls">
            <input
              id="session-password"
              type="password"
              value={sessionPassword}
              onChange={(event) => setSessionPassword(event.target.value)}
              placeholder="输入电台密码"
              autoComplete="current-password"
            />
            <button
              type="button"
              className="session-card__button"
              onClick={() => void signInLocally()}
              disabled={sessionStatus === "signing-in" || sessionPassword.length === 0}
            >
              {sessionStatus === "signing-in" ? "登录中..." : "登录"}
            </button>
          </div>
        </div>}
          {sessionMessage ? (
            <div className="generate-status session-card__status" aria-live="polite">
              <strong>{sessionStatus === "ready" ? "登录成功" : "登录失败"}</strong>
              <span>{sessionMessage}</span>
            </div>
          ) : null}

        {isAuthenticatedNow ? (
          <div className="generate-workbench">
            <section className="generate-workbench__panel generate-workbench__section">
              <div className="generate-workbench__heading">
                <h3>选择内容</h3>
                <p>支持 Markdown 和纯文本。导入文件夹后，可以逐篇勾选。</p>
              </div>
              <div className="upload-actions">
                <label className="upload-actions__field">
                  <span>选择笔记文件</span>
                  <input
                    type="file"
                    aria-label="选择笔记文件"
                    accept=".md,.markdown,.txt,text/plain,text/markdown"
                    multiple
                    onChange={(event) => { mergeUploads(event.target.files); event.target.value = ""; }}
                  />
                </label>
                <label className="upload-actions__field">
                  <span>导入笔记文件夹</span>
                  <input
                    ref={directoryInputRef}
                    type="file"
                    aria-label="导入笔记文件夹"
                    accept=".md,.markdown,.txt,text/plain,text/markdown"
                    multiple
                    onChange={(event) => { mergeUploads(event.target.files, true); event.target.value = ""; }}
                  />
                </label>
              </div>

              {uploads.length > 0 ? (
                <div className="upload-list" aria-label="已选笔记">
                  <button type="button" className="library-link" onClick={() => setUploads([])}>
                    清空列表，改用笔记库
                  </button>
                  {uploads.map((upload) => (
                    <div key={upload.id}><label className="upload-list__item">
                      <input
                        type="checkbox"
                        checked={upload.selected} disabled={isSubmittingGeneration}
                        onChange={() => toggleUploadSelection(upload.id)}
                      />
                      <span>{`使用 ${upload.filename}`}</span>
                    </label>
                    {upload.selected&&<UploadDraft upload={upload} disabled={isSubmittingGeneration}
                      update={draft=>setUploads(items=>items.map(item=>item.id===upload.id?{...item,draft}:item))}/>}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="generate-hint">还没有选中任何上传笔记。</p>
              )}
            </section>

            {uploads.length ? (
              <p className="generate-hint" role="status">
                {selectedUploads.length ? `已选 ${selectedUploads.length} 篇，将分别生成 ${selectedUploads.length} 期。不会读取笔记库。` : "请勾选要播报的笔记。"}
              </p>
            ) : (
            <section className="generate-workbench__panel generate-workbench__section">
              <div className="generate-workbench__heading">
                <h3>确认范围</h3>
                <p>仅对本次生效，不会改变定时节目的选文目录。</p>
              </div>

              {settings?.availableFolders.length ? (
                <div className="folder-scope">
                  {settings.availableFolders.map((folder) => (
                    <label key={folder} className="folder-scope__item">
                      <input
                        type="checkbox"
                        aria-label={`目录范围：${folder}`}
                        checked={selectedFolders.includes(folder)}
                        onChange={() => toggleFolderSelection(folder)}
                      />
                      <span>{`目录范围：${folder}`}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="generate-hint">暂时还没有可选目录，请先到设置页确认默认目录。</p>
              )}

              <div className="generate-workbench__meta">
                <span>自动选一篇未用过的笔记，去空白至少 600 字，#radio 优先且不限字数。</span>
                {!selectedFolders.length && <span>请至少选择一个目录。</span>}
              </div>
            </section>
            )}

              <section className="generate-workbench__panel generate-workbench__section">
                <div className="generate-workbench__heading">
                  <h3>声音导演</h3>
                </div>
                <label className="generate-voice-select" htmlFor="generation-voice">
                  <span>本次音源</span>
                  <select
                    id="generation-voice"
                    aria-label="本次音源"
                    value={selectedVoice}
                    onChange={(event) => setSelectedVoice(event.target.value)}
                  >
                    {settings?.availableVoices.map((voice) => (
                      <option key={voice.id} value={voice.id}>
                        {voice.label} - {voice.styleHint}
                      </option>
                    ))}
                  </select>
                </label>
                {settings && <VoiceDirector voice={selectedVoice} voices={settings.availableVoices}
                  onVoice={setSelectedVoice} provider={settings.ttsProvider??"edge"}
                  value={direction} onChange={setDirection} disabled={isSubmittingGeneration} />}
              </section>
          </div>
        ) : null}

        {isAuthenticatedNow && settings && <>
          {!uploads.length && settings.eligibleFolders.length>0 && <section className="scope-editor">
            <button type="button" className="library-link" onClick={async()=>{
              setRevisionStatus("核对中…");
              try {const items=await api.revisions(); setRevisions(items); setRevisionStatus(items.length?"仅在确认后重新生成。":"没有待确认的新版。");}
              catch {setRevisionStatus("检查失败，请重试。");}
            }}>检查长期授权目录中的新版笔记</button>
            <small>{revisionStatus}</small>
            {revisions.map(item=><button key={item.filename} type="button" disabled={isSubmittingGeneration}
              className="library-link" onClick={()=>void queueGeneration(item.digest)}>生成新版 · {item.filename}</button>)}
          </section>}
          <p className="tts-note">点击生成即同意将本次播报稿发送给 {usesDeepSeek?"DeepSeek":"Edge TTS"} 合成语音。
          {settings.editor?.enabled && settings.editor.configured ? "已授权的素材会先交给 "+settings.editor.provider+" / "+settings.editor.model+" 编辑，失败则朗读原文。" : "当前为原文朗读。"}</p>
        </>}
        <button
          type="button"
          className="action-pill"
          onClick={() => void queueGeneration()}
          disabled={!isAuthenticatedNow || !settings || isSubmittingGeneration ||
            (uploads.length ? !selectedUploads.length || selectedUploads.some(u=>u.draft!==undefined&&!u.draft.trim()) : !selectedFolders.length)}
        >
          {isSubmittingGeneration ? "排队中..." : "加入生成队列"}
        </button>
      </div>

      {generateStatus !== "idle" ? (
        <div className="generate-status" aria-live="polite">
          <strong>
            状态：
            {generateStatus === "queued" ? "已排队" : generateStatus === "submitting" ? "提交中" : "失败"}
          </strong>
          {episodes.length ? (
            <div>
              <p>已加入队列，共 {episodes.length} 期。<a href="#library">去节目库查看</a></p>
              <ol>{episodes.map((episode) => <li key={episode.jobId}>{episode.title}</li>)}</ol>
            </div>
          ) : jobId ? <span>任务 ID：{jobId}</span> : null}
          {errorMessage ? <span>{errorMessage}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
