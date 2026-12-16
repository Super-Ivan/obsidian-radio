import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode
} from "react";

import { api, isAuthError } from "./api";

export type AuthStatus = "checking" | "authenticated" | "anonymous";

export type AuthValue = {
  status: AuthStatus;
  /** Optimistic: while the first /auth/session probe is in flight we render
   *  content instead of flashing a login form at a logged-in listener. */
  isAuthenticated: boolean;
  /** Bumped after a successful sign-in so pages can reload their data. */
  sessionVersion: number;
  signIn: (password: string, remember?: boolean) => Promise<void>;
  reportAuthError: () => void;
};

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("checking");
  const [sessionVersion, setSessionVersion] = useState(0);

  useEffect(() => {
    let isActive = true;
    const controller = new AbortController();

    void api
      .getSession(controller.signal)
      .then(() => {
        if (isActive) {
          setStatus("authenticated");
        }
      })
      .catch((error: unknown) => {
        if (!isActive) {
          return;
        }

        // A network hiccup must not lock the listener out; only an explicit 401
        // means the cookie is really gone.
        setStatus(document.documentElement.dataset.radio==="offline" || isAuthError(error) ? "anonymous" : "authenticated");
      });

    return () => {
      isActive = false;
      controller.abort();
    };
  }, []);

  const signIn = useCallback(async (password: string, remember?: boolean) => {
    await api.login(password,remember);
    setStatus("authenticated");
    setSessionVersion((version) => version + 1);
  }, []);

  const reportAuthError = useCallback(() => {
    setStatus("anonymous");
  }, []);

  const value = useMemo<AuthValue>(
    () => ({
      status,
      isAuthenticated: status !== "anonymous",
      sessionVersion,
      signIn,
      reportAuthError
    }),
    [reportAuthError, sessionVersion, signIn, status]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);

  if (!value) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }

  return value;
}
