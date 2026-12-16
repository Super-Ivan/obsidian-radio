import { useState, type FormEvent } from "react";

import { ApiError } from "../lib/api";
import { useAuth } from "../lib/auth-context";

type LoginCardProps = {
  title?: string;
  description?: string;
  submitLabel?: string;
  passwordLabel?: string;
  passwordAriaLabel?: string;
  submitAriaLabel?: string;
  onSignedIn?: () => void;
};

/**
 * Inline login card. Replaces the old `window.prompt` password box: the native
 * prompt blocks the page, cannot show errors, and on iOS Safari looks broken.
 */
export function LoginCard({
  title = "需要登录",
  description = "这台电台是私人的，输入一次密码即可继续。",
  submitLabel = "登录",
  passwordLabel = "登录密码",
  passwordAriaLabel,
  submitAriaLabel,
  onSignedIn
}: LoginCardProps) {
  const offline=document.documentElement.dataset.radio==="offline";
  const [remember,setRemember]=useState(true);
  const { signIn } = useAuth();
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<"idle" | "signing-in" | "error">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const inputId = `login-password-${passwordLabel === "登录密码" ? "default" : "alt"}`;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();

    if (password.length === 0 || status === "signing-in") {
      return;
    }

    setStatus("signing-in");
    setMessage(null);

    try {
      await signIn(password,offline?remember:undefined);
      setStatus("idle");
      setPassword("");
      onSignedIn?.();
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof ApiError ? error.message : "登录失败，请稍后再试。");
    }
  };

  return (
    <form className="login-card" onSubmit={handleSubmit}>
      <div className="login-card__copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </div>
      <label className="login-card__field" htmlFor={inputId}>
        <span>{passwordLabel}</span>
        <input
          id={inputId}
          aria-label={passwordAriaLabel}
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="输入电台密码"
        />
      </label>
      {offline&&<label style={{display:"flex",alignItems:"center",gap:10,color:"#edf6f7",cursor:"pointer"}}>
        <input type="checkbox" style={{width:20,height:20,accentColor:"#f0b879"}} checked={remember} onChange={e=>setRemember(e.target.checked)}/>
        记住此浏览器 90 天
      </label>}
      <button
        type="submit"
        className="action-pill"
        aria-label={submitAriaLabel}
        disabled={status === "signing-in" || password.length === 0}
      >
        {status === "signing-in" ? "登录中..." : submitLabel}
      </button>
      {message ? (
        <p className="login-card__error" role="alert">
          {message}
        </p>
      ) : null}
    </form>
  );
}
