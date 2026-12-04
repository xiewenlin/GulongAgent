// Viewport adapter: basketikun/infinite-canvas canvas-view.ts, MIT.
// Exact source revision and license: public/licenses/infinite-canvas.txt.
export const CARD = { w: 194, h: 80 };
export const worldAt = (view, point) => ({ x: (point.x - view.x) / view.k, y: (point.y - view.y) / view.k });
export function zoomAt(view, scale, point, target = point) {
  const k = Math.max(0.05, Math.min(5, scale)), anchor = worldAt(view, point);
  return { x: target.x - anchor.x * k, y: target.y - anchor.y * k, k };
}
export const PLAN_DAY_LABELS = Object.freeze(["周一", "周二", "周三", "周四", "周五", "周六", "周日"]);
const slotPattern = /^w([1-4])(?:d([1-7]))?$/;
export function slotLabel(id) {
  if (id === "month") return "月度计划";
  const [, w, d] = slotPattern.exec(id) || [];
  return d ? "第" + w + "周 · " + PLAN_DAY_LABELS[Number(d) - 1] : w ? "第" + w + "周" : "计划模块";
}
export function slotPosition(n) {
  if (n.position && Number.isFinite(n.position.x) && Number.isFinite(n.position.y)) return n.position;
  if (n.id === "month") return { x: 369, y: 0 };
  const [, w, d] = slotPattern.exec(n.id) || [];
  return { x: ((Number(w) || 1) - 1) * 246 + (d ? 20 : 0), y: 124 + (Number(d) || 0) * 104 };
}
export function fitNodes(points, width, height) {
  if (!points.length || width <= 0 || height <= 0) return { x: 12, y: 12, k: 1 };
  const minX = Math.min(...points.map(p => p.x)), minY = Math.min(...points.map(p => p.y));
  const maxX = Math.max(...points.map(p => p.x)) + CARD.w, maxY = Math.max(...points.map(p => p.y)) + CARD.h;
  // Fitting is permitted to zoom farther out than ordinary user-controlled zoom for far-flung nodes.
  const k = Math.max(0.00001, Math.min((width - 24) / (maxX - minX), (height - 24) / (maxY - minY), 1));
  return { k, x: (width - (maxX - minX) * k) / 2 - minX * k, y: (height - (maxY - minY) * k) / 2 - minY * k };
}
