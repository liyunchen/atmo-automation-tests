import { describe, expect, it } from "vitest";
import { handleManagedOutgoingMediaHttpRequest } from "./managed-image-attachments.js";

function mk(method: string, url: string, origin?: string) {
  const headers: Record<string, string> = {};
  const req: any = { method, url, headers: origin ? { origin } : {}, socket: {} };
  const res: any = {
    statusCode: 200, headers, writableEnded: false, body: "",
    setHeader(k: string, v: string) { headers[k.toLowerCase()] = String(v); },
    removeHeader(k: string) { delete headers[k.toLowerCase()]; },
    getHeader(k: string) { return headers[k.toLowerCase()]; },
    end(b?: string) { this.body = b ?? ""; this.writableEnded = true; },
  };
  return { req, res };
}
const ID = "11111111-1111-4111-8111-111111111111";
const URLP = `/api/chat/media/outgoing/${encodeURIComponent("agent:main:webchat:dm:1")}/${ID}/full`;
const opts: any = { auth: { mode: "token", token: "x" }, stateDir: "/tmp/zz-nostate" };

describe("CORS contract (real handler)", () => {
  it("HTMLCORS-002 OPTIONS preflight", async () => {
    const { req, res } = mk("OPTIONS", URLP, "https://web.example.test");
    expect(await handleManagedOutgoingMediaHttpRequest(req, res, opts)).toBe(true);
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBe("https://web.example.test");
    expect(res.headers["access-control-allow-credentials"]).toBe("true");
    expect(res.headers["access-control-allow-methods"]).toBe("GET, HEAD, OPTIONS");
    expect(res.headers["access-control-allow-headers"]).toBe("Authorization");
    expect(res.headers["access-control-max-age"]).toBe("86400");
  });
  it("HTMLCORS-003 OPTIONS without Origin has no ACAO", async () => {
    const { req, res } = mk("OPTIONS", URLP);
    await handleManagedOutgoingMediaHttpRequest(req, res, opts);
    expect(res.statusCode).toBe(204);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });
  it("HTMLCORS-004 POST/PUT/DELETE 405", async () => {
    for (const m of ["POST", "PUT", "DELETE"]) {
      const { req, res } = mk(m, URLP, "https://web.example.test");
      await handleManagedOutgoingMediaHttpRequest(req, res, opts);
      expect(res.statusCode).toBe(405);
      expect(res.headers["allow"]).toContain("GET");
    }
  });
  it("HTMLCORS-005 invalid ticket does not leak content", async () => {
    const { req, res } = mk("GET", URLP + "?mediaTicket=bogus", "https://web.example.test");
    await handleManagedOutgoingMediaHttpRequest(req, res, opts);
    console.log("GET invalid ticket ->", res.statusCode, JSON.stringify(res.body).slice(0, 80));
    expect([401, 403, 404]).toContain(res.statusCode);
    expect(res.body).not.toContain("<html");
  });
});
