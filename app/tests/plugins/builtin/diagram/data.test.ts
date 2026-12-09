// Diagram pages, shapes, connectors and rows through the plugin's plain writes.
import { describe, expect, it } from "vitest";
import { ApiClient } from "../../../../src/api/client";
import { MockTransport } from "../../../../src/mock/transport";
import { MockBackend } from "../../../../src/system/backend";
import { diagram } from "../../../../src/system/diagram";
import {
  addEdges, addPage, addRows, addShapes, listEdges, listPages, listRows, listShapes, removeEdges, removeRows, restoreEdges, restoreRows,
  updateEdges, updatePage, updateRows, updateShapes, type NewEdge,
} from "../../../../src/plugins/builtin/diagram/data";

function api() {
  const backend = new MockBackend();
  backend.load(diagram);
  return new ApiClient(new MockTransport(backend)).plugin("diagram");
}

const box = { x: 0, y: 0, w: 100, h: 50 };

describe("diagram data", () => {
  it("creates pages, containers and shapes, and validates parent containment", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Flow");
    const ids = await addShapes(client, pageId, [
      { ref: "group", kind: "container", x: 0, y: 0, w: 300, h: 180 },
      { parent_ref: "group", kind: "diamond", x: 20, y: 20, w: 100, h: 80, text: "Decision" },
    ]);
    expect((await listShapes(client, pageId)).map((shape) => [shape.id, shape.parentId, shape.text])).toEqual([
      [ids[0], null, ""], [ids[1], ids[0], "Decision"],
    ]);
    await expect(addShapes(client, pageId, [{ parent_id: ids[1], kind: "rect", ...box }])).rejects.toThrow(/container/);
    await expect(updateShapes(client, new Map([[ids[0], { parentId: ids[0] }]]))).rejects.toThrow(/inside itself/);
    await expect(updateShapes(client, new Map([[ids[1], { w: 0 }]]))).rejects.toThrow(/width and height must be positive/);
    await expect(addShapes(client, pageId, [{ kind: "rect", ...box, w: -1 }])).rejects.toThrow(/width and height must be positive/);
  });

  it("keeps connectors attached to shapes and hides/restores them", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Flow");
    const shapes = await addShapes(client, pageId, [{ kind: "rect", ...box }, { kind: "ellipse", ...box, x: 240 }]);
    const edges = await addEdges(client, pageId, [{ from_id: shapes[0], from_port: "e", to_id: shapes[1], to_port: "w", kind: "orthogonal" }]);
    await updateShapes(client, new Map([[shapes[0], { x: 20 }]]));
    const style = { stroke: "#123456", strokeWidth: 3, dash: true };
    await updateEdges(client, new Map([[edges[0], { toId: shapes[0], toPort: "n", style }]]));
    expect(await listEdges(client, pageId)).toEqual([expect.objectContaining({ fromId: shapes[0], toId: shapes[0], toPort: "n", kind: "orthogonal", style })]);
    await removeEdges(client, edges);
    expect(await listEdges(client, pageId)).toEqual([]);
    await restoreEdges(client, edges);
    expect(await listEdges(client, pageId)).toHaveLength(1);
  });

  it("keeps a label at each end of a connector", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Model");
    const shapes = await addShapes(client, pageId, [{ kind: "rect", ...box }, { kind: "rect", ...box, x: 240 }]);
    const ends: NewEdge = { from_id: shapes[0], from_port: "e", to_id: shapes[1], to_port: "w", kind: "straight" };
    const ids = await addEdges(client, pageId, [
      { ...ends, start_arrow: "er-mandatory-one", end_arrow: "er-many", start_label: "1", end_label: "0..*" },
      { ...ends },
    ]);
    const [labelled, plain] = await listEdges(client, pageId);
    expect(labelled).toMatchObject({ startArrow: "er-mandatory-one", endArrow: "er-many", startLabel: "1", endLabel: "0..*" });
    expect([plain.startLabel, plain.endLabel]).toEqual(["", ""]);
    await updateEdges(client, new Map([[ids[0], { endLabel: "many" }], [ids[1], { label: "uses" }]]));
    expect((await listEdges(client, pageId))[0].endLabel).toBe("many");
  });

  // A class's attributes and operations, a table's columns: rows of their own, that a connector can end on.
  it("keeps the rows of a structured shape, and connectors on a row", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Schema");
    const [users, orders, plain] = await addShapes(client, pageId, [
      { kind: "db-table", x: 0, y: 0, w: 200, h: 80, text: "users" },
      { kind: "db-table", x: 400, y: 0, w: 200, h: 80, text: "orders" },
      { kind: "rect", x: 0, y: 300, w: 100, h: 50 },
    ]);
    const [id, userId] = await addRows(client, [
      { shapeId: users, section: "columns", z: 1, name: "id", type: "int", marks: ["pk"] },
      { shapeId: orders, section: "columns", z: 1, name: "user_id", type: "int", marks: ["fk"] },
    ]);
    await expect(addRows(client, [{ shapeId: plain, section: "columns", name: "x" }])).rejects.toThrow(/class or a table/);
    const ends = { kind: "orthogonal", end_arrow: "er-many", start_arrow: "er-mandatory-one" } as const;
    const [onRows] = await addEdges(client, pageId, [
      { ...ends, from_id: users, from_port: "e", from_row: id, to_id: orders, to_port: "w", to_row: userId },
      { ...ends, from_id: users, from_port: "e", to_id: orders, to_port: "w" },
    ]);
    // A row of another shape is no end of this one.
    await expect(addEdges(client, pageId, [{ ...ends, from_id: users, from_port: "e", from_row: userId, to_id: orders, to_port: "w" }]))
      .rejects.toThrow(/row of the shape/);
    const edges = await listEdges(client, pageId);
    expect(edges[0]).toMatchObject({ id: onRows, fromRow: id, toRow: userId });
    expect(edges[1].fromRow).toBeNull();

    expect((await listRows(client, pageId)).map((row) => row.name)).toEqual(["id", "user_id"]);
    await updateRows(client, new Map([[userId, { name: "buyer_id", marks: ["fk", "nn"] }]]));
    expect((await listRows(client, pageId))[1]).toMatchObject({ name: "buyer_id", marks: ["fk", "nn"], shapeId: orders });
    await removeRows(client, [userId]);
    expect((await listRows(client, pageId)).map((row) => row.name)).toEqual(["id"]);
    await restoreRows(client, [userId]);
    expect(await listRows(client, pageId)).toHaveLength(2);
  });

  it("keeps connector ends free at a point and attaches or frees them later", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Flow");
    const shapes = await addShapes(client, pageId, [{ kind: "rect", ...box }]);
    const [edgeId] = await addEdges(client, pageId, [
      { from_id: null, from_port: "c", from_x: 10, from_y: 20, to_id: null, to_port: "c", to_x: 90, to_y: 40, kind: "straight" },
    ]);
    await updateEdges(client, new Map([[edgeId, { toId: shapes[0], toPort: "n" }]]));
    expect((await listEdges(client, pageId))[0]).toMatchObject({ fromId: null, fromPoint: { x: 10, y: 20 }, toId: shapes[0], toPort: "n" });
    await updateEdges(client, new Map([[edgeId, { toId: null, toPort: "c", toPoint: { x: 5, y: 6 } }]]));
    expect((await listEdges(client, pageId))[0]).toMatchObject({ toId: null, toPoint: { x: 5, y: 6 } });
    await expect(addEdges(client, pageId, [{ from_id: null, from_port: "c", to_id: shapes[0], to_port: "w" }])).rejects.toThrow(/finite x and y/);
  });

  it("groups shapes and connectors and keeps export settings on objects and pages", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Flow");
    const [groupId, rectId] = await addShapes(client, pageId, [
      { ref: "g", kind: "group", ...box, exports: [{ scale: 2, format: "png", suffix: "" }] },
      { parent_ref: "g", kind: "rect", ...box },
    ]);
    const [edgeId] = await addEdges(client, pageId, [{ parent_id: groupId, from_id: rectId, from_port: "e", to_id: null, to_port: "c", to_x: 200, to_y: 25 }]);
    const shapes = await listShapes(client, pageId);
    expect(shapes.find((shape) => shape.id === rectId)).toMatchObject({ parentId: groupId });
    expect(shapes.find((shape) => shape.id === groupId)!.exports).toEqual([{ scale: 2, format: "png", suffix: "" }]);
    expect((await listEdges(client, pageId))[0]).toMatchObject({ parentId: groupId });
    await expect(updateEdges(client, new Map([[edgeId, { parentId: rectId }]]))).rejects.toThrow(/group/);
    await expect(updateShapes(client, new Map([[groupId, { exports: [{ scale: 1, format: "gif" as "png", suffix: "" }] }]]))).rejects.toThrow(/format/);
    await updatePage(client, pageId, { exports: [{ scale: 1, format: "svg", suffix: "" }] });
    expect((await listPages(client, 2)).find((page) => page.id === pageId)!.exports).toEqual([{ scale: 1, format: "svg", suffix: "" }]);
  });

  it("rejects invalid backgrounds and edge ports", async () => {
    const client = api();
    const { id: pageId } = await addPage(client, 2, "Flow");
    const ids = await addShapes(client, pageId, [{ kind: "rect", ...box }, { kind: "rect", ...box, x: 200 }]);
    await expect(updatePage(client, pageId, { background: "blue" })).rejects.toThrow(/background/);
    await expect(addEdges(client, pageId, [{ from_id: ids[0], from_port: "north" as "n", to_id: ids[1], to_port: "w" }])).rejects.toThrow(/port/);
  });
});
