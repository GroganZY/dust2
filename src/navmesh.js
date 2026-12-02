// CS2 coordinates throughout: horizontal X/Y, vertical Z, in Hammer units.
const CELL_SIZE = 128;
const MAX_STEP_HEIGHT = 19;
const MAX_SUBSTEP = 4;
const EDGE_EPSILON = 1e-6;

function triangle(a, b, c) {
  const abx = b[0] - a[0];
  const aby = b[1] - a[1];
  const acx = c[0] - a[0];
  const acy = c[1] - a[1];
  const det = abx * acy - acx * aby;
  return { a, b, c, abx, aby, acx, acy, det };
}

function heightInside(area, x, y) {
  for (const t of area.triangles) {
    if (Math.abs(t.det) < EDGE_EPSILON) continue;
    const dx = x - t.a[0];
    const dy = y - t.a[1];
    const u = (dx * t.acy - dy * t.acx) / t.det;
    const v = (dy * t.abx - dx * t.aby) / t.det;
    if (u >= -EDGE_EPSILON && v >= -EDGE_EPSILON && u + v <= 1 + EDGE_EPSILON) {
      return t.a[2] + (t.b[2] - t.a[2]) * u + (t.c[2] - t.a[2]) * v;
    }
  }
  return null;
}

function foot(x, y, z, area) {
  return { x, y, z, area: area.id, region: area.region };
}

// Clamp horizontally, interpolating the real elevation on the boundary. This
// also works for the few polygons with coincident corners.
function project(area, x, y) {
  const height = heightInside(area, x, y);
  if (height !== null) return foot(x, y, height, area);
  let closest;
  let best = Infinity;
  const vertices = area.vertices;
  for (let i = 0; i < vertices.length; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % vertices.length];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lengthSq = dx * dx + dy * dy;
    const phase = lengthSq > 0 ? Math.min(1, Math.max(0, ((x-a[0])*dx + (y-a[1])*dy) / lengthSq)) : 0;
    const px = a[0] + dx * phase;
    const py = a[1] + dy * phase;
    const distance = (x-px)**2 + (y-py)**2;
    if (distance < best) {
      best = distance;
      closest = foot(px, py, a[2] + (b[2]-a[2])*phase, area);
    }
  }
  return closest;
}

function cellKey(x, y) {
  return x + ',' + y;
}

export function createNavMesh(data) {
  const cells = new Map();
  const areas = new Map();
  for (const [id, regionId, vertexIds, links] of data.areas) {
    const vertices = vertexIds.map(index => data.vertices[index]);
    const mins = [0, 1, 2].map(axis => Math.min(...vertices.map(p => p[axis])));
    const maxs = [0, 1, 2].map(axis => Math.max(...vertices.map(p => p[axis])));
    const triangles = [];
    for (let i = 1; i < vertices.length - 1; i++) {
      triangles.push(triangle(vertices[0], vertices[i], vertices[i+1]));
    }
    const area = { id, region: data.regions[regionId].id, vertices, links, mins, maxs, triangles };
    areas.set(id, area);
    for (let x = Math.floor(mins[0]/CELL_SIZE); x <= Math.floor(maxs[0]/CELL_SIZE); x++) {
      for (let y = Math.floor(mins[1]/CELL_SIZE); y <= Math.floor(maxs[1]/CELL_SIZE); y++) {
        const key = cellKey(x, y);
        if (!cells.has(key)) cells.set(key, []);
        cells.get(key).push(area);
      }
    }
  }
  for (const area of areas.values()) {
    area.adjacent = area.links.map(id => areas.get(id)).filter(Boolean);
  }

  function columnAt(x, y) {
    return cells.get(cellKey(Math.floor(x/CELL_SIZE), Math.floor(y/CELL_SIZE))) ?? [];
  }

  function locate({ x, y, z = 0 }) {
    let closest = null;
    let best = Infinity;
    for (const area of columnAt(x, y)) {
      const height = heightInside(area, x, y);
      if (height !== null && Math.abs(height-z) < best) {
        best = Math.abs(height-z);
        closest = foot(x, y, height, area);
      }
    }
    return closest;
  }

  // A landing follows gravity straight down. Adjacent streets and overhead
  // walkways may be closer in 3D, especially below the A platform.
  function groundBelow({ x, y, z }) {
    let highest = null;
    for (const area of columnAt(x, y)) {
      const height = heightInside(area, x, y);
      if (height !== null && height <= z + EDGE_EPSILON && (!highest || height > highest.z)) {
        highest = foot(x, y, height, area);
      }
    }
    return highest;
  }

  function nearest({ x, y, z = 0 }) {
    let closest = locate({ x, y, z });
    let best = closest ? (closest.z-z)**2 : Infinity;
    for (const area of areas.values()) {
      const dx = Math.max(area.mins[0]-x, x-area.maxs[0], 0);
      const dy = Math.max(area.mins[1]-y, y-area.maxs[1], 0);
      const dz = Math.max(area.mins[2]-z, z-area.maxs[2], 0);
      if (dx*dx + dy*dy + dz*dz >= best) continue;
      const f = project(area, x, y);
      const distance = (x-f.x)**2 + (y-f.y)**2 + (z-f.z)**2;
      if (distance < best) {
        closest = f;
        best = distance;
      }
    }
    return closest;
  }

  // Keep the current layer when crossing an edge. The directional links
  // distinguish adjacent streets from the roofs or tunnels directly above.
  function advance(p, dx, dy) {
    const current = areas.get(p.area);
    const x = p.x + dx;
    const y = p.y + dy;
    const z = heightInside(current, x, y);
    if (z !== null) return foot(x, y, z, current);

    const next = [current, ...current.adjacent];
    // A short step can span a tiny triangle at a junction.
    for (const neighbor of current.adjacent) {
      const mid = heightInside(neighbor, p.x + dx/2, p.y + dy/2);
      if (mid !== null && Math.abs(mid-p.z) <= MAX_STEP_HEIGHT) {
        for (const area of neighbor.adjacent) {
          if (!next.includes(area)) next.push(area);
        }
      }
    }
    let result = p;
    let distance = dx*dx + dy*dy;
    const maxTravelSq = distance + 0.002;
    for (const area of next) {
      const f = project(area, x, y);
      if (Math.abs(f.z-p.z) > MAX_STEP_HEIGHT) continue;
      if ((f.x-p.x)**2 + (f.y-p.y)**2 > maxTravelSq) continue;
      const error = (x-f.x)**2 + (y-f.y)**2;
      if (error + 1e-10 < distance) {
        result = f;
        distance = error;
        if (error < 1e-10) break;
      }
    }
    return result;
  }

  function move(position, dx, dy) {
    let p = areas.has(position.area) ? position : nearest(position);
    const distance = Math.hypot(dx, dy);
    if (!p || !Number.isFinite(distance) || distance === 0) return p;
    const steps = Math.ceil(distance / MAX_SUBSTEP);
    for (let i = 0; i < steps; i++) {
      const next = advance(p, dx/steps, dy/steps);
      if (next === p) break;
      p = next;
    }
    return p;
  }

  return {
    locate, nearest, groundBelow, move,
    elevation: (x, y, z = 0) => locate({ x, y, z })?.z ?? null,
    regions: data.regions,
    landmarks: data.landmarks,
    areaCount: areas.size,
  };
}
