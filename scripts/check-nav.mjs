import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createNavMesh } from '../src/navmesh.js';

const data = JSON.parse(readFileSync(new URL('../assets/nav-data.json', import.meta.url), 'utf8'));
const nav = createNavMesh(data);
const areas = new Map(data.areas.map(([id, , corners, links]) => [
  id, { corners: corners.map(index => data.vertices[index]), links }
]));

function centerOf(area) {
  const axisMean = axis => area.corners.reduce((sum, corner) => sum + corner[axis], 0) / area.corners.length;
  return { x: axisMean(0), y: axisMean(1), z: axisMean(2) };
}

// Return an actual shared walkable edge midpoint. Some large polygons share a
// single edge with several smaller triangles, so matching vertex IDs misses
// valid junctions such as the route connecting Catwalk to the central street.
function sharedEdge(a, b) {
  for (let i = 0; i < a.corners.length; i++) {
    const p = a.corners[i];
    const q = a.corners[(i + 1) % a.corners.length];
    const dx = q[0] - p[0];
    const dy = q[1] - p[1];
    const length = Math.hypot(dx, dy);
    if (length < 0.05) continue;
    const lineDistance = v => Math.abs((v[0] - p[0])*dy - (v[1] - p[1])*dx) / length;
    const along = v => ((v[0] - p[0])*dx + (v[1] - p[1])*dy) / (length * length);
    for (let j = 0; j < b.corners.length; j++) {
      const s = b.corners[j];
      const t = b.corners[(j + 1) % b.corners.length];
      if (lineDistance(s) > 0.04 || lineDistance(t) > 0.04) continue;
      const u = along(s);
      const v = along(t);
      const lo = Math.max(0, Math.min(u, v));
      const hi = Math.min(1, Math.max(u, v));
      if ((hi - lo) * length < 0.5) continue;
      const mid = (lo + hi) / 2;
      const z1 = p[2] + (q[2] - p[2]) * mid;
      const z2 = s[2] + (t[2] - s[2]) * (mid - u) / (v - u);
      if (Math.abs(z1 - z2) < 18.1) return { x: p[0] + mid*dx, y: p[1] + mid*dy };
    }
  }
  return null;
}

const spawn = data.landmarks.find(l => l.id === 't-spawn');
const queue = [spawn.area];
const previous = new Map([[spawn.area, null]]);
for (let i = 0; i < queue.length; i++) {
  const here = queue[i];
  for (const next of areas.get(here).links) {
    if (previous.has(next)) continue;
    const crossing = sharedEdge(areas.get(here), areas.get(next));
    if (crossing) {
      previous.set(next, { from: here, crossing });
      queue.push(next);
    }
  }
}

let traversals = 0;
for (const landmark of data.landmarks) {
  const route = [];
  let id = landmark.area;
  assert.ok(previous.has(id), 'No continuous route to ' + landmark.id);
  while (id !== spawn.area) {
    const edge = previous.get(id);
    route.push({ id, crossing: edge.crossing });
    id = edge.from;
  }
  let foot = nav.nearest(spawn.position);
  for (const edge of route.reverse()) {
    for (const target of [edge.crossing, centerOf(areas.get(edge.id))]) {
      foot = nav.move(foot, target.x - foot.x, target.y - foot.y);
      assert.ok(Math.hypot(target.x - foot.x, target.y - foot.y) < 0.13, 'Blocked crossing to area ' + edge.id);
    }
  }
  traversals += route.length;
}

// Known vertically stacked street and arcade at the same world XY.
const lower = nav.locate({ x: 382, y: 2069, z: -125 });
const upper = nav.locate({ x: 382, y: 2069, z: 100 });
assert.equal(lower.region, 'CTSpawn');
assert.equal(upper.region, 'ExtendedA');
assert.ok(upper.z - lower.z > 210);
assert.equal(nav.move(lower, 2, 0).region, lower.region);
assert.equal(nav.move(upper, 2, 0).region, upper.region);
assert.deepEqual(nav.groundBelow({ x: 382, y: 2069, z: 0 }), lower);
assert.deepEqual(nav.groundBelow({ x: 382, y: 2069, z: upper.z-1 }), lower);
assert.deepEqual(nav.groundBelow({ x: 382, y: 2069, z: upper.z }), upper);
assert.deepEqual(nav.groundBelow({ x: 382, y: 2069, z: upper.z+500 }), upper);
assert.equal(nav.groundBelow({ x: 382, y: 2069, z: lower.z-1 }), null);

// The two samples on T ramp share one polygon and have different floor heights.
const ramp = nav.groundBelow({ x: -1955.75, y: -320, z: 1000 });
const downhill = nav.groundBelow({ x: -1950.75, y: -315, z: 1000 });
assert.equal(ramp.area, downhill.area);
assert.equal(ramp.z, 56);
assert.ok(Math.abs(downhill.z - 54.0420354) < .001);

// A long outward step stops at the modeled pedestrian perimeter.
const edge = nav.nearest({ x: -22000, y: -712, z: 120 });
assert.equal(nav.groundBelow({ x: -22000, y: -712, z: 2400 }), null);
assert.equal(nav.groundBelow({ x: edge.x, y: edge.y, z: edge.z }).z, edge.z);
const clamped = nav.move(edge, -500, 0);
assert.ok(clamped.x >= Math.min(...data.vertices.map(v => v[0])) - 0.01);
console.log(nav.areaCount + ' polygons; ' + data.landmarks.length + ' landmarks; ' +
            traversals + ' route crossings verified; both levels and perimeter verified.');
