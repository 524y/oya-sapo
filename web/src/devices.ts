import { issuePairingCode, listDevices, LoginRequiredError, renameDevice, revokeDevice, type Device } from "./api.ts";
import { button, byId, setText } from "./dom.ts";
import { missingWarnings } from "./labels.ts";

const POLL_INTERVAL = 3_000;

const list = byId("devices");
const status = byId("devices-status");
const pairing = {
  dialog: byId<HTMLDialogElement>("pairing-dialog"),
  waiting: byId("pairing-waiting"),
  code: byId("pairing-code"),
  status: byId("pairing-status"),
  done: byId("pairing-done"),
  renew: byId("pairing-renew"),
};
const rename = {
  dialog: byId<HTMLDialogElement>("rename-dialog"),
  input: byId<HTMLInputElement>("rename-input"),
};
const revoke = { dialog: byId<HTMLDialogElement>("revoke-dialog"), name: byId("revoke-name") };

let devices: Device[] = [];
let target: Device | null = null;
let onLoginRequired = () => {};

const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

export async function refreshDevices(): Promise<void> {
  try {
    devices = await listDevices();
    render();
  } catch (error) {
    showError(error, "端末の一覧を取得できませんでした。通信状態を確認して、ページを再読み込みしてください。");
  }
}

function showError(error: unknown, message: string): void {
  if (error instanceof LoginRequiredError) onLoginRequired();
  setText(status, error instanceof LoginRequiredError ? "ログインが必要です。" : message);
  status.hidden = false;
}

function render(): void {
  list.replaceChildren(
    ...devices.map((device) => {
      const item = document.createElement("li");
      const info = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = device.name;
      const seen = document.createElement("p");
      seen.className = "hint";
      seen.textContent = device.lastSeenAt
        ? `最後の接続: ${dateFormat.format(device.lastSeenAt)}`
        : "まだ接続していません";
      info.append(name, seen);
      const warnings = missingWarnings(device.missing ?? []);
      if (warnings.length > 0) {
        const heading = document.createElement("p");
        heading.textContent = "この端末は、最後に接続した時点で次の設定が不足しています。";
        const items = document.createElement("ul");
        items.append(...warnings.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
        const warning = document.createElement("div");
        warning.className = "message warning";
        warning.append(heading, items);
        info.append(warning);
      }
      const actions = document.createElement("div");
      actions.className = "actions";
      const renameButton = button("名前を変更", () => {
        target = device;
        rename.input.value = device.name;
        rename.dialog.showModal();
      });
      const revokeButton = button("登録を解除", () => {
        target = device;
        setText(revoke.name, device.name);
        revoke.dialog.showModal();
      });
      renameButton.setAttribute("aria-label", `${device.name}の名前を変更`);
      revokeButton.setAttribute("aria-label", `${device.name}の登録を解除`);
      actions.append(renameButton, revokeButton);
      item.append(info, actions);
      return item;
    }),
  );
  setText(status, "登録済みの端末はありません。「端末を追加」を押して、相手の端末を登録してください。");
  status.hidden = devices.length > 0;
}

async function openPairing(): Promise<void> {
  const known = new Set(devices.map((device) => device.id));
  let expiresAt: number;
  try {
    const issued = await issuePairingCode();
    expiresAt = issued.expiresAt;
    setText(pairing.code, `${issued.code.slice(0, 4)} ${issued.code.slice(4)}`);
  } catch (error) {
    showError(error, "ペアリングコードを発行できませんでした。もう一度「端末を追加」を押してください。");
    return;
  }
  pairing.waiting.hidden = false;
  pairing.done.hidden = true;
  pairing.renew.hidden = true;
  if (!pairing.dialog.open) pairing.dialog.showModal();

  const update = async () => {
    const minutes = Math.ceil((expiresAt - Date.now()) / 60_000);
    if (minutes <= 0) {
      setText(pairing.status, "コードの有効期限が切れました。");
      pairing.renew.hidden = false;
      return;
    }
    setText(pairing.status, `有効期限: あと約${minutes}分。登録が完了すると、ここに表示されます。`);
    await refreshDevices();
    const added = devices.find((device) => !known.has(device.id));
    if (added) {
      setText(pairing.done, `「${added.name}」を登録しました。`);
      pairing.waiting.hidden = true;
      pairing.done.hidden = false;
      return;
    }
    timer = window.setTimeout(update, POLL_INTERVAL);
  };
  clearTimeout(timer);
  await update();
}
let timer = 0;

export function initDevices(handlers: { onLoginRequired: () => void }): void {
  onLoginRequired = handlers.onLoginRequired;
  byId("add-device").addEventListener("click", openPairing);
  pairing.renew.addEventListener("click", openPairing);
  byId("pairing-close").addEventListener("click", () => pairing.dialog.close());
  pairing.dialog.addEventListener("close", () => {
    clearTimeout(timer);
    setText(pairing.code, "");
    // 登録の検知後に、端末が最初の接続を完了している場合がある。
    void refreshDevices();
  });
  for (const element of document.querySelectorAll<HTMLElement>("[data-close]")) {
    element.addEventListener("click", () => element.closest("dialog")!.close());
  }
  byId("rename-form").addEventListener("submit", async () => {
    const name = rename.input.value.trim();
    if (!target || !name) return;
    try {
      await renameDevice(target.id, name);
      await refreshDevices();
    } catch (error) {
      showError(error, "端末名を変更できませんでした。もう一度操作してください。");
    }
  });
  byId("revoke-confirm").addEventListener("click", async () => {
    revoke.dialog.close();
    if (!target) return;
    try {
      await revokeDevice(target.id);
      await refreshDevices();
    } catch (error) {
      showError(error, "端末の登録を解除できませんでした。もう一度操作してください。");
    }
  });
  void refreshDevices();
}
