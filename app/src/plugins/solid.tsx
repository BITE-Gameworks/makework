import type { JSX } from "solid-js";
import { render } from "solid-js/web";
import type { ChannelContext, ChannelView, FileContext, FileViewer, Mount } from "./types";

// Lets built-in plugins written in Solid use the framework-free mount contract.
export function solidView(Component: (props: { context: ChannelContext }) => JSX.Element): ChannelView {
  return (element, context) => render(() => <Component context={context} />, element);
}

// A view whose code is fetched when it is first shown, so the app starts without it. What other channels use of a type
// (exports, links, sources) must not import its view, or it comes along with them.
export function lazyView(load: () => Promise<{ default: (props: { context: ChannelContext }) => JSX.Element }>): ChannelView {
  return (element, context) => lazyMount(async () => solidMountOf((await load()).default, context))(element);
}
const solidMountOf = (Component: (props: { context: ChannelContext }) => JSX.Element, context: ChannelContext) =>
  solidMount(() => <Component context={context} />);

export function lazyMount(load: () => Promise<Mount>): Mount {
  return (element) => {
    let stop: void | (() => void);
    let gone = false;
    load().then(
      (mount) => { if (!gone) stop = mount(element); },
      () => { if (!gone) stop = render(() => <p class="hint">This couldn't be loaded. Reload MakeWork to try again.</p>, element); },
    );
    return () => {
      gone = true;
      stop?.();
    };
  };
}

export function solidMount(view: () => JSX.Element): Mount {
  return (element) => render(view, element);
}

export function solidViewer(Component: (props: { file: FileContext }) => JSX.Element): FileViewer {
  return (element, file) => render(() => <Component file={file} />, element);
}

// A viewer whose code is fetched with the first file it opens.
export function lazyViewer(load: () => Promise<{ default: (props: { file: FileContext }) => JSX.Element }>): FileViewer {
  return (element, file) => lazyMount(async () => {
    const { default: Component } = await load();
    return solidMount(() => <Component file={file} />);
  })(element);
}
