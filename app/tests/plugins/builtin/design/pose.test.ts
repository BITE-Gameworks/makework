import { describe, expect, it } from "vitest";
import { addCorner, deform, gridMesh, makeMesh, removeCorner, meshPieces, movePoint, paintWeights, rebind, weightsOf } from "../../../../src/plugins/builtin/design/mesh";
import { identity } from "../../../../src/plugins/builtin/design/model";
import { newAnimation, newParam, playedAnimation, poseRig, shownState, stateChanges, withKey, withoutKeys, withParamKey, withParamStates } from "../../../../src/plugins/builtin/design/pose";
import { sample } from "../../../../src/plugins/builtin/media/keyframes";
import { addBone, boneWorlds, emptyRig, readRig, withBone } from "../../../../src/plugins/builtin/design/rig";
import { frameTimes } from "../../../../src/plugins/builtin/design/rigExport";

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe("rig poses", () => {
  it("samples keys with easing and holds the ends", () => {
    const keys = [{ t: 0, v: 0, ease: "linear" as const }, { t: 1, v: 10, ease: "step" as const }, { t: 2, v: 20, ease: "smooth" as const }];
    close(sample(keys, -1)!, 0);
    close(sample(keys, 0.5)!, 5);
    close(sample(keys, 1.5)!, 10);
    close(sample(keys, 3)!, 20);
    expect(sample([], 1)).toBeUndefined();
  });

  it("plays bone keys and adds parameters on top", () => {
    const { rig, id } = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 10, y: 0 });
    let a = newAnimation(rig, "Wave");
    a = withKey(withKey(a, { kind: "bone", id, field: "rotation" }, 0, 0), { kind: "bone", id, field: "rotation" }, 1, 90, "linear");
    let p = newParam(rig, "Lean");
    p = withParamKey(p, 1, { [id]: { rotation: 30 } }, { [id]: { rotation: 0 } });
    const posed = poseRig({ ...rig, animations: [a], params: [p] }, { animation: a.id, time: 0.5, params: { [p.id]: 0.5 } });
    close(posed.rig.bones[0].rotation, 45 + 15);
    const atDefault = poseRig({ ...rig, params: [p] }, { animation: null, time: 0, params: {} });
    close(atDefault.rig.bones[0].rotation, 0);
    expect(withoutKeys(a, 1).tracks[0].keys).toHaveLength(1);
  });

  it("keys layer looks and keeps animations through the props column", () => {
    const { rig } = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 10, y: 0 });
    const a = withKey(newAnimation(rig), { kind: "layer", id: "layer-a", field: "visible" }, 0.5, 0, "step");
    const read = readRig(JSON.parse(JSON.stringify({ ...rig, animations: [a] })))!;
    const before = poseRig(read, { animation: a.id, time: 0.2, params: {} });
    const after = poseRig(read, { animation: a.id, time: 0.6, params: {} });
    expect(before.layers.get("layer-a")?.visible).toBe(false);
    expect(after.layers.get("layer-a")?.visible).toBe(false);
    expect(frameTimes({ ...a, length: 1, fps: 4, loop: true })).toEqual([0, 0.25, 0.5, 0.75]);
  });
});

describe("rig states", () => {
  const group = { node: (id: number | null) => (id === null ? undefined : ({ id, props: { visible: id === 11 } }) as never), children: () => [10, 11, 12] };

  it("switches a state group at keys, without blending between states", () => {
    const { rig } = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 10, y: 0 });
    let a = withKey(newAnimation(rig), { kind: "layer", id: "mouth", field: "state" }, 0, 0, "step");
    a = withKey(a, { kind: "layer", id: "mouth", field: "state" }, 1, 2, "step");
    const read = readRig(JSON.parse(JSON.stringify({ ...rig, animations: [a] })))!;
    expect(poseRig(read, { animation: a.id, time: 0.9, params: {} }).layers.get("mouth")?.state).toBe(0);
    expect(poseRig(read, { animation: a.id, time: 1, params: {} }).layers.get("mouth")?.state).toBe(2);
  });

  it("shows only the chosen state's layer", () => {
    expect(shownState(group, 1)).toBe(1);
    const changes = stateChanges(group, 1, 2);
    expect([...changes.keys()].sort()).toEqual([11, 12]);
    expect(changes.get(12)?.props?.visible).toBe(true);
    expect(changes.get(11)?.props?.visible).toBe(false);
  });

  it("shows the state of a parameter's nearest key", () => {
    const { rig } = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 10, y: 0 });
    const p = withParamStates(newParam(rig, "Mouth"), 1, { mouth: 2 }, { mouth: 0 });
    const read = readRig(JSON.parse(JSON.stringify({ ...rig, params: [p] })))!;
    const at = (v: number) => poseRig(read, { animation: null, time: 0, params: { [p.id]: v } }).layers.get("mouth")?.state;
    expect(at(0.2)).toBe(0);
    expect(at(0.7)).toBe(2);
  });
});

describe("rig meshes", () => {
  it("covers only cells that show the picture", () => {
    const grid = gridMesh(100, 50, 2, (x0) => x0 < 50);
    expect(grid.triangles.length / 3).toBe(2);
    expect(grid.points.length / 2).toBe(4);
  });

  it("stays put at its bind pose and bends with its bones", () => {
    const upper = addBone(emptyRig(), null, { x: 0, y: 5 }, { x: 50, y: 5 });
    const lower = addBone(upper.rig, upper.id, { x: 50, y: 5 }, { x: 100, y: 5 });
    const mesh = makeMesh(100, 10, 10, () => true, identity, lower.rig, [upper.id, lower.id]);
    const still = deform(mesh, boneWorlds(lower.rig), identity);
    still.forEach((v, i) => close(v, mesh.points[i]));
    const bent = deform(mesh, boneWorlds(withBone(lower.rig, lower.id, { rotation: 90 })), identity);
    const tip = mesh.points.findIndex((v, i) => i % 2 === 0 && v === 100 && mesh.points[i + 1] === 10);
    expect(bent[tip]).toBeLessThan(60);
    expect(bent[tip + 1]).toBeGreaterThan(40);
    expect(meshPieces(mesh, still, 100, 10)).toHaveLength(mesh.triangles.length / 3);
  });

  it("follows a resize, and rebinding keeps its look", () => {
    const upper = addBone(emptyRig(), null, { x: 0, y: 5 }, { x: 50, y: 5 });
    const lower = addBone(upper.rig, upper.id, { x: 50, y: 5 }, { x: 100, y: 5 });
    const mesh = makeMesh(100, 10, 10, () => true, identity, lower.rig, [upper.id, lower.id]);
    const doubled = deform(mesh, boneWorlds(lower.rig), identity, [2, 2]);
    doubled.forEach((v, i) => close(v, mesh.points[i] * 2));
    const bentRig = withBone(lower.rig, lower.id, { rotation: 40 });
    const shown = deform(mesh, boneWorlds(bentRig), identity);
    const rebound = rebind(mesh, bentRig, identity, [1, 1]);
    deform(rebound, boneWorlds(bentRig), identity).forEach((v, i) => close(v, shown[i]));
    expect(rebound.uv).toEqual(mesh.points);
  });

  it("moves corners over a still picture and paints weights that add up to 1", () => {
    const { rig, id } = addBone(emptyRig(), null, { x: 0, y: 5 }, { x: 100, y: 5 });
    const other = addBone(rig, null, { x: 0, y: 50 }, { x: 100, y: 50 });
    const mesh = makeMesh(100, 10, 10, () => true, identity, other.rig, [id]);
    const moved = movePoint(mesh, 1, { x: mesh.points[2] + 2, y: mesh.points[3] + 1 });
    close(moved.uv![2], mesh.points[2] + 2);
    close(moved.uv![3], mesh.points[3] + 1);
    const painted = paintWeights(mesh, other.rig, other.id, { x: 0, y: 0 }, 30, 0.5);
    expect(painted.bones).toContain(other.id);
    const w = weightsOf(painted, other.id);
    expect(w[0]).toBeGreaterThan(0.3);
    for (let k = 0; k < painted.points.length / 2; k++) close(painted.weights[k * 4 + 1] + painted.weights[k * 4 + 3], 1);
  });

  it("plays the picked animation, or the first, or none", () => {
    const a = newAnimation(emptyRig(), "Idle");
    const b = { ...newAnimation({ bones: [], animations: [a] }, "Walk") };
    expect(playedAnimation({ bones: [], animations: [a, b] })?.id).toBe(a.id);
    expect(playedAnimation({ bones: [], animations: [a, b], autoplay: b.id })?.id).toBe(b.id);
    expect(playedAnimation({ bones: [], animations: [a, b], autoplay: null })).toBeUndefined();
  });

  it("adds corners inside triangles and on edges, and removes them again", () => {
    const { rig, id } = addBone(emptyRig(), null, { x: 0, y: 5 }, { x: 100, y: 5 });
    const mesh = makeMesh(20, 10, 2, () => true, identity, rig, [id]);
    const area = (m: typeof mesh) => {
      let total = 0;
      for (let t = 0; t < m.triangles.length; t += 3) {
        const [a, b, c] = m.triangles.slice(t, t + 3).map((k) => ({ x: m.points[k * 2], y: m.points[k * 2 + 1] }));
        total += Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
      }
      return total;
    };
    const inside = addCorner(mesh, { x: 3, y: 4 })!;
    expect(inside.points.length).toBe(mesh.points.length + 2);
    expect(inside.triangles.length).toBe(mesh.triangles.length + 6);
    close(area(inside), 200);
    const onEdge = addCorner(mesh, { x: 5, y: 0 })!;
    close(area(onEdge), 200);
    expect(addCorner(mesh, { x: 50, y: 50 })).toBeNull();
    const back = removeCorner(inside, inside.points.length / 2 - 1)!;
    expect(back.triangles.length).toBe(mesh.triangles.length);
    close(area(back), 200);
    const corner = removeCorner(mesh, 0)!;
    expect(corner.points.length).toBe(mesh.points.length - 2);
    expect(Math.max(...corner.triangles)).toBeLessThan(corner.points.length / 2);
  });
});
