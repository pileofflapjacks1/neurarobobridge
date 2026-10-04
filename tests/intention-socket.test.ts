import { describe, it, expect, afterEach } from "vitest";
import net from "node:net";
import crypto from "node:crypto";
import { NeuraRoboBridge } from "../src/index.js";
import { listenForIntentions } from "../src/node.js";
import type { RobotCommand } from "../src/types/robot.js";

interface SocketClient {
  send(text: string): void;
  next(): Promise<string>;
  close(): void;
}

function openClient(url: string): Promise<SocketClient> {
  const parsed = new URL(url);
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: parsed.hostname, port: Number(parsed.port) });
    const key = crypto.randomBytes(16).toString("base64");
    let buf = Buffer.alloc(0);
    let handshake = true;
    const waiters: Array<(text: string) => void> = [];
    const queued: string[] = [];

    socket.on("error", reject);
    socket.on("connect", () => {
      socket.write(
        `GET ${parsed.pathname} HTTP/1.1\r\n` +
          `Host: ${parsed.host}\r\n` +
          "Upgrade: websocket\r\n" +
          "Connection: Upgrade\r\n" +
          `Sec-WebSocket-Key: ${key}\r\n` +
          "Sec-WebSocket-Version: 13\r\n\r\n"
      );
    });
    socket.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (handshake) {
        const end = buf.indexOf("\r\n\r\n");
        if (end < 0) return;
        const header = buf.subarray(0, end).toString("utf8");
        if (!header.startsWith("HTTP/1.1 101")) {
          reject(new Error(header.split("\r\n")[0] ?? "upgrade failed"));
          socket.destroy();
          return;
        }
        buf = Buffer.from(buf.subarray(end + 4));
        handshake = false;
        resolve({
          send,
          next,
          close: () => socket.end(),
        });
      }
      drain();
    });

    function drain(): void {
      while (buf.length >= 2) {
        const lenByte = buf[1]! & 0x7f;
        let len = lenByte;
        let header = 2;
        if (lenByte === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          header = 4;
        }
        if ((buf[1]! & 0x80) !== 0) {
          reject(new Error("server frame was masked"));
          return;
        }
        if (buf.length < header + len) return;
        const payload = buf.subarray(header, header + len).toString("utf8");
        buf = Buffer.from(buf.subarray(header + len));
        const waiter = waiters.shift();
        if (waiter) waiter(payload);
        else queued.push(payload);
      }
    }

    function send(text: string): void {
      const payload = Buffer.from(text, "utf8");
      const mask = crypto.randomBytes(4);
      const header = Buffer.alloc(2 + 4);
      header[0] = 0x81;
      header[1] = 0x80 | payload.length;
      mask.copy(header, 2);
      const body = Buffer.alloc(payload.length);
      for (let i = 0; i < payload.length; i++) body[i] = payload[i]! ^ mask[i % 4]!;
      socket.write(Buffer.concat([header, body]));
    }

    function next(): Promise<string> {
      const existing = queued.shift();
      if (existing !== undefined) return Promise.resolve(existing);
      return new Promise((res) => waiters.push(res));
    }
  });
}

describe("Local intention socket", () => {
  const servers: Array<{ stop: () => Promise<void> }> = [];
  let bridge: NeuraRoboBridge | undefined;

  afterEach(async () => {
    for (const server of servers) await server.stop();
    servers.length = 0;
    bridge?.dispose();
    bridge = undefined;
  });

  it("binds loopback and accepts one intention per text frame", async () => {
    const seen: string[] = [];
    const server = await listenForIntentions(
      {
        injectIntention: (input) => seen.push(`${input.kind}:${input.source}`),
      },
      { port: 0 }
    );
    servers.push(server);
    expect(server.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/intentions$/);

    const client = await openClient(server.url!);
    client.send(JSON.stringify({ kind: "stop", confidence: 0.99 }));
    const reply = JSON.parse(await client.next()) as { ok: boolean; id?: string };
    expect(reply.ok).toBe(true);
    expect(reply.id).toBeTruthy();
    expect(seen).toEqual(["stop:websocket"]);

    client.send("{");
    const bad = JSON.parse(await client.next()) as { ok: boolean; error?: string };
    expect(bad.ok).toBe(false);
    expect(bad.error).toMatch(/JSON/i);
    expect(seen).toEqual(["stop:websocket"]);
    client.close();
  });

  it("does not enable control and still passes the safety gate", async () => {
    bridge = new NeuraRoboBridge({
      bciBackend: "manual",
      robotBackend: "null",
      logLevel: "silent",
      safety: {
        watchdogTimeoutMs: 0,
        minCommandIntervalMs: 0,
        confirmTasks: [],
      },
    });
    await bridge.connect();
    const server = await listenForIntentions(bridge, { port: 0 });
    servers.push(server);

    const rejected: string[] = [];
    const commands: RobotCommand[] = [];
    bridge.on("intentionRejected", (_i, reason) => rejected.push(reason));
    bridge.on("command", (command) => commands.push(command));

    const client = await openClient(server.url!);
    client.send(JSON.stringify({ kind: "move", confidence: 0.95, payload: { target: { x: 0.1, y: 0, z: 0.2 } } }));
    const blocked = JSON.parse(await client.next()) as { ok: boolean };
    expect(blocked.ok).toBe(true);
    expect(bridge.isControlEnabled()).toBe(false);
    expect(rejected.some((reason) => /disabled/i.test(reason))).toBe(true);
    expect(commands).toHaveLength(0);

    await bridge.enableControl();
    client.send(JSON.stringify({ kind: "home", confidence: 0.99 }));
    const allowed = JSON.parse(await client.next()) as { ok: boolean };
    expect(allowed.ok).toBe(true);
    expect(commands.some((command) => command.kind === "home")).toBe(true);
    client.close();
  });
});
