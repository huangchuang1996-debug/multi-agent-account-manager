// sync-server HTTP/WS client — aligned with sync-server/src/lib.rs routes.
export class SyncApi {
  constructor(baseUrl) {
    this.base = baseUrl.replace(/\/+$/, "");
    this.token = null;
    this.deviceId = null;
    this.username = null;
  }
  async req(method, path, body, authed = true) {
    const headers = {};
    if (body !== undefined) headers["content-type"] = "application/json";
    if (authed && this.token) headers["authorization"] = `Bearer ${this.token}`;
    const resp = await fetch(this.base + path, {
      method, headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await resp.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    if (!resp.ok) {
      const err = new Error(data?.message || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.code = data?.error;
      throw err;
    }
    return data;
  }
  async health() { return this.req("GET", "/health", undefined, false); }
  async login(username, password, deviceName) {
    const data = await this.req("POST", "/v1/auth/login", { username, password, deviceName, platform: "web" }, false);
    this.token = data.accessToken;
    this.deviceId = data.deviceId;
    this.username = data.username || username;
    return data;
  }
  async register(username, password, deviceName, inviteCode) {
    const data = await this.req("POST", "/v1/auth/register", { username, password, deviceName, inviteCode, platform: "web" }, false);
    this.token = data.accessToken;
    this.deviceId = data.deviceId;
    this.username = data.username || username;
    return data;
  }
  async listDevices() { return (await this.req("GET", "/v1/auth/devices")).devices; }
  async revokeDevice(deviceId) { return this.req("DELETE", `/v1/auth/devices/${deviceId}`); }
  async logout() {
    try { await this.req("POST", "/v1/auth/logout", {}); } finally { this.token = null; }
  }
  async getSnapshot() { return this.req("GET", "/v1/snapshot"); }
  async putSnapshot(payload, expectedRevision) {
    return this.req("PUT", "/v1/snapshot", { payload, expectedRevision });
  }
  async getEvents(since = 0, limit = 200) {
    return this.req("GET", `/v1/events?since=${since}&limit=${limit}`);
  }
  async postEvents(events) {
    return this.req("POST", "/v1/events", { events });
  }
  async getProject(profile) { return this.req("GET", `/v1/projects/${profile}`); }
  async putProject(profile, expectedRevision, channel, ciphertext) {
    return this.req("PUT", `/v1/projects/${profile}`, { expectedRevision, channel, ciphertext });
  }
  async getBlob(sha256) {
    const resp = await fetch(`${this.base}/v1/blobs/${sha256}`, {
      headers: { authorization: `Bearer ${this.token}` },
    });
    if (!resp.ok) throw new Error(`blob HTTP ${resp.status}`);
    return new Uint8Array(await resp.arrayBuffer());
  }
  wsUrl() {
    const u = new URL(this.base);
    u.protocol = u.protocol === "https:" ? "wss:" : "ws:";
    u.pathname = "/v1/ws";
    u.search = `?token=${encodeURIComponent(this.token)}`;
    return u.toString();
  }
}
