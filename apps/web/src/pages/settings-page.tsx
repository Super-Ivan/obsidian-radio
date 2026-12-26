import { Production } from "./production";
import { useCallback, useEffect, useMemo, useState } from "react";

import { api, ApiError, isAuthError, type SettingsResponse } from "../lib/api";
import { useAuth } from "../lib/auth-context";

type SaveStatus = "idle" | "saving" | "saved" | "error";

const settingsLoadFailureMessage = "设置读取失败，请刷新页面后再保存声音。";
const expiredSessionMessage = "登录状态已过期，请重新登录后再试听或保存。";

const fallbackSettings: SettingsResponse = {
  availableFolders: [],
  availableVoices: [],
  eligibleFolders: [],
  preferUnheardNotes: true,
  defaultMode: "daily",
  defaultVoice: "zh-CN-YunyangNeural"
};

function buildSettings(payload: Partial<SettingsResponse> | null | undefined): SettingsResponse {
  return {
    availableFolders:
      payload?.availableFolders ?? payload?.eligibleFolders ?? fallbackSettings.availableFolders,
    availableVoices: payload?.availableVoices ?? fallbackSettings.availableVoices,
    eligibleFolders: payload?.eligibleFolders ?? fallbackSettings.eligibleFolders,
    preferUnheardNotes: payload?.preferUnheardNotes ?? fallbackSettings.preferUnheardNotes,
    defaultMode: payload?.defaultMode === "interactive" ? "interactive" : "daily",
    defaultVoice: payload?.defaultVoice ?? fallbackSettings.defaultVoice,
    editor: payload?.editor,
    ttsProvider: payload?.ttsProvider
  };
}

export function SettingsPage() {
  const { isAuthenticated, signIn, reportAuthError } = useAuth();
  const [settings, setSettings] = useState<SettingsResponse>(fallbackSettings);
  const [draftFolders, setDraftFolders] = useState<string[]>([]);
  const [scopeStatus, setScopeStatus] = useState("");
  const [draftVoice, setDraftVoice] = useState(fallbackSettings.defaultVoice);
  const [didLoadServerSettings, setDidLoadServerSettings] = useState(false);
  const [settingsPassword, setSettingsPassword] = useState("");
  const [sessionStatus, setSessionStatus] = useState<"signed-out" | "signing-in" | "ready" | "error">(
    "signed-out"
  );
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
  const [previewLabel, setPreviewLabel] = useState("");
  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewingVoiceId, setPreviewingVoiceId] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [saveMessage, setSaveMessage] = useState<string | null>(null);

  const usesDeepSeek = settings.ttsProvider === "deepseek";

  const loadSettings = useCallback(async () => {
    try {
      const payload = await api.getSettings();
      const nextSettings = buildSettings(payload);
      setSettings(nextSettings);
      setDraftFolders(nextSettings.eligibleFolders);
      setDraftVoice(nextSettings.defaultVoice);
      setDidLoadServerSettings(true);
      setSaveMessage(null);
      return true;
    } catch (error) {
      if (isAuthError(error)) {
        reportAuthError();
      }

      setDidLoadServerSettings(false);
      setSaveStatus("error");
      setSaveMessage(
        isAuthError(error)
          ? expiredSessionMessage
          : settingsLoadFailureMessage
      );
      return false;
    }
  }, [reportAuthError]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const selectedVoice = useMemo(
    () => settings.availableVoices.find((voice) => voice.id === draftVoice) ?? null,
    [draftVoice, settings.availableVoices]
  );

  const signInLocally = async () => {
    setSessionStatus("signing-in");
    setSessionMessage(null);
    setPreviewError(null);
    setSaveMessage(null);

    try {
      await signIn(settingsPassword);
      setSessionStatus("ready");
      setSessionMessage("已登录，现在可以试听并保存语音设置。");

      if (!didLoadServerSettings) {
        // One retry so a 401-expired page recovers without a manual refresh.
        await loadSettings();
      }
    } catch (error) {
      setSessionStatus("error");
      setSessionMessage(error instanceof ApiError ? error.message : "登录失败。");
    }
  };

  const previewVoice = async (voiceId: string) => {
    setPreviewingVoiceId(voiceId);
    setPreviewError(null);
    setPreviewAudioUrl(null);
    setSaveMessage(null);

    try {
      const payload = await api.voicePreview(voiceId);

      if (!payload.audioUrl) {
        throw new ApiError(500, payload, payload.message ?? "试听失败。");
      }

      setPreviewLabel(settings.availableVoices.find((voice) => voice.id === voiceId)?.label ?? "");
      setPreviewAudioUrl(payload.audioUrl);
      if (payload.fallback) setPreviewError(payload.fallback);
    } catch (error) {
      if (isAuthError(error)) {
        reportAuthError();
        setPreviewError(expiredSessionMessage);
        setSaveStatus("error");
        setSaveMessage(expiredSessionMessage);
        return;
      }

      setPreviewError(error instanceof Error ? error.message : "试听失败。");
    } finally {
      setPreviewingVoiceId(null);
    }
  };

  const saveVoiceSettings = async () => {
    setSaveStatus("saving");
    setSaveMessage(null);
    setPreviewError(null);

    if (!didLoadServerSettings) {
      setSaveStatus("error");
      setSaveMessage(settingsLoadFailureMessage);
      return;
    }

    try {
      const payload = await api.saveSettings({
        defaultVoice: draftVoice
      });

      const nextSettings = buildSettings(payload);
      setSettings(nextSettings);
      setDraftVoice(nextSettings.defaultVoice);
      setDidLoadServerSettings(true);
      setSaveStatus("saved");
      setSaveMessage("默认声音已保存。");
    } catch (error) {
      if (isAuthError(error)) {
        reportAuthError();
        setSaveStatus("error");
        setSaveMessage(expiredSessionMessage);
        return;
      }

      setSaveStatus("error");
      setSaveMessage(error instanceof Error ? error.message : "保存语音设置失败。");
    }
  };

  const saveScope = async () => {
    setSaveStatus("saving");
    setScopeStatus("");
    try {
      const saved = buildSettings(await api.saveSettings({ eligibleFolders: draftFolders }));
      setSettings(saved);
      setDraftFolders(saved.eligibleFolders);
      setScopeStatus("已保存，从下次选文起生效。");
      setSaveStatus("saved");
    } catch (error) {
      if (isAuthError(error)) reportAuthError();
      setScopeStatus(error instanceof Error ? error.message : "保存失败，请重试。");
      setSaveStatus("error");
    }
  };

  const canEditVoice = isAuthenticated && (sessionStatus === "ready" || (usesDeepSeek && didLoadServerSettings));

  return (
    <div className="page page--settings">
      <div className="page__heading page__heading--editorial">
        <p className="page__kicker">Settings</p>
        <h2>电台编务设置</h2>
        <p>试听不同的声音，选一个陪你读笔记。</p>
      </div>

      <section className="settings-voices" aria-label="voice settings">
        <div className="settings-voices__header">
          <div>
            <h3>电台声音</h3>
            <p>新节目使用的中文播报声音。</p>
          </div>
          {selectedVoice && !usesDeepSeek ? (
            <div className="settings-voices__summary">
              <span>当前选择</span>
              <strong>{selectedVoice.label}</strong>
              <small>{selectedVoice.styleHint}</small>
            </div>
          ) : null}
        </div>

        {usesDeepSeek && (
          <div className="voice-script">
            <strong>DeepSeek · 同稿试听</strong>
            <p>早上好，欢迎收听黑曜石电台。你有没有过这样的经历？走了无数次的路，今天，忽然听见了鸟叫。停一下，听听看。原来，生活里最动人的细节，一直都在。好，戴上耳机，咱们出发！</p>
            <small>首次合成只发送这段短稿。再次试听会使用已生成的音频。</small>
          </div>
        )}
            {settings.availableVoices.length > 0 ? (
              <div className="voice-option-list">
                {settings.availableVoices.map((voice) => (
                  <label key={voice.id} className="voice-option">
                    <input
                      type="radio"
                      name="defaultVoice"
                      aria-label={voice.label}
                      checked={draftVoice === voice.id}
                      onChange={() => setDraftVoice(voice.id)}
                    />
                    <div className="voice-option__body">
                      <div className="voice-option__title">
                        <strong>{voice.label}</strong>
                        <span>
                          {voice.gender === "female"
                            ? "女声"
                            : voice.gender === "male"
                              ? "男声"
                              : "语音"}
                        </span>
                      </div>
                      <p>{voice.styleHint}</p>
                    </div>
                    <button
                      type="button"
                      className="voice-option__preview"
                      aria-label={`preview ${voice.label}`}
                      onClick={() => void previewVoice(voice.id)}
                      disabled={!canEditVoice || previewingVoiceId !== null}
                    >
                      {previewingVoiceId === voice.id ? "试听中..." : `试听 ${voice.label}`}
                    </button>
                  </label>
                ))}
              </div>
            ) : (
              <p className="settings-voices__empty">当前还没有可用的中文声音目录。</p>
            )}

            <div className="settings-voices__actions">
              <button
                type="button"
                className="action-pill"
                aria-label="save default voice"
                onClick={() => void saveVoiceSettings()}
                disabled={!canEditVoice || saveStatus === "saving"}
              >
                {saveStatus === "saving" ? "保存中..." : "保存声音设置"}
              </button>
              {saveMessage ? (
                <span className="settings-voices__feedback" aria-live="polite">
                  {saveMessage}
                </span>
              ) : null}
            </div>

            {previewAudioUrl ? (
              <div className="settings-voices__preview" aria-live="polite">
                <strong>试听音频</strong>
                <span>{usesDeepSeek ? previewLabel : previewAudioUrl.split("/").pop()}</span>
                <audio key={previewAudioUrl} controls autoPlay={usesDeepSeek} src={previewAudioUrl}
                  onPlay={(event) => {
                    for (const audio of document.querySelectorAll("audio")) {
                      if (audio !== event.currentTarget && !audio.paused) audio.pause();
                    }
                  }} />
              </div>
            ) : null}
            {previewError ? (
              <div className="settings-voices__feedback" aria-live="polite">
                {previewError}
              </div>
            ) : null}
      </section>

      <dl className="settings-list">
        <div>
          <dt>播出节奏</dt>
          <dd>由服务端定时触发，候选用完后暂停</dd>
        </div>
        <div>
          <dt>音源</dt>
          <dd>{usesDeepSeek ? "DeepSeek TTS" : "Edge TTS"}</dd>
        </div>
        <div>
          <dt>优先标签</dt>
          <dd>#radio</dd>
        </div>
      </dl>

      {didLoadServerSettings && (
        <section className="scope-editor">
          <h3>定时节目选文目录</h3>
          <p>同时用作手动生成的默认范围。普通笔记至少 600 字，#radio 优先且不限字数。另需授权定时合成，耗尽后暂停，不会回到已取消的目录。</p>
          {!settings.eligibleFolders.length && <p role="status">当前没有可用的授权目录，自动选文已暂停。</p>}
          {Array.from(new Set([...settings.availableFolders, ...settings.eligibleFolders])).map((folder) => (
            <label key={folder}>
              <input type="checkbox" checked={draftFolders.includes(folder)} disabled={saveStatus === "saving"}
                onChange={() => {
                  setScopeStatus("");
                  setDraftFolders((items) => items.includes(folder)
                    ? items.filter((item) => item !== folder) : [...items, folder]);
                }} />
              <span>{folder}</span>
            </label>
          ))}
          <button type="button" className="action-pill" onClick={saveScope}
            disabled={!isAuthenticated || !draftFolders.length || saveStatus === "saving"}>
            保存选文目录
          </button>
          {!draftFolders.length && <small>请选择至少一个目录再保存，当前设置尚未改变。</small>}
          {scopeStatus && <span role="status">{scopeStatus}</span>}
        </section>
      )}

      {isAuthenticated && didLoadServerSettings && settings.editor &&
        <Production key={JSON.stringify(settings.eligibleFolders)} settings={{...settings,editor:settings.editor}}/>}

      {!(usesDeepSeek && canEditVoice) && <section className="settings-session" aria-label="settings session">
        <label className="settings-session__field" htmlFor="settings-password">
          <span>电台密码</span>
          <input
            id="settings-password"
            aria-label="settings password"
            type="password"
            value={settingsPassword}
            onChange={(event) => setSettingsPassword(event.target.value)}
            placeholder="输入电台密码"
            autoComplete="current-password"
          />
        </label>
        <button
          type="button"
          className="settings-session__button"
          aria-label="settings sign in"
          onClick={() => void signInLocally()}
          disabled={sessionStatus === "signing-in" || settingsPassword.length === 0}
        >
          {sessionStatus === "signing-in" ? "登录中..." : "登录"}
        </button>
        {sessionMessage ? (
          <div className="generate-status" aria-live="polite">
            <strong>{sessionStatus === "ready" ? "登录成功" : "登录失败"}</strong>
            <span>{sessionMessage}</span>
          </div>
        ) : null}
      </section>}
    </div>
  );
}
