import { createHmac, timingSafeEqual } from "node:crypto";

export type SessionConfig = {
  cookieName: string;
  password: string;
  secret: string;
};

const textEncoder = new TextEncoder();

export const signSession = (password: string, secret: string) =>
  createHmac("sha256", secret).update(password).digest("hex");

export const createSessionValue = (config: SessionConfig) =>
  signSession(config.password, config.secret);

export const createSessionCookie = (config: SessionConfig) =>
  `${config.cookieName}=${createSessionValue(config)}; Path=/; HttpOnly; SameSite=Lax`;

export const parseCookies = (header?: string) => {
  if (!header) {
    return {};
  }

  return header
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce<Record<string, string>>((cookies, entry) => {
      const separatorIndex = entry.indexOf("=");

      if (separatorIndex <= 0) {
        return cookies;
      }

      const key = entry.slice(0, separatorIndex).trim();
      const value = entry.slice(separatorIndex + 1).trim();
      cookies[key] = value;
      return cookies;
    }, {});
};

export const hasValidSession = (header: string | undefined, config: SessionConfig) => {
  const candidate = parseCookies(header)[config.cookieName];
  const expected = createSessionValue(config);

  if (!candidate || candidate.length !== expected.length) {
    return false;
  }

  return timingSafeEqual(textEncoder.encode(candidate), textEncoder.encode(expected));
};
