import { describe, expect, it } from "vitest";
import { defaultProps, identity, localTransform, compose, toNode, propsText, type DesignNode, type Rigid } from "../../../../src/plugins/builtin/design/model";
import {
  addBone, boneWorlds, connectToParent, emptyRig, extendBone, followBones, followersOf, isConnected, mergeIntoParent, mirrorBones, mirroredName,
  nearestBone, removeBone, reparentBone, subdivideBone, tailOf, withBone, type Rig,
} from "../../../../src/plugins/builtin/design/rig";

const close = (a: number, b: number) => expect(a).toBeCloseTo(b, 6);

describe("rig", () => {
  it("places child bones in their parent's coordinates", () => {
    const arm = addBone(emptyRig(), null, { x: 10, y: 10 }, { x: 110, y: 10 }, "Upper");
    const fore = addBone(arm.rig, arm.id, { x: 110, y: 10 }, { x: 110, y: 60 }, "Lower");
    const child = fore.rig.bones.find((b) => b.id === fore.id)!;
    close(child.x, 100);
    close(child.y, 0);
    close(child.rotation, 90);
    const turned = withBone(fore.rig, arm.id, { rotation: 90 });
    const tail = tailOf(boneWorlds(turned).get(fore.id)!, child.length);
    close(tail.x, -40);
    close(tail.y, 110);
  });

  it("keeps bones where they are when their parent goes", () => {
    const a = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 50, y: 0 });
    const b = addBone(a.rig, a.id, { x: 50, y: 0 }, { x: 50, y: 50 });
    const before = boneWorlds(b.rig).get(b.id)!;
    const after = boneWorlds(removeBone(b.rig, a.id)).get(b.id)!;
    close(after.origin.x, before.origin.x);
    close(after.origin.y, before.origin.y);
    close(after.angle, before.angle);
    expect(reparentBone(b.rig, a.id, b.id)).toBeNull();
    expect(nearestBone(b.rig, { x: 52, y: 30 })).toBe(b.id);
  });

  it("moves layers with their bones", () => {
    const frame: Rigid = { origin: { x: 100, y: 0 }, angle: 0 };
    const rig = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 100, y: 0 });
    const layer = { x: 0, y: -5, width: 100, height: 10, rotation: 0 };
    const world = compose(frame, localTransform(layer));
    const moved = followBones(frame, boneWorlds(rig.rig), boneWorlds(withBone(rig.rig, rig.id, { rotation: 90 })),
      [{ id: 1, bone: rig.id, world, parentWorld: frame, width: 100, height: 10 }]).get(1)!;
    close(moved.rotation, 90);
    // The box turns around its center: its center ends up on the bone, 50 below the head.
    close(moved.x + moved.width / 2, 0);
    close(moved.y + moved.height / 2, 50);
  });

  it("finds the layers on a frame's bones", () => {
    const { rig, id } = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 10, y: 0 });
    const node = (fields: Partial<DesignNode>, props = {}): DesignNode => ({
      id: 0, parentId: null, kind: "rect", name: "", z: 1, x: 0, y: 0, width: 10, height: 10, rotation: 0, url: null, thumb: null,
      ...fields, props: { ...defaultProps(fields.kind ?? "rect"), ...props },
    });
    const nodes = [
      node({ id: 1, kind: "frame" }, { rig }),
      node({ id: 2, kind: "group", parentId: 1 }, { bone: id }),
      node({ id: 3, parentId: 2 }, { bone: id }),
      node({ id: 4, parentId: 1 }, { bone: "gone" }),
    ];
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const found = followersOf(1, {
      node: (n) => (n === null ? undefined : byId.get(n)),
      children: (p) => nodes.filter((n) => n.parentId === p).map((n) => n.id),
      world: () => identity,
    });
    expect(found.map((f) => f.id)).toEqual([2]);
  });

  it("survives a round trip through the props column", () => {
    const { rig, id } = addBone(emptyRig(), null, { x: 1, y: 2 }, { x: 3, y: 4 });
    const props = { ...defaultProps("frame"), rig, bone: id };
    const back = toNode({ id: 1, kind: "frame", props: propsText(props) });
    expect(back.props.rig).toEqual(rig);
    expect(back.props.bone).toBe(id);
    expect(toNode({ id: 2, kind: "rect", props: "{}" }).props.rig).toBeNull();
  });

  const tailIn = (rig: Rig, id: string) => tailOf(boneWorlds(rig).get(id)!, rig.bones.find((b) => b.id === id)!.length);

  it("subdivides, extends, connects and merges bones in place", () => {
    const a = addBone(emptyRig(), null, { x: 0, y: 0 }, { x: 90, y: 0 });
    const hand = addBone(a.rig, a.id, { x: 90, y: 0 }, { x: 90, y: 20 });
    const cut = subdivideBone(hand.rig, a.id, 3);
    expect(cut.ids).toHaveLength(3);
    close(tailIn(cut.rig, cut.ids[2]).x, 90);
    close(tailIn(cut.rig, hand.id).y, 20);
    expect(cut.rig.bones.find((b) => b.id === hand.id)!.parent).toBe(cut.ids[2]);

    const merged = mergeIntoParent(cut.rig, cut.ids[2]);
    close(tailIn(merged, cut.ids[1]).x, 90);
    close(tailIn(merged, hand.id).y, 20);

    const long = extendBone(a.rig, a.id);
    close(tailIn(long.rig, long.id).x, 180);

    const loose = addBone(a.rig, a.id, { x: 120, y: 30 }, { x: 150, y: 30 });
    expect(isConnected(loose.rig, loose.rig.bones.find((b) => b.id === loose.id)!)).toBe(false);
    const joined = connectToParent(loose.rig, loose.id);
    close(boneWorlds(joined).get(loose.id)!.origin.x, 90);
  });

  it("mirrors a limb across a line", () => {
    const spine = addBone(emptyRig(), null, { x: 50, y: 100 }, { x: 50, y: 0 }, "Spine");
    const arm = addBone(spine.rig, spine.id, { x: 50, y: 20 }, { x: 80, y: 40 }, "Arm Left");
    const copy = mirrorBones(arm.rig, arm.id, 50);
    const id = copy.ids.get(arm.id)!;
    const bone = copy.rig.bones.find((b) => b.id === id)!;
    expect(bone.name).toBe("Arm Right");
    expect(bone.parent).toBe(spine.id);
    close(tailIn(copy.rig, id).x, 20);
    close(tailIn(copy.rig, id).y, 40);
    expect(mirroredName("Leg.l")).toBe("Leg.r");
    expect(mirroredName("Tail")).toBe("Tail mirrored");
  });
});
