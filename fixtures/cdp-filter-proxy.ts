/**
 * CDP 过滤代理：把「永远不应答的空白 page target」对 Playwright 隐藏。
 *
 * 背景（2026-10-17，macOS 客户端 100.0.30 / Electron 44 实测）：
 *   客户端启动后 /json/list 里除主界面外还有一个 url 与 title 均为空的 `page` target，
 *   对它发 Runtime.evaluate / Page.enable / Runtime.runIfWaitingForDebugger 全部无应答（即使不经 Playwright、
 *   直接 Target.attachToTarget 也一样）。Playwright 的 connectOverCDP 会等所有 page target 初始化完成，
 *   于是固定超时（30s/90s 均复现）。Windows 客户端没有这个 target，所以此前不受影响。
 *
 * 做法：本地起一个 127.0.0.1 随机端口的 WebSocket 代理，转发 CDP 消息，但丢弃与「空白 page target」
 * 相关的 Target.* 事件、getTargets 结果项以及这些 target 的 session 消息，让 Playwright 看不见它。
 * 只改变「Playwright 能看到哪些 target」，不改被测客户端，也不改任何 CDP 命令的语义。
 *
 * 判定「空白」：type=page 且 url、title 均为空。注意主界面窗口在启动初期同样可能是空白（远程 Web UI 尚在加载），
 * 因此空白 target 不是永久隐藏，而是「暂扣」：暂扣期间丢弃其 Target.* 事件并缓存 targetCreated / attachedToTarget，
 * 一旦 targetInfoChanged 显示它有了非空 url/title，就按原顺序补发给 Playwright 并放行其 session。
 * 永远不变成非空的那个 target 就一直被隐藏。若误伤主界面，用例会因找不到主页面明确失败（不会假绿）。
 * 开关：NAVOS_CDP_HIDE_BLANK_PAGES=1 强制开 / =0 强制关；缺省仅 darwin 开启。
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Socket } from "node:net";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** 代理自发命令使用的 id，远大于 Playwright 的自增 id，其响应不转发给 Playwright */
const DISCOVER_COMMAND_ID = 2_000_000_000;

interface TargetInfoLike {
  targetId?: string;
  type?: string;
  url?: string;
  title?: string;
}

export interface CdpFilterProxy {
  /** 供 Playwright connectOverCDP 使用的 http 端点 */
  readonly endpoint: string;
  readonly port: number;
  /** 已被隐藏的 target 数量，供日志/排障 */
  hiddenCount(): number;
  close(): Promise<void>;
}

export function shouldHideBlankPages(): boolean {
  const flag = process.env.NAVOS_CDP_HIDE_BLANK_PAGES?.trim();

  if (flag === "1") {
    return true;
  }

  if (flag === "0") {
    return false;
  }

  return process.platform === "darwin";
}

function encodeTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8");
  const length = payload.length;
  let header: Buffer;

  if (length < 126) {
    header = Buffer.from([0x81, length]);
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }

  return Buffer.concat([header, payload]);
}

/** 增量解析客户端发来的（带掩码的）WebSocket 帧 */
function createFrameParser(onText: (text: string) => void, onPing: (payload: Buffer) => void, onClose: () => void) {
  let buffer = Buffer.alloc(0);
  let fragments: Buffer[] = [];

  return (chunk: Buffer): void => {
    buffer = Buffer.concat([buffer, chunk]);

    for (;;) {
      if (buffer.length < 2) {
        return;
      }

      const fin = (buffer[0] & 0x80) !== 0;
      const opcode = buffer[0] & 0x0f;
      const masked = (buffer[1] & 0x80) !== 0;
      let length = buffer[1] & 0x7f;
      let offset = 2;

      if (length === 126) {
        if (buffer.length < 4) {
          return;
        }

        length = buffer.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (buffer.length < 10) {
          return;
        }

        length = Number(buffer.readBigUInt64BE(2));
        offset = 10;
      }

      const maskLength = masked ? 4 : 0;

      if (buffer.length < offset + maskLength + length) {
        return;
      }

      const mask = masked ? buffer.subarray(offset, offset + 4) : undefined;
      const payload = Buffer.from(buffer.subarray(offset + maskLength, offset + maskLength + length));

      if (mask) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= mask[i % 4];
        }
      }

      buffer = buffer.subarray(offset + maskLength + length);

      if (opcode === 0x8) {
        onClose();
        return;
      }

      if (opcode === 0x9) {
        onPing(payload);
        continue;
      }

      if (opcode === 0x1 || opcode === 0x0) {
        fragments.push(payload);

        if (fin) {
          onText(Buffer.concat(fragments).toString("utf8"));
          fragments = [];
        }
      }
    }
  };
}

export async function startCdpFilterProxy(upstreamPort: number): Promise<CdpFilterProxy> {
  const upstreamHttp = `http://127.0.0.1:${upstreamPort}`;
  // 暂扣中的空白 target：targetId -> 已缓存的原始事件（放行时补发）
  const held = new Map<string, { created?: Record<string, unknown>; attached?: Record<string, unknown> }>();
  const hiddenSessions = new Set<string>();
  const sockets = new Set<Socket>();

  const isBlank = (info: TargetInfoLike | undefined): boolean =>
    info?.type === "page" && !info.url && !info.title;

  const rewriteUrl = (value: string, proxyPort: number): string =>
    value.replace(`127.0.0.1:${upstreamPort}`, `127.0.0.1:${proxyPort}`);

  /** 返回要转发给 Playwright 的消息列表：空数组=丢弃；多条=放行暂扣 target 时补发 */
  const filterUpstream = (raw: string, getTargetsIds: Set<number>): string[] => {
    let message: Record<string, unknown>;

    try {
      message = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return [raw];
    }

    const sessionId = typeof message.sessionId === "string" ? message.sessionId : undefined;

    if (message.id === DISCOVER_COMMAND_ID) {
      return [];
    }

    if (sessionId && hiddenSessions.has(sessionId)) {
      return [];
    }

    const method = typeof message.method === "string" ? message.method : "";
    const params = (message.params ?? {}) as { targetInfo?: TargetInfoLike; targetId?: string; sessionId?: string };
    const info = params.targetInfo;
    const id = info?.targetId;

    if (process.env.NAVOS_CDP_PROXY_DEBUG === "1" && method.startsWith("Target.")) {
      console.log(`[cdp-proxy] ${method} id=${id?.slice(0, 6) ?? params.targetId?.slice(0, 6)} type=${info?.type} url=${(info?.url ?? "").slice(0, 50)} title=${info?.title ?? ""} held=${id ? held.has(id) : false}`);
    }

    if (method === "Target.targetCreated" || method === "Target.attachedToTarget") {
      if (id && isBlank(info)) {
        const entry = held.get(id) ?? {};

        if (method === "Target.targetCreated") {
          entry.created = message;
        } else {
          entry.attached = message;

          if (params.sessionId) {
            hiddenSessions.add(params.sessionId);
          }
        }

        held.set(id, entry);
        return [];
      }

      if (id && held.has(id)) {
        // 已暂扣的 target 在 attach 事件里已不再空白：整体放行
        return releaseHeld(id, info as TargetInfoLike, message);
      }
    }

    if (method === "Target.targetInfoChanged" && id && held.has(id)) {
      if (isBlank(info)) {
        return [];
      }

      return releaseHeld(id, info as TargetInfoLike, undefined);
    }

    if ((method === "Target.targetDestroyed" || method === "Target.detachedFromTarget")) {
      if (params.targetId && held.has(params.targetId)) {
        held.delete(params.targetId);
        return [];
      }

      if (params.sessionId && hiddenSessions.has(params.sessionId)) {
        hiddenSessions.delete(params.sessionId);
        return [];
      }
    }

    if (typeof message.id === "number" && getTargetsIds.has(message.id)) {
      getTargetsIds.delete(message.id);
      const result = message.result as { targetInfos?: TargetInfoLike[] } | undefined;

      if (result?.targetInfos) {
        result.targetInfos = result.targetInfos.filter((item) => !isBlank(item));
        return [JSON.stringify(message)];
      }
    }

    return [raw];
  };

  /** 把暂扣的 target 按原顺序补发：targetCreated -> attachedToTarget（均带最新 targetInfo） */
  const releaseHeld = (targetId: string, latest: TargetInfoLike, current: Record<string, unknown> | undefined): string[] => {
    const entry = held.get(targetId);
    const out: string[] = [];

    held.delete(targetId);

    const patch = (message: Record<string, unknown>): string => {
      const params = (message.params ?? {}) as { targetInfo?: TargetInfoLike; sessionId?: string };

      params.targetInfo = { ...params.targetInfo, ...latest };
      message.params = params;
      return JSON.stringify(message);
    };

    if (entry?.created) {
      out.push(patch(entry.created));
    }

    if (entry?.attached) {
      const sid = ((entry.attached.params ?? {}) as { sessionId?: string }).sessionId;

      if (sid) {
        hiddenSessions.delete(sid);
      }

      out.push(patch(entry.attached));
    }

    if (current) {
      // 当前这条本身就是 attachedToTarget（且已非空白）：若缓存里没有 attached，补上它
      const params = (current.params ?? {}) as { sessionId?: string };

      if (!entry?.attached) {
        if (params.sessionId) {
          hiddenSessions.delete(params.sessionId);
        }

        out.push(JSON.stringify(current));
      }
    }

    return out;
  };

  const server: Server = createServer(async (request, response) => {
    try {
      const upstream = await fetch(`${upstreamHttp}${request.url ?? "/"}`);
      const body = await upstream.text();
      const port = (server.address() as { port: number }).port;

      response.writeHead(upstream.status, { "content-type": upstream.headers.get("content-type") ?? "application/json" });
      response.end(rewriteUrl(body, port));
    } catch (error) {
      response.writeHead(502);
      response.end(String(error));
    }
  });

  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  server.on("upgrade", (request: IncomingMessage, socket: Socket) => {
    const key = request.headers["sec-websocket-key"];

    if (typeof key !== "string") {
      socket.destroy();
      return;
    }

    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");

    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
    );

    const upstream = new WebSocket(`ws://127.0.0.1:${upstreamPort}${request.url ?? "/"}`);
    const pendingToUpstream: string[] = [];
    const getTargetsIds = new Set<number>();
    let upstreamOpen = false;
    let closed = false;

    const shutdown = (): void => {
      if (closed) {
        return;
      }

      closed = true;

      try {
        upstream.close();
      } catch {
        // 已关闭
      }

      socket.destroy();
    };

    upstream.addEventListener("open", () => {
      upstreamOpen = true;
      // Playwright 只开 setAutoAttach，不会收到 targetInfoChanged；代理自己开启 target 发现，
      // 才能感知「暂扣的空白窗口」何时加载出 URL（主界面启动初期就是空白，随后才导航到远程 Web UI）。
      upstream.send(JSON.stringify({ id: DISCOVER_COMMAND_ID, method: "Target.setDiscoverTargets", params: { discover: true } }));

      for (const text of pendingToUpstream.splice(0)) {
        upstream.send(text);
      }
    });
    upstream.addEventListener("message", (event) => {
      if (closed || typeof event.data !== "string") {
        return;
      }

      for (const text of filterUpstream(event.data, getTargetsIds)) {
        socket.write(encodeTextFrame(text));
      }
    });
    upstream.addEventListener("close", shutdown);
    upstream.addEventListener("error", shutdown);

    const parse = createFrameParser(
      (text) => {
        try {
          const message = JSON.parse(text) as { id?: number; method?: string };

          if (message.method === "Target.getTargets" && typeof message.id === "number") {
            getTargetsIds.add(message.id);
          }
        } catch {
          // 非 JSON 原样转发
        }

        if (upstreamOpen) {
          upstream.send(text);
        } else {
          pendingToUpstream.push(text);
        }
      },
      (payload) => {
        // pong：opcode 0xA，无掩码
        socket.write(Buffer.concat([Buffer.from([0x8a, payload.length]), payload]));
      },
      shutdown,
    );

    socket.on("data", parse);
    socket.on("close", shutdown);
    socket.on("error", shutdown);
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", () => resolveListen());
  });

  const port = (server.address() as { port: number }).port;

  return {
    endpoint: `http://127.0.0.1:${port}`,
    port,
    hiddenCount: () => held.size,
    async close(): Promise<void> {
      for (const socket of sockets) {
        socket.destroy();
      }

      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
