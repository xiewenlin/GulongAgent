import { z } from "@hono/zod-openapi";
import { hashOpaqueToken } from "./security.js";

export const H3_ACCOUNT_BINDING_HEADER = "X-Gulong-Account-Binding";
const path = "/api/h3/tasks/dispatch-status";
const nodeId = z.string().regex(/^[A-Za-z0-9._:-]{12,160}$/);
const response = z.object({
  ok: z.literal(true),
  protocol: z.literal("gulong-h3-dispatch-status/v1"),
  service: z.literal("gulong-h3-shared"),
  node_id: nodeId,
  claim_identity: z.literal("authorized"),
  website_dispatch_opened: z.null(),
  last_seen_at: z.iso.datetime().nullable(),
});
const errors = z.object({ code: z.string(), message: z.string() });
const json = (description, schema = errors) => ({ description, content: { "application/json": { schema } } });

// Deliberately NOT the claim authenticator: it can update lastUsedAt and
// records mismatch audits. Preflight must never touch queue or presence state.
export function registerH3DispatchStatusRoute(app, { getCollection }) {
  app.get(path, async (c) => {
    c.header("Cache-Control", "private, no-store, max-age=0");
    const fail = (status, code, message) => c.json({ code, message }, status);
    const token = (c.req.header(H3_ACCOUNT_BINDING_HEADER) || "").trim();
    if (!/^gab_[A-Za-z0-9_-]{40,196}$/.test(token)) {
      return fail(401, "ACCOUNT_BINDING_REQUIRED", "请先在已激活的桌面端绑定古龙官网账号");
    }
    const query = c.req.queries();
    const id = query.node_id?.[0];
    if (Object.keys(query).length !== 1 || query.node_id?.length !== 1 || !nodeId.safeParse(id).success) {
      return fail(400, "INVALID_NODE_ID", "请提供唯一且完整的当前节点 ID");
    }
    try {
      const tokenHash = hashOpaqueToken(token, "h3-account-binding");
      const binding = await (await getCollection("nodeAccountBindings")).findOne({ tokenHash }, {
        projection: { _id: 0, nodeId: 1, userId: 1, status: 1, revokedAt: 1, lastSeenAt: 1 }, maxTimeMS: 3000,
      });
      // Current unbind/rebind erases or replaces the old hash. There is no
      // authenticated way to distinguish that old token from an unknown one.
      if (!binding || binding.status !== "active" || binding.revokedAt != null) {
        return fail(401, "INVALID_ACCOUNT_BINDING", "账号绑定无效、已解绑或被替换，请在桌面端检查绑定");
      }
      if (id !== binding.nodeId) return fail(403, "NODE_BINDING_MISMATCH", "当前节点与账号绑定不一致");
      const user = binding.userId && await (await getCollection("users")).findOne({ _id: binding.userId, status: "active" }, {
        projection: { _id: 1 }, maxTimeMS: 3000,
      });
      if (!user) return fail(403, "BOUND_ACCOUNT_UNAVAILABLE", "节点绑定的官网账号当前不可用，请联系管理员");
      const lastSeen = binding.lastSeenAt instanceof Date && Number.isFinite(+binding.lastSeenAt) && +binding.lastSeenAt <= Date.now()
        ? binding.lastSeenAt.toISOString() : null;
      return c.json({
        ok: true, protocol: "gulong-h3-dispatch-status/v1", service: "gulong-h3-shared",
        node_id: id, claim_identity: "authorized", website_dispatch_opened: null, last_seen_at: lastSeen,
      });
    } catch {
      return fail(503, "H3_DISPATCH_STATUS_UNAVAILABLE", "暂时无法验证官网绑定状态，请稍后重试");
    }
  });
  app.openAPIRegistry?.registerPath({
    method: "get", path, tags: ["MiniMax H3 Shared Nodes"], summary: "只读检查当前绑定节点的官网接单身份",
    description: "只读取当前绑定与账号；不更新心跳、持久限流或审计，不接单、不访问队列、不签发票据。authorized 仅表示身份入口通过，不能代表本机维护已解除、显卡可用、模型已验收或有匹配任务。website_dispatch_opened 固定 null，表示官网不能代读桌面端的本地开关。",
    security: [{ accountBinding: [] }], request: { query: z.object({ node_id: nodeId }) },
    responses: {
      200: json("当前节点绑定及所属账号有效", response),
      400: json("INVALID_NODE_ID：节点 ID 缺失、格式不对或查询参数重复"),
      401: json("ACCOUNT_BINDING_REQUIRED / INVALID_ACCOUNT_BINDING"),
      403: json("NODE_BINDING_MISMATCH / BOUND_ACCOUNT_UNAVAILABLE"),
      503: json("H3_DISPATCH_STATUS_UNAVAILABLE"),
    },
  });
}
