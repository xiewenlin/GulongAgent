import test from "node:test";
import assert from "node:assert/strict";
import { CARD, fitNodes, slotLabel, slotPosition, worldAt, zoomAt } from "../../src/components/kanban-plan-geometry.mjs";

test("plan canvas zoom and two-finger translation keep the intended world point under the pointer", () => {
  const view = { x: 377, y: -112, k: 1.25 }, start = { x: 221, y: 90 }, end = { x: 180, y: 34 };
  const expected = worldAt(view, start), next = worldAt(zoomAt(view, 2.4, start, end), end);
  assert.ok(Math.abs(expected.x - next.x) < 1e-9 && Math.abs(expected.y - next.y) < 1e-9);
});
test("full canvas fit contains all twenty-five modules, including a far-away saved position, at 320px", () => {
  const nodes = [{id:"month"}];
  for (let w = 1; w <= 4; ++w) {
    nodes.push({ id: "w" + w });
    for (let d = 1; d <= 5; ++d) nodes.push({ id: "w" + w + "d" + d });
  }
  nodes[2].position = {x:-999999,y:999999};
  const points = nodes.map(slotPosition), v = fitNodes(points, 320, 380);
  for (const p of points) {
    assert.ok(v.x + p.x*v.k >= 11 && v.y + p.y*v.k >= 11);
    assert.ok(v.x + (p.x+CARD.w)*v.k <= 309 && v.y + (p.y+CARD.h)*v.k <= 369);
  }
  assert.equal(slotLabel("w2d3"), "第2周 · 周三");
});
