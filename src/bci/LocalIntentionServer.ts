/**
 * Local WebSocket for NeuralIntention JSON.
 * Binds to loopback unless a host is set. Does not enable robot control.
 * This is the library's own intention message, not a vendor or implant protocol.
 */

import http from "node:http";
import crypto from "node:crypto";
import type { Duplex } from "node:stream";
import type { IncomingMessage } from "node:http";
import type { IntentionInput, IntentionKind } from "../types/intention.js";
import { createId } from "../core/id.js";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_PAYLOAD = 64 * 1024;

const INTENTION_KINDS = new Set<IntentionKind>([
  "move",
  "grasp",
  "release",
  "navigate",
  "stop",
  "home",
  "custom",
  "task",
  "modulate",
  "cancel",
  "confirm",
  "reject",
]);

export interface LocalIntentionServerOptions {
  /** Bind address. Default 127.0.0.1. */
  host?: string;
  /** TCP port. Default 8772. Use 0 to let the OS pick a port. */
  port?: number;
  /** URL path. Default /intentions. */
  path?: string;
}

type Frame = { opcode: number; fin: boolean; payload: Buffer; masked: boolean };

/**
 * Accepts one JSON intention per text frame:
 * `{ "kind": "home", "confidence": 0.9, "payload"?: { ... } }`.
 * Replies `{ "ok": true, "id" }` or `{ "ok": false, "error" }`.
 */
export class LocalIntentionServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly path: string;
  private httpServer: http.Server | null = null;
  private sockets = new Set<Duplex>();
  private onIntention: ((input: IntentionInput) => void) | null = null;
  private boundPort: number | null = null;

  constructor(options: LocalIntentionServerOptions = {}) {
    this.host = options.host ?? "127.0.0.1";
    this.requestedPort = options.port ?? 8772;
    this.path = options.path ?? "/intentions";
  }

  get url(): string | null {
    if (this.boundPort === null) return null;
    return `ws://${this.host}:${this.boundPort}${this.path}`;
  }

  async start(onIntention: (input: IntentionInput) => void): Promise<string> {
    if (this.httpServer) {
      if (!this.url) throw new Error("Intention socket is starting");
      return this.url;
    }
    this.onIntention = onIntention;
    const server = http.createServer((_req, res) => {
      res.writeHead(426, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("WebSocket upgrade required");
    });
    server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.requestedPort, this.host, () => {
        server.off("error", reject);
        resolve();
      });
    });
    this.httpServer = server;
    const address = server.address();
    if (!address || typeof address === "string") {
      throw new Error("Intention socket did not bind a TCP port");
    }
    this.boundPort = address.port;
    return this.url!;
  }

  async stop(): Promise<void> {
    const server = this.httpServer;
    this.httpServer = null;
    this.onIntention = null;
    this.boundPort = null;
    for (const socket of this.sockets) {
      try {
        socket.write(encodeClose());
        socket.destroy();
      } catch {
        socket.destroy();
      }
    }
    this.sockets.clear();
    if (!server) return;
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== this.path) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || !key) {
      socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
      return;
    }
    const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\n" +
        "Connection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    this.sockets.add(socket);
    let pending: Buffer = head.length ? Buffer.from(head) : Buffer.alloc(0);
    let textParts: Buffer[] = [];
    const fail = () => {
      this.sockets.delete(socket);
      socket.destroy();
    };
    const consume = () => {
      const decoded = decodeFrames(pending);
      pending = decoded.rest;
      for (const frame of decoded.frames) {
        if (!frame.masked) {
          socket.write(encodeClose());
          fail();
          return;
        }
        if (frame.opcode === 0x8) {
          socket.write(encodeClose());
          fail();
          return;
        }
        if (frame.opcode === 0x9) {
          socket.write(encodePong(frame.payload));
          continue;
        }
        if (frame.opcode === 0x1 || frame.opcode === 0x0) {
          if (frame.opcode === 0x1) textParts = [];
          textParts.push(frame.payload);
          if (!frame.fin) continue;
          const text = Buffer.concat(textParts).toString("utf8");
          textParts = [];
          socket.write(encodeText(this.acceptText(text)));
          continue;
        }
        socket.write(encodeText(JSON.stringify({ ok: false, error: "text frames only" })));
      }
    };
    if (pending.length) consume();
    socket.on("data", (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      try {
        consume();
      } catch {
        fail();
      }
    });
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", fail);
  }

  private acceptText(text: string): string {
    const parsed = parseIntention(text);
    if (!parsed.ok) return JSON.stringify({ ok: false, error: parsed.error });
    try {
      this.onIntention?.(parsed.input);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return JSON.stringify({ ok: false, error: message });
    }
    return JSON.stringify({ ok: true, id: parsed.input.id });
  }
}

function parseIntention(
  text: string
): { ok: true; input: IntentionInput } | { ok: false; error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, error: "invalid JSON" };
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { ok: false, error: "expected an object" };
  }
  const obj = value as Record<string, unknown>;
  if (typeof obj.kind !== "string" || !INTENTION_KINDS.has(obj.kind as IntentionKind)) {
    return { ok: false, error: "unknown kind" };
  }
  if (typeof obj.confidence !== "number" || !Number.isFinite(obj.confidence)) {
    return { ok: false, error: "confidence must be a finite number" };
  }
  if (
    obj.payload !== undefined &&
    (typeof obj.payload !== "object" || obj.payload === null || Array.isArray(obj.payload))
  ) {
    return { ok: false, error: "payload must be an object" };
  }
  const input: IntentionInput = {
    id: typeof obj.id === "string" && obj.id ? obj.id : createId("int"),
    kind: obj.kind as IntentionKind,
    confidence: obj.confidence,
    source: "websocket",
  };
  if (obj.payload) input.payload = obj.payload as IntentionInput["payload"];
  if (typeof obj.quality === "number" && Number.isFinite(obj.quality)) {
    input.quality = obj.quality;
  }
  if (typeof obj.timestamp === "number" && Number.isFinite(obj.timestamp)) {
    input.timestamp = obj.timestamp;
  }
  if (obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)) {
    input.meta = obj.meta as Record<string, unknown>;
  }
  return { ok: true, input };
}

function decodeFrames(buffer: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let offset = 0;
  while (offset + 2 <= buffer.length) {
    const b0 = buffer[offset]!;
    const b1 = buffer[offset + 1]!;
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let len = b1 & 0x7f;
    let header = 2;
    if (len === 126) {
      if (offset + 4 > buffer.length) break;
      len = buffer.readUInt16BE(offset + 2);
      header = 4;
    } else if (len === 127) {
      if (offset + 10 > buffer.length) break;
      const big = buffer.readBigUInt64BE(offset + 2);
      if (big > BigInt(MAX_PAYLOAD)) throw new Error("payload too large");
      len = Number(big);
      header = 10;
    }
    if (len > MAX_PAYLOAD) throw new Error("payload too large");
    const maskLen = masked ? 4 : 0;
    if (offset + header + maskLen + len > buffer.length) break;
    const mask = masked ? buffer.subarray(offset + header, offset + header + 4) : null;
    const raw = buffer.subarray(offset + header + maskLen, offset + header + maskLen + len);
    const payload = Buffer.alloc(len);
    for (let i = 0; i < len; i++) {
      payload[i] = mask ? raw[i]! ^ mask[i % 4]! : raw[i]!;
    }
    frames.push({ opcode, fin, payload, masked });
    offset += header + maskLen + len;
  }
  return { frames, rest: Buffer.from(buffer.subarray(offset)) };
}

function encodeText(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  return Buffer.concat([encodeHeader(0x81, payload.length), payload]);
}

function encodePong(payload: Buffer): Buffer {
  return Buffer.concat([encodeHeader(0x8a, payload.length), payload]);
}

function encodeClose(): Buffer {
  return encodeHeader(0x88, 0);
}

function encodeHeader(first: number, len: number): Buffer {
  if (len < 126) {
    const header = Buffer.alloc(2);
    header[0] = first;
    header[1] = len;
    return header;
  }
  if (len < 65536) {
    const header = Buffer.alloc(4);
    header[0] = first;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
    return header;
  }
  const header = Buffer.alloc(10);
  header[0] = first;
  header[1] = 127;
  header.writeBigUInt64BE(BigInt(len), 2);
  return header;
}
