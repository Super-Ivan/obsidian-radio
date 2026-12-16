import { describe, expect, it } from "vitest";

import { selectEditorialCandidates } from "./editorial";

describe("selectEditorialCandidates", () => {
  it("prefers #radio notes inside approved folders and de-prioritizes recent repeats", () => {
    const result = selectEditorialCandidates({
      approvedFolders: ["【1】人性&社会&政治&商业", "【5】AI&数学/AI投资观察"],
      notes: [
        {
          id: "recent-radio",
          title: "最近播过",
          sourcePath: "【1】人性&社会&政治&商业/最近播过.md",
          tags: ["#radio"],
          plainText: "内容 A",
          estimatedListenMinutes: 11,
          lastAiredAt: "2026-05-24T00:00:00.000Z",
          updatedAt: "2026-05-24T00:00:00.000Z"
        },
        {
          id: "fresh-radio",
          title: "新高价值笔记",
          sourcePath: "【5】AI&数学/AI投资观察/新高价值笔记.md",
          tags: ["radio"],
          plainText: "内容 B",
          estimatedListenMinutes: 12,
          lastAiredAt: null,
          updatedAt: "2026-05-24T00:00:00.000Z"
        },
        {
          id: "ignored-folder",
          title: "无关目录",
          sourcePath: "Archive/无关目录.md",
          tags: ["#radio"],
          plainText: "内容 C",
          estimatedListenMinutes: 12,
          lastAiredAt: null,
          updatedAt: "2026-05-24T00:00:00.000Z"
        }
      ]
    });

    expect(result.map((item) => item.id)).toEqual(["fresh-radio", "recent-radio"]);
  });
});
