// A mesh image drawn bent by its rig: one clipped copy of the picture per triangle.
import { Index, createMemo, createUniqueId } from "solid-js";
import type { Editor } from "./editor";
import { meshPieces, meshPoints } from "./mesh";
import type { DesignNode } from "./model";

export default function MeshView(props: { editor: Editor; node: DesignNode; src: string | null }) {
  const id = createUniqueId();
  const pieces = createMemo(() => {
    const mesh = props.node.props.mesh;
    const points = meshPoints(props.editor, props.node.id);
    return mesh && points ? meshPieces(mesh, points, props.node.width, props.node.height) : [];
  });
  return (
    <svg class="design-mesh" width={Math.max(1, props.node.width)} height={Math.max(1, props.node.height)} aria-hidden="true">
      <defs>
        <Index each={pieces()}>{(p, i) => <clipPath id={`${id}-${i}`}><polygon points={p().clip} /></clipPath>}</Index>
      </defs>
      <Index each={pieces()}>
        {(p, i) => (
          <g clip-path={`url(#${id}-${i})`}>
            <image href={props.src ?? props.node.thumb ?? undefined} width={props.node.width} height={props.node.height}
              preserveAspectRatio="xMidYMid slice" transform={p().matrix} />
          </g>
        )}
      </Index>
    </svg>
  );
}
