import {
  HttpError, issuePairingCode, issueShareCode, listDevices, LoginRequiredError, redeemShareCode, removeViewer,
  renameDevice, revokeDevice, type Device, type IssuedCode,
} from "./api.ts";
import { button, byId, setText } from "./dom.ts";
import { missingWarnings } from "./labels.ts";

const POLL_INTERVAL = 3_000;

const list = byId("devices");
const status = byId("devices-status");
/** 端末の追加と共有で、発行したコードを表示する画面 */
const pairing = {
  dialog: byId<HTMLDialogElement>("pairing-dialog"),
  title: byId("pairing-title"),
  description: byId("pairing-description"),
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
const redeem = {
  dialog: byId<HTMLDialogElement>("redeem-dialog"),
  input: byId<HTMLInputElement>("redeem-code"),
  error: byId("redeem-error"),
};
const unshare = {
  dialog: byId<HTMLDialogElement>("unshare-dialog"),
  email: byId("unshare-email"),
  name: byId("unshare-name"),
};
const revoke = {
  dialog: byId<HTMLDialogElement>("revoke-dialog"),
  name: byId("revoke-name"),
  detail: byId("revoke-detail"),
};

interface Handlers {
  onLoginRequired(): void;
  onChange(devices: readonly Device[]): void;
  /** 端末の「待機する」を押した場合に呼び出す。 */
  onStandby(device: Device): void;
}

let devices: Device[] = [];
let target: Device | null = null;
let handlers: Handlers;

const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" });

export async function refreshDevices(): Promise<void> {
  try {
    devices = await listDevices();
    render();
    handlers.onChange(devices);
  } catch (error) {
    showError(error, "端末の一覧を取得できませんでした。通信状態を確認して、ページを再読み込みしてください。");
  }
}

function showError(error: unknown, message: string): void {
  if (error instanceof LoginRequiredError) handlers.onLoginRequired();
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
      item.append(info);
      const warnings = missingWarnings(device.missing ?? []);
      if (warnings.length > 0) {
        const heading = document.createElement("p");
        heading.textContent = "この端末は、最後に接続した時点で次の設定が不足しています。";
        const items = document.createElement("ul");
        items.append(...warnings.map((text) => Object.assign(document.createElement("li"), { textContent: text })));
        const warning = document.createElement("div");
        warning.className = "message warning";
        warning.append(heading, items);
        item.append(warning);
      }
      const actions = document.createElement("div");
      actions.className = "actions";
      const standbyButton = button("待機する", () => handlers.onStandby(device));
      standbyButton.className = "start-standby primary";
      standbyButton.dataset.deviceId = device.id;
      const shareButton = button("共有", () => void openShare(device));
      const renameButton = button("名前を変更", () => {
        target = device;
        rename.input.value = device.name;
        rename.dialog.showModal();
      });
      const revokeButton = button("登録を解除", () => {
        target = device;
        setText(revoke.name, device.name);
        setText(
          revoke.detail,
          device.sharedWith.length > 0
            ? "共有しているほかの人は、引き続き接続できます。もう一度使用するには、共有コードまたはペアリングコードの入力が必要です。"
            : "もう一度使用するには、端末でペアリングコードの入力が必要です。",
        );
        revoke.dialog.showModal();
      });
      standbyButton.setAttribute("aria-label", `${device.name}で待機する`);
      shareButton.setAttribute("aria-label", `${device.name}を共有`);
      renameButton.setAttribute("aria-label", `${device.name}の名前を変更`);
      revokeButton.setAttribute("aria-label", `${device.name}の登録を解除`);
      actions.append(shareButton, renameButton, revokeButton);
      info.after(standbyButton);
      item.append(actions, ...device.sharedWith.map((email) => sharedPerson(device, email)));
      return item;
    }),
  );
  setText(status, "登録済みの端末はありません。「端末を追加」を押して相手の端末を登録するか、「共有コードを入力」を押して共有された端末を追加してください。");
  status.hidden = devices.length > 0;
}

/** 端末を共有している人と、共有を解除するボタンを表示する行 */
function sharedPerson(device: Device, email: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "shared";
  const label = document.createElement("p");
  label.className = "hint";
  label.textContent = `共有している人: ${email}`;
  const unshareButton = button("共有を解除", () => {
    target = device;
    setText(unshare.email, email);
    setText(unshare.name, device.name);
    unshare.dialog.showModal();
  });
  unshareButton.setAttribute("aria-label", `${device.name}と${email}の共有を解除`);
  row.append(label, unshareButton);
  return row;
}

/** startingId には、マイクを準備している端末の ID を指定する。 */
export function updateStandbyButtons(enabled: boolean, startingId: string | null): void {
  for (const element of list.querySelectorAll<HTMLButtonElement>(".start-standby")) {
    element.disabled = !enabled;
    setText(element, element.dataset.deviceId === startingId ? "マイクを準備しています" : "待機する");
  }
}

interface CodeRequest {
  title: string;
  description: string;
  issue(): Promise<IssuedCode>;
  /** 発行した時点と現在の一覧を比較し、コードが使用された場合は、完了を伝える文章を返す。 */
  findResult(before: readonly Device[]): string | null;
}
let request: CodeRequest;

const openPairing = () =>
  openCode({
    title: "端末を追加",
    description: "追加する端末でアプリを開き、次のペアリングコードと端末名を入力してください。登録済みの端末では、状態の表示を長押しして設定を開き、「サポートする人を追加」を押してください。",
    issue: issuePairingCode,
    findResult(before) {
      const added = devices.find(({ id, addedAt }) => before.find((device) => device.id === id)?.addedAt !== addedAt);
      return added ? `「${added.name}」を登録しました。` : null;
    },
  });

const openShare = (target: Device) =>
  openCode({
    title: `「${target.name}」を共有`,
    description: "共有する人に、次のコードを伝えてください。その人の閲覧ページで「共有コードを入力」を押して入力すると、この端末をサポートできるようになります。",
    issue: () => issueShareCode(target.id),
    findResult(before) {
      const members = (list: readonly Device[]) => list.find(({ id }) => id === target.id)?.sharedWith ?? [];
      const added = members(devices).find((email) => !members(before).includes(email));
      return added ? `${added} と共有しました。` : null;
    },
  });

async function openCode(next: CodeRequest): Promise<void> {
  request = next;
  // 別の端末やページでの変更を、コードの使用と判定しないように、最新の一覧と比較する。
  await refreshDevices();
  const before = devices;
  let expiresAt: number;
  try {
    const issued = await next.issue();
    expiresAt = issued.expiresAt;
    setText(pairing.code, `${issued.code.slice(0, 4)} ${issued.code.slice(4)}`);
  } catch (error) {
    pairing.dialog.close();
    showError(error, "コードを発行できませんでした。ページを再読み込みして、もう一度操作してください。");
    return;
  }
  setText(pairing.title, next.title);
  setText(pairing.description, next.description);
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
    setText(pairing.status, `有効期限: あと約${minutes}分。完了すると、ここに表示されます。`);
    await refreshDevices();
    const result = next.findResult(before);
    if (result) {
      setText(pairing.done, result);
      pairing.waiting.hidden = true;
      pairing.done.hidden = false;
      return;
    }
    // 一覧の取得中に閉じた場合は、確認を続けない。
    if (pairing.dialog.open) timer = window.setTimeout(update, POLL_INTERVAL);
  };
  clearTimeout(timer);
  await update();
}
let timer = 0;

async function submitShareCode(): Promise<void> {
  redeem.error.hidden = true;
  // 全角の数字と、区切りの空白も受け付ける。
  const code = redeem.input.value.normalize("NFKC").replaceAll(/\D/g, "");
  try {
    if (code.length !== 8) throw new HttpError(400);
    await redeemShareCode(code);
    redeem.dialog.close();
    await refreshDevices();
  } catch (error) {
    if (error instanceof LoginRequiredError) {
      redeem.dialog.close();
      return showError(error, "");
    }
    const status = error instanceof HttpError ? error.status : null;
    setText(
      redeem.error,
      status === 400
        ? "コードが正しくないか、期限が切れています。新しいコードを発行してもらい、入力し直してください。"
        : status === 429
          ? "試した回数が多すぎます。1分ほど待ってから、もう一度押してください。"
          : "端末を追加できませんでした。通信状態を確認して、もう一度押してください。",
    );
    redeem.error.hidden = false;
  }
}

export function initDevices(next: Handlers): void {
  handlers = next;
  byId("add-device").addEventListener("click", openPairing);
  pairing.renew.addEventListener("click", () => openCode(request));
  byId("enter-share-code").addEventListener("click", () => {
    redeem.input.value = "";
    redeem.error.hidden = true;
    redeem.dialog.showModal();
  });
  byId("redeem-form").addEventListener("submit", (event) => {
    event.preventDefault();
    void submitShareCode();
  });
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
  byId("unshare-confirm").addEventListener("click", async () => {
    unshare.dialog.close();
    if (!target) return;
    try {
      await removeViewer(target.id, unshare.email.textContent);
      await refreshDevices();
    } catch (error) {
      showError(error, "共有を解除できませんでした。ページを再読み込みして、もう一度操作してください。");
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
