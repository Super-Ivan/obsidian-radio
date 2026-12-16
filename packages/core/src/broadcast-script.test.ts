import { describe, expect, it } from "vitest";

import { composeBroadcastScript } from "./broadcast-script";

describe("composeBroadcastScript", () => {
  it("keeps the original section order while removing fixed station filler", () => {
    const result = composeBroadcastScript({
      title: "即时节目：AI 投资观察",
      mode: "interactive",
      noteTitle: "AI 投资观察",
      plainText: [
        "第一部分 市场背景。当前最大的变化，是模型供给开始过剩。",
        "",
        "第二部分 策略判断。真正的机会，不在模型本身，而在工作流重构。"
      ].join("\n")
    });

    expect(result).toContain("今天这期，讲《AI 投资观察》。");
    expect(result).toContain("第一部分 市场背景");
    expect(result.indexOf("第一部分 市场背景")).toBeLessThan(
      result.indexOf("第二部分 策略判断")
    );
    expect(result).not.toContain("这里是");
    expect(result).not.toContain("欢迎收听");
    expect(result).not.toContain("接下来顺着原文往下推进");
    expect(result).not.toContain("以上就是这期节目的全部内容");
  });

  it("adds one short theme line for longer notes instead of repeating generic transitions", () => {
    const result = composeBroadcastScript({
      title: "今日节目：人工智能人才大博弈",
      mode: "daily",
      noteTitle: "人工智能人才大博弈",
      plainText: [
        "第一部分。人工智能岗位的供需关系正在快速变化，最明显的特征是高端岗位价格持续上升，而普通岗位的可替代性也在同步增强。",
        "",
        "第二部分。企业并不只是缺人，而是缺能把模型、流程和业务真正连起来的人，这决定了组织内部的真正争夺点。",
        "",
        "第三部分。真正值得注意的是，很多看似在招模型专家的团队，最后争抢的其实是能把工具落进真实工作流的人。",
        "",
        "第四部分。换句话说，这场人才博弈不是单点能力的竞争，而是系统化组织能力的竞争。"
      ].join("\n\n")
    });

    expect(result).toContain("今天这期，讲《人工智能人才大博弈》。");
    expect(result).toContain("重点看");
    expect(result).not.toContain("接下来顺着原文往下推进");
  });
});
