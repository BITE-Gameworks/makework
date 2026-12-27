import { Show } from "solid-js";
import { render } from "solid-js/web";
import type { ExportProvider } from "../../types";
import { createCatalog, loadCatalog, readWith } from "./data";
import { objectExports } from "./model";
import ObjectCard from "./ObjectCard";
import "./objects.css";

// Every object is an export: embedded, it shows as its card and follows changes to it.
export const objectsExports: ExportProvider = {
  link: (id) => ({ kind: "object", id }),

  async list(context) {
    return objectExports(await loadCatalog(readWith(context.api), context.channel.id));
  },

  async render(id, kind, context, element) {
    if (kind !== "image") throw new Error(`Object exports don't support '${kind}'.`);
    const first = await loadCatalog(readWith(context.api), context.channel.id);
    if (!first.objects.some((o) => o.id === Number(id))) throw new Error("That object no longer exists.");
    return render(() => {
      const catalog = createCatalog(context.api, context.channel.id);
      const data = () => (catalog.loaded ? catalog.value : first);
      const object = () => data().objects.find((o) => o.id === Number(id));
      return (
        <Show when={object()} fallback={<p class="objects-hint">This object was deleted.</p>}>
          {(o) => <ObjectCard class="objects-embed" object={o()} catalog={data()} files={context.files} />}
        </Show>
      );
    }, element);
  },
};
