import {describe, expect, it} from "vitest";
import {pronunciation} from "./pronunciation";

describe("Chinese speech readings", () => {
  it("keeps the worker's percentage and acronym readings", () => {
    expect(pronunciation("2026年，RSS 阅读量提升了 3.5%。"))
      .toBe("二零二六年，R S S 阅读量提升了 百分之3点五。");
    expect(pronunciation("AI、API 和 NAS，增长0.05％，下降12%。"))
      .toBe("A I、A P I 和 N A S，增长百分之0点零五，下降百分之12。");
  });
  it("keeps trailing zeroes and only reads plain decimals with units", () => {
    expect(pronunciation("全长1.05公里，耗时0.50小时，共3.00元。"))
      .toBe("全长1点零五公里，耗时0点五零小时，共3点零零元。");
  });
  it("checks calendar dates before reading a year", () => {
    expect(pronunciation("1999年、2000年2月29日和2024年03月"))
      .toBe("一九九九年、二零零零年2月29日和二零二四年03月");
  });
  it("keeps ordinary punctuation separate from numeric grouping", () => {
    expect(pronunciation("涨幅：3.5%，参见 https://example.org/AI，RSS 已更新。"))
      .toBe("涨幅：百分之3点五，参见 https://example.org/AI，R S S 已更新。");
    expect(pronunciation("1 250% 1：50％")).toBe("1 250% 1：50％");
  });
  it.each([
    "1,250% 12,500.30％ 1,2% 1，250% 1,250.5米",
    "+3.5% -3.5% −3.5％ ＋3.5％ －3.5% ±3.5% - 3.5% + 3.5公里",
    ".5% 1.2.3% 1.2.3米 3.5 007% 12345% 3.5%% 2.5%v2 1e-5%",
    "1900年2月29日 2023年2月29日 2024年13月1日 2025年4月31日 2026年0月",
    "2024-03-02 2024/03/02 2024.03.02 12026年 A2026年 1.2026年",
    "3%~5% 1-5% 3%–5% 1/2% 1:50% 10.0.0.1 版本v1.2",
    "https://example.org/API NAS-file -3.5% AI42 x@RSS.example",
    "RSS.xml mAI AI_1 API-V2 NAS01 HTTP://example.org/3.5%",
  ])("leaves ambiguous forms unchanged: %s", raw => {
    expect(pronunciation(raw)).toBe(raw);
  });
});
