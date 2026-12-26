// A design channel on disk: its images in the channel's folder, exports saved as files in exports/, and in .design/
// the document (document.json: the page, colors, palettes and the layer tree) with the markup of vector layers. Edits of document.json change the
// layers it lists (place, size, name, style, nesting), edits of a vector's .svg change its markup, images added to
// the folder become image layers, and replacing or renaming an image does so in its layer.
import { mimeOfName, suffixedName, withExtension } from "../../../core/fileNames";
import { decodeEmoji } from "../../../markdown/emoji";
import type { JsonRow } from "../../../system/data";
import { outputHash, stableJson } from "../../diskKit";
import type { DiskContext, DiskEntry, DiskLayout } from "../../types";
import { addNodes, removeNodes, updateNodes } from "./data";
import { exportsFolder, savedFiles } from "./savedExports";
import { defaultProps, sameValue, toNode, type Change, type DesignNode, type Props } from "./model";

const svgName = (name: string) => (name.toLowerCase().endsWith(".svg") ? name : `${name}.svg`);
const alive = (row: JsonRow) => row.deleted !== true;
const byZ = (a: { z?: unknown; id: number }, b: { z?: unknown; id: number }) => Number(a.z) - Number(b.z) || a.id - b.id;
const key = (path: string[]) => path.join("/").toLowerCase();
const boxFields = ["x", "y", "width", "height", "rotation"] as const;

function layout({ rows, kept, fileExtension, name }: DiskContext) {
  const data = name([], "data", ".design");
  const document = name([data], "document", "document.json");
  const nodes = rows("design", "design_nodes").filter(alive).map(toNode);
  const images = new Map<number, string>();
  const vectors = new Map<number, string>();
  for (const node of nodes) {
    const hash = node.url ? kept(node.url) : null;
    if (node.url) images.set(node.id, name([], `node:${node.id}`, withExtension(node.name || "image", hash ? fileExtension(hash) : "")));
    if (node.props.svg) vectors.set(node.id, name([data], `node:${node.id}`, svgName(node.name || "vector")));
  }
  return { data, document, nodes, images, vectors };
}

export const designDisk: DiskLayout = {
  about: "The design's images, exports saved as files in `exports/`, and in `.design/` the document (`document.json`: the page, colors, palettes and the layer tree) with the markup of vector layers. Edits of `document.json` change the layers it lists, edits of a vector's `.svg` change its markup, images added to the folder become image layers, and replacing or renaming an image does so in its layer.",
  entries(context) {
    const { rows, kept } = context;
    const { data, document, nodes, images, vectors } = layout(context);
    const result: DiskEntry[] = [];

    const colors = rows("design", "design_colors").filter(alive).sort(byZ);
    const colorNames = new Map(colors.map((c) => [c.id, decodeEmoji(String(c.name))]));
    const values = rows("design", "design_color_values");
    const palettes = rows("design", "design_palettes").filter(alive).sort(byZ).map((p) => ({
      id: p.id,
      name: decodeEmoji(String(p.name)),
      colors: Object.fromEntries(values.filter((v) => Number(v.palette_id) === p.id && colorNames.has(Number(v.color_id)))
        .map((v) => [colorNames.get(Number(v.color_id)), v.value])),
    }));
    const [page] = rows("design", "design_pages");

    const ids = new Set(nodes.map((n) => n.id));
    const children = new Map<number | null, DesignNode[]>();
    for (const node of nodes) {
      const parent = node.parentId !== null && ids.has(node.parentId) ? node.parentId : null;
      (children.get(parent) ?? children.set(parent, []).get(parent)!).push(node);
    }
    const layer = (node: DesignNode): Record<string, unknown> => {
      const defaults = defaultProps(node.kind) as unknown as Record<string, unknown>;
      const props = Object.fromEntries(Object.entries(node.props)
        .filter(([key, value]) => key !== "svg" && JSON.stringify(value) !== JSON.stringify(defaults[key])));
      const out: Record<string, unknown> = {
        id: node.id, kind: node.kind, name: node.name,
        x: node.x, y: node.y, width: node.width, height: node.height, rotation: node.rotation, ...props,
      };
      const image = images.get(node.id);
      if (image) {
        out.image = `../${image}`;
        const hash = kept(node.url);
        if (hash) result.push({ path: [image], hash });
      }
      const vector = vectors.get(node.id);
      if (vector) {
        out.svg = vector;
        result.push({ path: [data, vector], text: node.props.svg });
      }
      const inside = children.get(node.id);
      if (inside) out.layers = inside.toSorted(byZ).map(layer);
      return out;
    };

    const text = JSON.stringify({
      background: page?.background || null,
      palette: palettes.find((p) => p.id === Number(page?.palette_id))?.name ?? palettes[0]?.name ?? null,
      colors: colors.map((c) => colorNames.get(c.id)),
      palettes: palettes.map(({ name, colors }) => ({ name, colors })),
      layers: (children.get(null) ?? []).sort(byZ).map(layer),
    }, null, 2);
    result.push({ path: [data, document], text: `${text}\n` });
    const folder = context.name([], exportsFolder, exportsFolder);
    for (const node of nodes)
      for (const { key, file } of savedFiles(node)) {
        const hash = outputHash(file.url);
        if (hash) result.push({ path: [folder, context.name([folder], key, file.name)], hash });
      }
    return result;
  },

  async apply(changes, context) {
    const api = context.api("design");
    const { data, document, nodes, images, vectors } = layout(context);
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const byVector = new Map([...vectors].map(([id, file]) => [file.toLowerCase(), byId.get(id)!]));
    const byImage = new Map([...images].map(([id, file]) => [file.toLowerCase(), byId.get(id)!]));

    for (const change of changes) {
      try {
        if (key(change.path) === key([data, document])) {
          if (change.text === undefined) continue;
          const list = new Map<number, Change>();
          const read = (layers: unknown, parentId: number | null) => {
            if (!Array.isArray(layers)) return;
            for (const layer of layers as Record<string, unknown>[]) {
              const node = byId.get(Number(layer.id));
              if (node) {
                const next = readLayer(node, layer, parentId);
                if (Object.keys(next).length) list.set(node.id, next);
              }
              read(layer.layers, node ? node.id : parentId);
            }
          };
          read((JSON.parse(change.text) as { layers?: unknown }).layers, null);
          await updateNodes(api, list);
          await context.adopt(change, undefined, true);
        } else if (change.path.length === 2 && change.path[0].toLowerCase() === data.toLowerCase()) {
          const node = byVector.get(change.path[1].toLowerCase());
          if (!node || change.text === undefined || change.kind === "moved") continue;
          if (change.text !== node.props.svg) await updateNodes(api, new Map([[node.id, { props: { ...node.props, svg: change.text } }]]));
          await context.adopt(change, undefined, true);
        } else if (change.path.length === 1 && change.hash && mimeOfName(change.path[0]).startsWith("image/")) {
          const [file] = change.path;
          const node = byImage.get(key(change.kind === "moved" ? change.from! : change.path));
          if (node && change.kind === "moved") {
            await updateNodes(api, new Map([[node.id, { name: renamed(node, change.from![0], file) }]]));
            await context.adopt(change);
            continue;
          }
          const info = await context.imageInfo(change.hash, mimeOfName(file));
          const url = `mwc:${change.hash}`;
          if (node && (!change.base || node.url === `mwc:${change.base}`)) {
            await updateNodes(api, new Map([[node.id, { url, thumb: info.thumb }]]));
            await context.adopt(change);
            continue;
          }
          // Replaced in the app too: the version from disk becomes a layer of its own.
          const name = node ? suffixedName(file, "conflict") : file;
          const right = Math.max(0, ...nodes.filter((n) => n.parentId === null).map((n) => n.x + n.width)) + 100;
          const [id] = await addNodes(api, context.channel.id, [{
            kind: "image", name, x: right, y: 0, width: info.width ?? 512, height: info.height ?? 512,
            url, thumb: info.thumb, props: defaultProps("image"),
          }]);
          await context.adopt(change, node && [context.name([], `node:${id}`, name)]);
        }
      } catch (e) {
        context.problem(change, (e as Error).message);
      }
    }
  },

  removal(changes, context) {
    const { images } = layout(context);
    const byImage = new Map([...images].map(([id, file]) => [file.toLowerCase(), id]));
    const gone = changes.filter((c) => c.path.length === 1).map((c) => byImage.get(c.path[0].toLowerCase())).filter((id): id is number => id !== undefined);
    if (!gone.length) return null;
    return {
      what: gone.length === 1 ? "1 image was" : `${gone.length} images were`,
      remove: () => removeNodes(context.api("design"), gone),
    };
  },
};

// A layer's name after its file was renamed. A layer named without an extension stays so.
function renamed(node: DesignNode, from: string, to: string): string {
  const extension = /\.[^.]+$/.exec(from)?.[0].toLowerCase() ?? "";
  const added = !!extension && !node.name.toLowerCase().endsWith(extension);
  return added && to.toLowerCase().endsWith(extension) ? to.slice(0, -extension.length) : to;
}

// What a layer of document.json changes on its node: box, name, nesting and style (props it leaves out are the
// defaults, as written).
function readLayer(node: DesignNode, layer: Record<string, unknown>, parentId: number | null): Change {
  const change: Change = {};
  for (const field of boxFields) {
    const value = Number(layer[field]);
    if (layer[field] !== undefined && Number.isFinite(value) && !sameValue(value, node[field])) change[field] = value;
  }
  if (typeof layer.name === "string" && layer.name !== node.name) change.name = layer.name;
  if (parentId !== node.parentId) change.parentId = parentId;
  const defaults = defaultProps(node.kind);
  const props = { ...defaults, svg: node.props.svg } as Props & Record<string, unknown>;
  for (const field of Object.keys(defaults)) if (field !== "svg" && layer[field] !== undefined) props[field] = layer[field];
  if (stableJson(props) !== stableJson(node.props)) change.props = props;
  return change;
}
