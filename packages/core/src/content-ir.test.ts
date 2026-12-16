import { describe, expect, it } from "vitest";

import { parseContentBlocks } from "./content-ir";

describe("parseContentBlocks", () => {
  it("preserves Markdown structure as ordered content blocks", () => {
    const blocks = parseContentBlocks([
      "---",
      "created: 2026-06-14",
      "aliases: [sample]",
      "---",
      "# Model selection",
      "",
      "A normal paragraph with [the documentation](https://example.com/docs).",
      "",
      "- stable",
      "- affordable",
      "- predictable",
      "",
      "1. inspect the process",
      "2. restart the service",
      "",
      "| Model | Price | Context |",
      "| --- | ---: | ---: |",
      "| A | 1 | 8 |",
      "| B | 3 | 16 |",
      "",
      "> The author says reliability matters more than peak scores.",
      "",
      "```sh",
      "docker compose up -d",
      "```",
      "",
      "![deployment diagram](assets/deploy.png)",
      "",
      "https://example.com/raw"
    ].join("\n"));

    expect(blocks.map((block) => block.type)).toEqual([
      "metadata",
      "heading",
      "paragraph",
      "short_list",
      "ordered_steps",
      "markdown_table",
      "blockquote",
      "code_block",
      "image",
      "link"
    ]);
    expect(blocks.map((block) => block.sourceIndex)).toEqual(
      blocks.map((_, index) => index)
    );
    expect(blocks[2]).toMatchObject({
      cleanText: "A normal paragraph with the documentation.",
      strategy: "retain"
    });
    expect(blocks[5]).toMatchObject({
      strategy: "summarize",
      table: {
        headers: ["Model", "Price", "Context"],
        rows: [
          ["A", "1", "8"],
          ["B", "3", "16"]
        ]
      }
    });
    expect(blocks[6]).toMatchObject({
      cleanText: "The author says reliability matters more than peak scores.",
      fidelity: "high"
    });
    expect(blocks[7]).toMatchObject({
      strategy: "summarize",
      codeLanguage: "sh"
    });
    expect(blocks[8]).toMatchObject({
      strategy: "summarize",
      imageAlt: "deployment diagram"
    });
    expect(blocks[9]).toMatchObject({
      strategy: "skip",
      cleanText: ""
    });
  });

  it("classifies long lists, summary sections, original excerpts, and data-dense paragraphs", () => {
    const blocks = parseContentBlocks([
      "## 摘要",
      "",
      "核心判断是市场正在集中到头部项目。",
      "",
      "## 原文",
      "",
      "2024 年项目数量为 120 个，2025 年降到 90 个，同比下降 25%；单笔融资从 300 万元升到 500 万元，排名前十的项目占比达到 60%。",
      "",
      "- product workflow",
      "- user trust",
      "- auditability",
      "- pricing",
      "- deployment",
      "- reliability"
    ].join("\n"));

    expect(blocks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "summary_section",
          cleanText: "核心判断是市场正在集中到头部项目。",
          fidelity: "high"
        }),
        expect.objectContaining({
          type: "data_dense_paragraph",
          strategy: "summarize"
        }),
        expect.objectContaining({
          type: "long_list",
          strategy: "summarize",
          items: [
            "product workflow",
            "user trust",
            "auditability",
            "pricing",
            "deployment",
            "reliability"
          ]
        })
      ])
    );
    expect(
      blocks.find((block) => block.type === "data_dense_paragraph")?.section
    ).toBe("original");
  });

  it("skips standalone thematic breaks inside the note body", () => {
    const blocks = parseContentBlocks([
      "# Episode",
      "",
      "Opening thought.",
      "",
      "---",
      "",
      "Follow-up detail."
    ].join("\n"));

    expect(blocks.map((block) => block.type)).toEqual([
      "heading",
      "paragraph",
      "paragraph"
    ]);
    expect(blocks.some((block) => block.cleanText.includes("---"))).toBe(false);
  });
});
