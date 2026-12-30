/** 画像を縦横に分割し、区画ごとの平均の色を R、G、B の順に並べた値 */
export type Grid = number[];

const luminance = (grid: Grid, cell: number): number =>
  0.299 * grid[cell * 3]! + 0.587 * grid[cell * 3 + 1]! + 0.114 * grid[cell * 3 + 2]!;

/** 端末の画面と、閲覧ページの映像を比較する。 */
export function compareFrames(screen: Grid, video: Grid): { matches: boolean; difference: number; missing: number } {
  const cells = screen.length / 3;
  let total = 0;
  let missing = 0;
  for (let cell = 0; cell < cells; cell++) {
    const [actual, expected] = [luminance(video, cell), luminance(screen, cell)];
    total += Math.abs(actual - expected);
    // 端末では表示されている部分が、映像では黒い。
    if (actual < 16 && expected > 48) missing++;
  }
  const difference = total / cells;
  return { matches: difference < 20 && missing / cells < 0.02, difference, missing: missing / cells };
}
