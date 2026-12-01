import { z } from "@hono/zod-openapi";
import { h3BindingRequired, h3BindingTokenFrom, h3NodeIdSchema, invalidH3Binding, readH3BoundNode } from "./h3-dispatch-status.js";

const path = "/api/h3/tasks/presence";
const protocol = "gulong-h3-node-presence/v1";
const MAX_BODY_BYTES = 1024;
const WRITE_INTERVAL_MS = 30_000;
const payload = z.object({ protocol: z.literal(protocol), node_id: h3NodeIdSchema }).strict();

async function readBody(c) {
  const stream = c.req.raw.body;
  if (!stream) return {};
  if (Number(c.req.header("Content-Length")) > MAX_BODY_BYTES) return { tooLarge: true };
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const reader = stream.getReader();
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES) {
        void reader.cancel().catch(() => {});
        return { tooLarge: true };
      }
      text += decoder.decode(value, { stream: true });
    }
    return { value: JSON.parse(text + decoder.decode()) };
  } catch {
    void reader.cancel().catch(() => {});
    return {};
  } finally { reader.releaseLock(); }
}

export function registerH3NodePresenceRoute(app, { getCollection, now = () => new Date() }) {
  app.post(path, async (c) => {
    c.header("Cache-Control", "private, no-store, max-age=0");
    const token = h3BindingTokenFrom(c);
    if (!token) return h3BindingRequired(c);
    const invalid = () => c.json({ code: "INVALID_H3_NODE_PRESENCE", message: "节点在线上报必须提供当前协议与绑定节点 ID" }, 400);
    if (c.req.header("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") return invalid();
    const input = await readBody(c);
    if (input.tooLarge) return c.json({ code: "H3_NODE_PRESENCE_TOO_LARGE", message: "节点在线上报不能超过 1 KB" }, 413);
    const parsed = payload.safeParse(input.value);
    if (!parsed.success) return invalid();

    try {
      const nodeId = parsed.data.node_id;
      const { error, bindings, binding, tokenHash } = await readH3BoundNode(c, { getCollection, token, nodeId, forPresence: true });
      if (error) return error;
      const instant = now();
      const cutoff = new Date(+instant - WRITE_INTERVAL_MS);
      if (binding.h3PresenceAt instanceof Date && binding.h3PresenceAt > cutoff) return c.body(null, 204);
      const identity = { _id: binding._id, tokenHash, nodeId, userId: binding.userId, status: "active", revokedAt: null };
      // This is the only mutation. Bind rotation/unbind fences an in-flight
      // heartbeat, and a concurrent fresh heartbeat wins the interval CAS.
      const result = await bindings.updateOne({
        ...identity, $or: [{ h3PresenceAt: null }, { h3PresenceAt: { $lte: cutoff } }],
      }, { $set: { h3PresenceAt: instant } });
      if (!result.matchedCount && !await bindings.findOne(identity, { projection: { _id: 1 }, maxTimeMS: 3000 })) {
        return invalidH3Binding(c);
      }
      return c.body(null, 204);
    } catch {
      return c.json({ code: "H3_NODE_PRESENCE_UNAVAILABLE", message: "暂时无法登记节点在线状态，请稍后重试" }, 503);
    }
  });
  app.openAPIRegistry?.registerPath({
    method: "post", path, tags: ["MiniMax H3 Shared Nodes"], summary: "登记已绑定 H3 节点的展示用在线心跳",
    description: "仅接受有效绑定令牌及同一节点的 JSON（最多 1 KB）。服务端时间只写入 h3PresenceAt，每节点绑定约 30 秒最多刷新一次，已就绪的客户端建议每 45 秒发送。不刷新旧领取/能力心跳，不访问队列、不验收模型、不签发票据，不代表 GPU 空闲或派单开放。无缓存。",
    security: [{ accountBinding: [] }],
    request: { body: { required: true, content: { "application/json": { schema: payload } } } },
    responses: {
      204: { description: "已登记或在 30 秒内合并，响应无正文" },
      400: { description: "INVALID_H3_NODE_PRESENCE：内容类型、协议、节点 ID 或 JSON 不符合约定" },
      401: { description: "ACCOUNT_BINDING_REQUIRED / INVALID_ACCOUNT_BINDING" },
      403: { description: "NODE_BINDING_MISMATCH / BOUND_ACCOUNT_UNAVAILABLE" },
      413: { description: "H3_NODE_PRESENCE_TOO_LARGE" },
      503: { description: "H3_NODE_PRESENCE_UNAVAILABLE" },
    },
  });
}
