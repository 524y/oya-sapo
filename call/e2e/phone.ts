import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect } from "@playwright/test";

const BUILD = join(import.meta.dirname, "../build/e2e");

interface Output {
  type: "ready" | "state" | "consent" | "paired" | "pairing_failed" | "stats";
  [key: string]: unknown;
}

/** 親の端末の回線。端末とサーバーの間の TCP 接続を中継し、切断を再現する。子との間の UDP は、端末のプロセスで中継する。 */
class Network {
  private server: Server | null = null;
  private online = true;
  private readonly pairs = new Set<{ phone: Socket; server: Socket }>();

  constructor(private readonly serverPort: number) {}

  async start(): Promise<number> {
    this.server = createServer((phone) => {
      if (!this.online) return phone.destroy();
      const server = connect(this.serverPort, "127.0.0.1");
      const pair = { phone, server };
      this.pairs.add(pair);
      for (const [from, to] of [[phone, server], [server, phone]] as const) {
        from.on("data", (data) => to.write(data));
        from.on("end", () => to.end());
        from.on("error", () => to.destroy());
      }
    });
    await new Promise<void>((resolve) => this.server!.listen(0, "127.0.0.1", resolve));
    return (this.server.address() as { port: number }).port;
  }

  /** 回線を切断する。serverNotices が false の場合は、サーバー側の接続を残す。 */
  disconnect({ serverNotices = true } = {}): void {
    this.online = false;
    for (const { phone, server } of this.pairs) {
      phone.removeAllListeners("end").destroy();
      if (serverNotices) server.destroy();
    }
  }

  reconnect(): void {
    this.online = true;
  }

  /** 別の回線に切り替える。これまでの接続は、端末とサーバーのどちらにも通知せずに、通信できない状態にする。 */
  change(): void {
    for (const pair of this.pairs) {
      for (const socket of [pair.phone, pair.server]) {
        socket.removeAllListeners("data").removeAllListeners("end").resume();
      }
    }
  }

  stop(): void {
    this.disconnect();
    this.server?.close();
  }
}

/** 親の端末。アプリのプロセスの代わりに、:call を使用する JVM のプログラムを実行する。 */
export class Phone {
  readonly network: Network;
  private process: ChildProcessWithoutNullStreams | null = null;
  private directory = "";
  private url = "";
  private outputs: Output[] = [];
  /** アプリが出力したログ */
  private log = "";

  constructor(serverPort: number) {
    this.network = new Network(serverPort);
  }

  async start(): Promise<void> {
    this.directory = await mkdtemp(join(tmpdir(), "oya-sapo-phone-"));
    this.url = `http://127.0.0.1:${await this.network.start()}`;
    await this.launch();
  }

  /** アプリのプロセスを強制終了し、もう一度起動する。端末トークン以外の情報は失われる。 */
  async relaunch(): Promise<void> {
    await this.kill();
    await this.launch();
  }

  async stop(): Promise<void> {
    await this.kill();
    this.network.stop();
    await rm(this.directory, { recursive: true });
  }

  async pair(code: string, name: string): Promise<Output> {
    return this.request(`pair ${code} ${name}`, ["paired", "pairing_failed"]);
  }

  /** アプリを開く。 */
  open(): void {
    this.send("open");
  }

  /** アプリを背面に移動する。 */
  hide(): void {
    this.send("hide");
  }

  /** 「終了」を押す。 */
  end(): void {
    this.send("end");
  }

  /** 画面共有の確認画面が表示されるまで待ち、回答する。 */
  async answerConsent(allowed: boolean): Promise<void> {
    await this.expectState({ name: "InCall", screen: "REQUESTING" });
    this.send(allowed ? "allow" : "deny");
  }

  /** ステータスバーなどから画面共有を停止する。 */
  stopScreen(): void {
    this.send("stop_screen");
  }

  /** 端末をロックする。Android 15 QPR1 以降と同じく、画面共有が停止する。 */
  lock(): void {
    this.send("lock");
  }

  unlock(): void {
    this.send("unlock");
  }

  /** 画面共有の確認画面を表示した回数 */
  get consentCount(): number {
    return this.outputs.filter(({ type }) => type === "consent").length;
  }

  /** 端末を圏外にする。サーバーは切断を検知できず、端末はサーバーからの通知を受信できない。 */
  goOffline(): void {
    this.network.disconnect({ serverNotices: false });
    this.disconnectMedia();
  }

  goOnline(): void {
    this.network.reconnect();
    this.reconnectMedia();
    this.send("network_available");
  }

  /** 端末とサーバーの間の接続を維持したまま、子との間の通信だけを切断する。 */
  disconnectMedia(): void {
    this.send("udp off");
  }

  reconnectMedia(): void {
    this.send("udp on");
  }

  /** Wi-Fi とモバイル回線などを切り替える。 */
  changeNetwork(): void {
    this.network.change();
    this.send("network_change");
  }

  /** 通常の電話の通話を開始する。OS は、アプリのマイク入力を無音にする。 */
  startPhoneCall(): void {
    this.send("phone_call start");
  }

  endPhoneCall(): void {
    this.send("phone_call end");
  }

  setMissing(...items: string[]): void {
    this.send(["missing", ...items].join(" "));
  }

  stats(): Promise<Output> {
    return this.request("stats", ["stats"]);
  }

  /** 端末トークン、SDP、ICE candidate をログに出力していないことを確認する。 */
  expectNoSecretsInLog(): void {
    const token = join(this.directory, "token");
    if (existsSync(token)) expect(this.log.includes(readFileSync(token, "utf8")), "ログに端末トークンを含む").toBe(false);
    expect(/a=ice|a=fingerprint|candidate:/.test(this.log), "ログに SDP または ICE candidate を含む").toBe(false);
  }

  get state(): Output | undefined {
    return this.outputs.findLast((output) => output.type === "state");
  }

  /** これまでの状態の名前。同じ状態が続く場合は1件にまとめる。 */
  get history(): unknown[] {
    const names = this.outputs.filter((output) => output.type === "state").map((output) => output.name);
    return names.filter((name, i) => name !== names[i - 1]);
  }

  clearHistory(): void {
    this.outputs = [];
  }

  async expectState(state: Record<string, unknown>): Promise<void> {
    await expect.poll(() => this.state, { message: "親の端末の状態" }).toMatchObject(state);
  }

  async expectInCall(peerName = "太郎"): Promise<void> {
    await this.expectState({ name: "InCall", peerName, connected: true });
  }

  /** 子のマイクの音が届いていることを確認する。 */
  async expectAudio(): Promise<void> {
    const before = Number((await this.stats()).receivedLevel);
    await expect
      .poll(async () => Number((await this.stats()).receivedLevel), { message: "親の端末が受信した音声" })
      .toBeGreaterThan(before);
  }

  private async launch(): Promise<void> {
    this.outputs = [];
    const classpath = join(BUILD, "lib", "*");
    const child = spawn(
      "java",
      ["-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8", "-cp", classpath, "app.oyasapo.call.e2e.MainKt", this.url, join(this.directory, "token")],
    );
    this.process = child;
    child.stderr.on("data", (data) => (this.log += data));
    createInterface(child.stdout).on("line", (line) => {
      if (this.process === child) this.outputs.push(JSON.parse(line) as Output);
    });
    await expect.poll(() => this.outputs.some(({ type }) => type === "ready"), { message: "アプリの起動" }).toBe(true);
  }

  private async kill(): Promise<void> {
    const child = this.process;
    this.process = null;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once("exit", resolve));
    child.kill("SIGKILL");
    await exited;
  }

  private send(command: string): void {
    this.process!.stdin.write(`${command}\n`);
  }

  private async request(command: string, types: Output["type"][]): Promise<Output> {
    const start = this.outputs.length;
    this.send(command);
    const find = () => this.outputs.slice(start).find(({ type }) => types.includes(type));
    await expect.poll(find, { message: command.split(" ")[0]!, intervals: [50] }).toBeDefined();
    return find()!;
  }
}
