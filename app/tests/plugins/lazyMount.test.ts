import { expect, it } from "vitest";
import { lazyMount } from "../../src/plugins/solid";
import type { Mount } from "../../src/plugins/types";

const settled = () => new Promise((resolve) => setTimeout(resolve));

function counted() {
  const seen = { mounted: 0, stopped: 0 };
  const mount: Mount = () => {
    seen.mounted++;
    return () => { seen.stopped++; };
  };
  return { seen, view: lazyMount(async () => mount) };
}

it("mounts once its code is here, and stops with the view", async () => {
  const { seen, view } = counted();
  const stop = view({} as HTMLElement) as () => void;
  await settled();
  expect(seen).toEqual({ mounted: 1, stopped: 0 });
  stop();
  expect(seen).toEqual({ mounted: 1, stopped: 1 });
});

it("doesn't mount in a view that was left before its code came", async () => {
  const { seen, view } = counted();
  (view({} as HTMLElement) as () => void)();
  await settled();
  expect(seen).toEqual({ mounted: 0, stopped: 0 });
});
