import { describe, expect, it } from "vitest";

import { parseContentBlocks } from "./content-ir";
import { planSingleNarration } from "./narration-planner";

describe("planSingleNarration", () => {
  it("turns tables and long lists into bounded spoken summaries", () => {
    const blocks = parseContentBlocks([
      "# Model memo",
      "",
      "| Model | Price | Context |",
      "| --- | ---: | ---: |",
      "| Alpha | 1 | 8 |",
      "| Beta | 3 | 16 |",
      "| Gamma | 9 | 32 |",
      "",
      "- workflow integration",
      "- user trust",
      "- audit logs",
      "- pricing",
      "- deployment",
      "- reliability",
      "- support"
    ].join("\n"));

    const plan = planSingleNarration({
      title: "Model memo",
      blocks
    });
    const script = plan.segments.map((segment) => segment.spokenText).join("\n");

    expect(script).not.toContain("|");
    expect(script).not.toContain("---");
    expect(script).toContain("这张表");
    expect(script).toContain("Model");
    expect(script).toContain("Alpha");
    expect(script).toContain("原文列出 7 项");
    expect(script).toContain("workflow integration");
    expect(plan.segments.every((segment) => segment.sourceBlockIds.length > 0)).toBe(true);
    expect(plan.segments.every((segment) => segment.sourceText.length > 0)).toBe(true);
  });

  it("skips noisy technical syntax while retaining useful context and quote attribution", () => {
    const blocks = parseContentBlocks([
      "# Deployment",
      "",
      "> The operator wrote that port 8080 was already in use.",
      "",
      "```sh",
      "docker compose up -d",
      "curl https://example.com/health",
      "```",
      "",
      "![service topology](assets/topology.png)",
      "",
      "[configuration guide](https://example.com/config?token=secret)",
      "",
      "https://example.com/raw?tracking=1"
    ].join("\n"));

    const plan = planSingleNarration({
      title: "Deployment",
      blocks
    });
    const script = plan.fullScript;

    expect(script).toContain("原文引用");
    expect(script).toContain("port 8080 was already in use");
    expect(script).toContain("一段 sh 代码");
    expect(script).not.toContain("docker compose up -d");
    expect(script).not.toContain("https://");
    expect(script).not.toContain("assets/topology.png");
    expect(script).toContain("service topology");
    expect(script).toContain("configuration guide");
  });

  it("reduces data noise without inventing figures", () => {
    const source =
      "2024 年项目数量为 120 个，2025 年降到 90 个，同比下降 25%；单笔融资从 300 万元升到 500 万元。排名前十的项目占比达到 60%，其余项目分别为 12、11、10、9、8 个。";
    const plan = planSingleNarration({
      title: "Investment data",
      blocks: parseContentBlocks(`# Investment data\n\n${source}`)
    });
    const dataSegment = plan.segments.find(
      (segment) => segment.strategy === "summarize"
    );

    expect(dataSegment?.spokenText).toContain("120");
    expect(dataSegment?.spokenText).toContain("90");
    expect(dataSegment?.spokenText).toContain("25%");
    expect(dataSegment?.spokenText).not.toContain("12、11、10、9、8");
    expect(source).toContain(dataSegment?.sourceText ?? "");
  });

  it("deduplicates summary and original excerpts while retaining new evidence", () => {
    const plan = planSingleNarration({
      title: "Organization and AI",
      blocks: parseContentBlocks([
        "# Organization and AI",
        "",
        "## 总结",
        "",
        "问题不在于员工会不会使用工具，而在于组织有没有把工具嵌入流程。",
        "",
        "## 原文",
        "",
        "问题不在于员工会不会使用工具，而在于组织有没有把工具嵌入流程。",
        "",
        "很多团队仍然需要人工搬运输出，这是流程没有改变的直接表现。"
      ].join("\n"))
    });
    const script = plan.fullScript;

    expect(
      script.match(/问题不在于员工会不会使用工具，而在于组织有没有把工具嵌入流程/g)
    ).toHaveLength(1);
    expect(script).toContain("很多团队仍然需要人工搬运输出");
  });

  it("does not add a full stop after a colon or an already punctuated quote", () => {
    const plan = planSingleNarration({
      title: "Punctuation",
      blocks: parseContentBlocks([
        "# Punctuation",
        "",
        "处理顺序：",
        "",
        "> 运维记录写道：“端口 8080 已经被占用。”"
      ].join("\n"))
    });

    expect(plan.fullScript).toContain("处理顺序：");
    expect(plan.fullScript).not.toContain("处理顺序：。");
    expect(plan.fullScript).toContain("端口 8080 已经被占用。”");
    expect(plan.fullScript).not.toContain("端口 8080 已经被占用。”。");
  });
});
