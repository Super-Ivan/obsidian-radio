export type AppConfigInput = {
  vaultRoot: string;
  eligibleFolders: string[];
};

export type AppConfig = {
  vaultRoot: string;
  eligibleFolders: string[];
};

export const defaultEligibleFolders = [
  "【1】人性&社会&政治&商业",
  "【0】Inbox/卡兹克风格写作待分类",
  "【5】AI&数学/AI投资观察",
  "【5】AI&数学/AI&AI agent应用"
] as const;

const normalizeFolder = (value: string) => {
  const trimmed = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
};

export const createAppConfig = (input: AppConfigInput): AppConfig => ({
  vaultRoot: input.vaultRoot,
  eligibleFolders: [...new Set(input.eligibleFolders.map(normalizeFolder))]
});
