/** 出力に含めてはいけない値(設計書 第7章)を伏せる。画面の要素、ログ、エラーの内容に使用する。 */
export function maskSecrets(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      /a=(ice|fingerprint|candidate)|candidate:|Bearer /.test(line)
        ? "(接続情報を含むため省略)"
        : line
            // ペアリングコード(8桁。4桁ごとに区切る場合がある)
            .replace(/(?<![\w-])\d{4}[  ]?\d{4}(?![\w-])/g, "********")
            // 端末トークンなどの長い文字列
            .replace(/[\w-]{40,}/g, "(省略)"),
    )
    .join("\n");
}

/** ペアリングコードと同じ形式の数字を含む場合は true を返す。 */
export const containsPairingCode = (text: string): boolean => /(?<![\w-])\d{4}[  ]?\d{4}(?![\w-])/.test(text);
