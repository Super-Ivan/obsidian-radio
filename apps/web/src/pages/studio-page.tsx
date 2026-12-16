import { useEffect, useState } from "react";

type SessionStatus = "signed-out" | "signing-in" | "ready" | "error";
type StudioStatus = "idle" | "loading" | "submitting" | "ready" | "error";

type StudioSnapshot = {
  sourceItem: {
    id: string;
    sourceType: string;
    title: string;
    rawContent: string;
    contentType: string;
  };
  materialDraft: {
    id: string;
    status: string;
    blocks: Array<{
      id: string;
      type: string;
      text: string;
      strategy: string;
    }>;
  };
  scriptDraft: {
    id: string;
    scriptType: string;
    fullScript: string;
    segments: Array<{
      id: string;
      speaker: string;
      text: string;
      strategy: string;
    }>;
  };
  audioRendition: {
    id: string;
    provider: string;
    voiceId: string;
    status: string;
    audioUrl: string | null;
  };
};

type StudioResponse = {
  snapshot: StudioSnapshot | null;
  message?: string;
};

const defaultRawContent =
  "总结：资本正在向确定性场景集中。\n\n| 方向 | 变化 |\n| --- | --- |\n| 基础模型 | 单笔金额变大 |\n| 应用层 | 更靠近收入 |";

export function StudioPage() {
  const [password, setPassword] = useState("");
  const [sessionStatus, setSessionStatus] = useState<SessionStatus>("signed-out");
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);
  const [title, setTitle] = useState("AI 投资观察");
  const [rawContent, setRawContent] = useState(defaultRawContent);
  const [status, setStatus] = useState<StudioStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<StudioSnapshot | null>(null);

  useEffect(() => {
    let isActive = true;

    const loadLatestSnapshot = async () => {
      setStatus("loading");

      try {
        const response = await fetch("/v2/studio/latest", {
          credentials: "include"
        });
        const payload = (await response.json()) as StudioResponse;

        if (!isActive) {
          return;
        }

        setSnapshot(payload.snapshot ?? null);
        setStatus(payload.snapshot ? "ready" : "idle");
      } catch {
        if (!isActive) {
          return;
        }

        setStatus("idle");
      }
    };

    void loadLatestSnapshot();

    return () => {
      isActive = false;
    };
  }, []);

  const signIn = async () => {
    setSessionStatus("signing-in");
    setSessionMessage(null);

    try {
      const response = await fetch("/auth/login", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ password })
      });
      const payload =
        response.status === 204 ? null : ((await response.json()) as { message?: string });

      if (!response.ok) {
        throw new Error(payload?.message ?? "登录失败。");
      }

      setSessionStatus("ready");
      setSessionMessage("Studio 已解锁。");
    } catch (error) {
      setSessionStatus("error");
      setSessionMessage(error instanceof Error ? error.message : "登录失败。");
    }
  };

  const createDraft = async () => {
    setStatus("submitting");
    setMessage(null);

    try {
      const response = await fetch("/v2/studio/from-text", {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          title,
          rawContent
        })
      });
      const payload = (await response.json()) as StudioResponse;

      if (!response.ok) {
        throw new Error(payload.message ?? "生成 v2 草稿失败。");
      }

      setSnapshot(payload.snapshot);
      setStatus("ready");
      setMessage("v2 草稿已生成。");
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "生成 v2 草稿失败。");
    }
  };

  return (
    <div className="page page--studio">
      <div className="page__heading page__heading--editorial">
        <p className="page__kicker">Studio</p>
        <h2>v2 Studio</h2>
        <p>把内容拆成原始材料、素材稿、播客脚本和音频版本四层。</p>
      </div>

      <section className="studio-console" aria-label="v2 studio composer">
        <div className="studio-console__login">
          <label>
            <span>Studio 登录密码</span>
            <input
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              type="password"
              autoComplete="current-password"
            />
          </label>
          <button type="button" onClick={signIn} disabled={sessionStatus === "signing-in"}>
            {sessionStatus === "signing-in" ? "登录中" : "进入 Studio"}
          </button>
          {sessionMessage ? <p>{sessionMessage}</p> : null}
        </div>

        <div className="studio-console__editor">
          <label>
            <span>节目标题</span>
            <input value={title} onChange={(event) => setTitle(event.target.value)} />
          </label>
          <label>
            <span>原始文字</span>
            <textarea
              value={rawContent}
              rows={8}
              onChange={(event) => setRawContent(event.target.value)}
            />
          </label>
          <button
            type="button"
            onClick={createDraft}
            disabled={sessionStatus !== "ready" || status === "submitting"}
          >
            {status === "submitting" ? "生成中" : "生成 v2 草稿"}
          </button>
          {message ? <p>{message}</p> : null}
        </div>
      </section>

      {snapshot ? (
        <section className="studio-layers" aria-label="v2 studio layers">
          <article className="studio-layer">
            <p className="studio-layer__label">SourceItem</p>
            <h3>原始材料</h3>
            <dl>
              <dt>来源</dt>
              <dd>{snapshot.sourceItem.sourceType}</dd>
              <dt>标题</dt>
              <dd>{snapshot.sourceItem.title}</dd>
            </dl>
            <pre>{snapshot.sourceItem.rawContent}</pre>
          </article>

          <article className="studio-layer">
            <p className="studio-layer__label">MaterialDraft</p>
            <h3>素材稿</h3>
            <dl>
              <dt>状态</dt>
              <dd>{snapshot.materialDraft.status}</dd>
              <dt>块数</dt>
              <dd>{snapshot.materialDraft.blocks.length}</dd>
            </dl>
            <ul>
              {snapshot.materialDraft.blocks.slice(0, 6).map((block) => (
                <li key={block.id}>
                  <strong>{block.type}</strong>
                  <span>{block.strategy}</span>
                  <p>{block.text}</p>
                </li>
              ))}
            </ul>
          </article>

          <article className="studio-layer studio-layer--wide">
            <p className="studio-layer__label">ScriptDraft</p>
            <h3>播客脚本</h3>
            <dl>
              <dt>形态</dt>
              <dd>{snapshot.scriptDraft.scriptType}</dd>
              <dt>段落</dt>
              <dd>{snapshot.scriptDraft.segments.length}</dd>
            </dl>
            <pre>{snapshot.scriptDraft.fullScript}</pre>
          </article>

          <article className="studio-layer">
            <p className="studio-layer__label">AudioRendition</p>
            <h3>音频版本</h3>
            <dl>
              <dt>Provider</dt>
              <dd>{snapshot.audioRendition.provider}</dd>
              <dt>Voice</dt>
              <dd>{snapshot.audioRendition.voiceId}</dd>
              <dt>Status</dt>
              <dd>{snapshot.audioRendition.status}</dd>
            </dl>
            <p>
              {snapshot.audioRendition.provider} / {snapshot.audioRendition.voiceId} /{" "}
              {snapshot.audioRendition.status}
            </p>
          </article>
        </section>
      ) : null}
    </div>
  );
}
