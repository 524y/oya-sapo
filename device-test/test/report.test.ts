import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { compareFrames } from "../src/frame.ts";
import { selectItems } from "../src/items.ts";
import { formatReport } from "../src/report.ts";

describe("項目の指定", () => {
  const ids = (...args: string[]) => selectItems(args).map(({ id }) => id);

  it("段階または番号で指定し、確認表の順序で1回ずつ実行する", () => {
    expect(ids("1")).toEqual(["1-1", "1-2", "1-3", "1-4", "1-5", "1-6", "1-7", "1-8", "1-9", "1-10", "1-11"]);
    expect(ids("3-1", "1-10", "1-1", "1-10")).toEqual(["1-1", "1-10", "3-1"]);
  });

  it("確認表のすべての項目を、同じ順序で指定できる", async () => {
    const table = await readFile(new URL("../../docs/device-test.md", import.meta.url), "utf8");
    expect(ids("1", "2", "3")).toEqual([...table.matchAll(/^\| (\d-\d+) \| /gm)].map(([, id]) => id));
  });

  it("番号の指定がない場合と、番号が正しくない場合は実行しない", () => {
    expect(() => selectItems([])).toThrow("番号を指定してください");
    expect(() => selectItems(["1-1", "9-1"])).toThrow(/番号が正しくありません: 9-1\n/);
  });
});

describe("端末の画面と映像の比較", () => {
  /** 上半分と下半分の明るさを指定した、2x4 の区画の画像 */
  const image = (top: number, bottom: number) => [...new Array<number>(12).fill(top), ...new Array<number>(12).fill(bottom)];

  it("圧縮による小さい差は、一致とみなす", () => {
    expect(compareFrames(image(200, 100), image(190, 110)).matches).toBe(true);
  });

  it("映像の一部が黒い場合と、内容が異なる場合は、一致とみなさない", () => {
    expect(compareFrames(image(60, 60), image(60, 0))).toMatchObject({ matches: false, missing: 0.5 });
    expect(compareFrames(image(200, 100), image(100, 200)).matches).toBe(false);
  });

  it("端末の画面も黒い場合は、映像の欠けとみなさない", () => {
    expect(compareFrames(image(0, 200), image(0, 200))).toEqual({ matches: true, difference: 0, missing: 0 });
  });
});

it("結果を表にし、ペアリングコードと接続情報を含めない", () => {
  const report = formatReport([["端末", "SHARP SH-M15"]], [
    { id: "1-2", title: "操作", status: "失敗", notes: ["A | B", "表示: 1234 5678", "candidate:1 1 udp"] },
  ]);
  expect(report).toContain("| 端末 | SHARP SH-M15 |");
  expect(report).toContain("| 1-2 | 操作 | 失敗 | A \\| B<br>表示: ********<br>(接続情報を含むため省略) |");
});
