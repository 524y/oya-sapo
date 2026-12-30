import { encode } from "uqr";
import { byId } from "./dom.ts";

/** 読み取りに必要な、QR コードの周囲の余白(モジュール数)。規格の最小値。 */
const QUIET_ZONE = 4;

export function initDownload(): void {
  const dialog = byId<HTMLDialogElement>("download-dialog");
  drawQr(document.querySelector<SVGSVGElement>("#download-qr")!, byId<HTMLAnchorElement>("download-link").href);
  byId("show-download").addEventListener("click", () => dialog.showModal());
}

function drawQr(svg: SVGSVGElement, text: string): void {
  const { data, size } = encode(text, { ecc: "M", border: QUIET_ZONE });
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : []))).join(""));
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  svg.replaceChildren(path);
}
