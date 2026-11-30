import { ObjectId } from "mongodb";
import { createRoute, z } from "@hono/zod-openapi";

const response = z.object({ ok: z.literal(true), readAt: z.iso.datetime(), unread: z.number().int().nonnegative(), updatedCount: z.number().int().nonnegative() });

// Account identity always comes from authentication, never request data. Reading
// a notification only acknowledges it; it does not delete business/audit history.
export function registerNotificationReadRoutes(app, { authenticate, requireTrustedMutation, getCollection, now = () => new Date() }) {
  const authorize = async (c) => {
    c.header("Cache-Control", "private, no-store, max-age=0");
    const rejected = requireTrustedMutation(c);
    if (rejected) return { error: rejected };
    return authenticate(c);
  };
  app.openapi(createRoute({ method: "post", path: "/api/account/notifications/read-all", tags: ["Account"],
    summary: "将当前账号的全部消息标记已读",
    description: "仅处理当前认证账号的未读消息，不受列表分页限制；不删除历史记录，不处理其他用户消息。请求期间新产生的消息保留未读。可安全重复调用。",
    responses: { 200: { description: "已读完成及剩余未读数量", content: { "application/json": { schema: response } } },
      401: { description: "未登录" }, 403: { description: "请求来源不受信任" } },
  }), async (c) => {
    const auth = await authorize(c); if (auth.error) return auth.error;
    const ownerId = new ObjectId(auth.user.id), readAt = now();
    const notifications = await getCollection("notifications");
    const result = await notifications.updateMany({ ownerId, readAt: null,
      $or: [{ createdAt: { $lte: readAt } }, { createdAt: { $exists: false } }] }, { $set: { readAt } });
    const unread = await notifications.countDocuments({ ownerId, readAt: null });
    return c.json({ ok: true, readAt: readAt.toISOString(), unread, updatedCount: result.modifiedCount });
  });
  app.post("/api/account/notifications/:id/read", async (c) => {
    const auth = await authorize(c); if (auth.error) return auth.error;
    const id = c.req.param("id");
    const missing = () => c.json({ code: "NOTIFICATION_NOT_FOUND", message: "消息不存在" }, 404);
    if (!ObjectId.isValid(id)) return missing();
    const ownerId = new ObjectId(auth.user.id), readAt = now();
    const notifications = await getCollection("notifications");
    const filter = { _id: new ObjectId(id), ownerId };
    const result = await notifications.updateOne({ ...filter, readAt: null }, { $set: { readAt } });
    const record = result.matchedCount ? { readAt } : await notifications.findOne(filter, { projection: { readAt: 1 } });
    if (!record) return missing();
    return c.json({ ok: true, readAt: new Date(record.readAt).toISOString(),
      unread: await notifications.countDocuments({ ownerId, readAt: null }), updatedCount: result.modifiedCount });
  });
}
