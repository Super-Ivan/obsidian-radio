import type { ProgramRecord } from "../program";

export type ApiMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export type AvailableVoice = {
  id: string;
  label: string;
  gender: "male" | "female" | "unknown";
  styleHint: string;
};

export type TtsProvider = "deepseek" | "edge";

export type Editor = {
  provider:string; model:string; models:Record<string,string[]>; enabled:boolean; configured:boolean;
  stored:boolean; voiceFolders:string[]; editFolders:string[]; editUploads:boolean; editRss:boolean;
};
export type Feed = {total?:number;url:string; title:string; updated:string; failed?:boolean;
  stories:{bridge?:string;id:string; title:string; text:string; summary:boolean; date:string; link:string; author:string}[]};
export type SettingsResponse = {
  editor?: Editor;
  availableFolders: string[];
  availableVoices: AvailableVoice[];
  eligibleFolders: string[];
  preferUnheardNotes: boolean;
  defaultMode: "daily" | "interactive";
  defaultVoice: string;
  ttsProvider?: TtsProvider;
};

export type GenerateRequest = {
  direction?: "story" | "brief" | "calm";
  consent?: string;
  revision?: string;
  storyId?: string;
  deliveryId?:string;
  mode: "interactive" | "daily";
  folders?: string[];
  uploadIds?: string[];
  voice?: string;
};

export type GenerateResponse = {
  episodes?: { jobId: string; programId: string; title: string; status: string }[];
  jobId: string;
  programId?: string;
  status: "queued" | string;
};

export type UploadResponse = {
  upload: {
    id: string;
    filename: string;
  };
};

export type SessionResponse = {
  authenticated: true;
};

export const DEFAULT_AUTH_ERROR_MESSAGE = "登录状态已过期，请重新登录。";

function extractMessage(body: unknown): string | null {
  if (!body || typeof body !== "object") {
    return null;
  }

  const record = body as Record<string, unknown>;

  if (typeof record.message === "string" && record.message.trim().length > 0) {
    return record.message;
  }

  if (typeof record.error === "string" && record.error.trim().length > 0) {
    return record.error;
  }

  return null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(status: number, body: unknown, message?: string) {
    super(message ?? extractMessage(body) ?? `请求失败（${status}）`);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export class AuthError extends ApiError {
  constructor(body: unknown, message: string = DEFAULT_AUTH_ERROR_MESSAGE) {
    super(401, body, message);
    this.name = "AuthError";
  }
}

export function isAuthError(error: unknown): error is AuthError {
  return error instanceof AuthError;
}

async function readBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return null;
  }

  const text = await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

type RequestOptions = {
  method?: ApiMethod;
  body?: unknown;
  signal?: AbortSignal;
  /** 401 on this endpoint means "wrong password", not "session expired". */
  authFailureIsCredentialError?: boolean;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const init: RequestInit = { credentials: "include" };

  if (method !== "GET") {
    init.method = method;
  }

  if (options.body !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(options.body);
  }

  if (options.signal) {
    init.signal = options.signal;
  }

  const response = await fetch(path, init);
  const payload = await readBody(response);

  if (!response.ok) {
    if (response.status === 401 && !options.authFailureIsCredentialError) {
      throw new AuthError(payload);
    }

    if (response.status === 401) {
      throw new ApiError(401, payload, extractMessage(payload) ?? "登录失败，请检查密码。");
    }

    throw new ApiError(response.status, payload);
  }

  return payload as T;
}

export const api = {
  getSession: (signal?: AbortSignal) => request<SessionResponse>("/auth/session", { signal }),
  login: (password: string, remember?: boolean) =>
    request<null>("/auth/login", {
      method: "POST",
      body: { password, remember },
      authFailureIsCredentialError: true
    }),

  listPrograms: (signal?: AbortSignal) => request<ProgramRecord[]>("/programs?view=all&fields=summary", { signal }),
  getTranscript: (id: string, signal: AbortSignal) =>
    request<Pick<ProgramRecord, "transcript">>(`/programs/${encodeURIComponent(id)}/transcript`, { signal }),
  archiveProgram: (programId: string) =>
    request<unknown>(`/programs/${programId}/archive`, { method: "PATCH" }),
  restoreProgram: (programId: string) =>
    request<unknown>(`/programs/${programId}/restore`, { method: "PATCH" }),
  deleteProgram: (programId: string) =>
    request<null>(`/programs/${programId}`, { method: "DELETE" }),

  certificate:()=>request<{fingerprint:string}>("/settings/certificate"),
  bridge:()=>request<{devices:{source:string;name:string;paired:boolean;voice?:string;editor?:string}[];
    items:{event:string;source:string;revision:number;title:string;preview:string;extent:string;allow_voice:boolean;allow_edit:boolean;produced:boolean}[]}>("/settings/bridge"),
  changeBridge:(body:Record<string,unknown>)=>request<{pair?:string}>("/settings/bridge",{method:"POST",body}),
  saveEditor: (body:Editor & {apiKey:string; clear:boolean}) => request<Editor>("/settings/editor",{method:"PUT",body}),
  testEditor: () => request<{ok:boolean}>("/settings/editor/test",{method:"POST",body:{}}),
  revisions: () => request<{title:string;filename:string;digest:string}[]>("/generate/revisions"),
  feedDrafts: () => request<{feeds:Feed[];manual:boolean}>("/settings/rss?view=drafts"),
  previewFeed: (input:{action:"previewFile";xml:string}|{action:"refresh";url:string}) =>
    request<Feed>("/settings/rss",{method:"POST",body:input}),
  feeds: () => request<Feed[]>("/settings/rss"),
  changeFeed: (action:string,url:string) => request<Feed[]>("/settings/rss",{method:"POST",body:{action,url}}),
  getSettings: (signal?: AbortSignal) => request<Partial<SettingsResponse>>("/settings", { signal }),
  saveSettings: (payload: {
    eligibleFolders?: string[];
    preferUnheardNotes?: boolean;
    defaultMode?: "daily" | "interactive";
    defaultVoice?: string;
  }) => request<Partial<SettingsResponse>>("/settings", { method: "PUT", body: payload }),

  queueGeneration: (payload: GenerateRequest) =>
    request<GenerateResponse>("/generate", { method: "POST", body: payload }),
  uploadNote: (payload: { filename: string; content: string; contentType: string }) =>
    request<UploadResponse>("/uploads", { method: "POST", body: payload }),

  audition: (voiceId:string, consent:TtsProvider, direction?:GenerateRequest["direction"]) =>
    request<{audioUrl:string;fallback?:string}>("/media/voice-preview", {
      method:"POST", body:{sample:"director",voiceId,consent,direction}
    }),
  voicePreview: (voiceId: string) =>
    request<{ audioUrl?: string; message?: string; fallback?: string }>("/media/voice-preview", {
      method: "POST",
      body: { voiceId }
    })
};
