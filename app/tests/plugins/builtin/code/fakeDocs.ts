// Documentation as a Write channel has it, for the tests of what the AI finds by itself: a small widget library, a page a
// class like the real ones, and some pages of the channel's own.
import type { PagePlace, ReadPage } from "../../../../src/plugins/builtin/code/docsIndex";
import type { ReferenceText } from "../../../../src/plugins/types";

const widget = (name: string, parts: Record<string, string>): ReferenceText => ({
  title: `Kit 1.4: ${name} Class Reference`, web: `https://kit.dev/${name}`,
  text: [`# ${name} Class Reference`, ...Object.entries(parts).map(([heading, text]) => `## ${heading}\n\n${text}`)].join("\n\n"),
});
const filler = "It draws itself in the colors of the theme, and is redrawn when one of its values changes. ".repeat(4);
const plain = (name: string, what: string) => widget(name, {
  "Detailed Description": `${what} ${filler}`,
  [`${name}()`]: `\`${name}(int x, int y, int w, int h, const char* label)\`\n\nMakes one at this place, in the window that is being filled. ${filler}`,
});

export const widgets: Record<string, ReferenceText> = {
  button: widget("Fl_Button", {
    "Detailed Description": `Buttons run their callback when the user clicks them. ${filler}`,
    "Fl_Button()": `\`Fl_Button(int x, int y, int w, int h, const char* label)\`\n\nMakes a button at this place. ${filler}`,
    "shortcut()": `\`void shortcut(int key)\`\n\nThe key that presses the button. ${filler}`,
    "Toggle Buttons": `\`void type(uchar kind)\`\n\nA toggle button stays down. ${filler}`,
    "Button Looks": `A button can be flat, round or raised. ${filler}`,
    "Button Groups": `One button of a group is down at a time. ${filler}`,
  }),
  box: plain("Fl_Box", "A box shows a frame and a label."), window: plain("Fl_Window", "A window holds other widgets."),
  slider: plain("Fl_Slider", "A slider picks a number between two others."), dial: plain("Fl_Dial", "A dial is turned to pick a number."),
  choice: plain("Fl_Choice", "A choice opens a list to pick one from."), input: plain("Fl_Input", "An input takes a line of text."),
  output: plain("Fl_Output", "An output shows a line of text."), tree: plain("Fl_Tree", "A tree shows items below each other."),
  group: plain("Fl_Group", "A group holds widgets that move together."), menu: plain("Fl_Menu_Bar", "A menu bar goes along the top."),
  color: { title: "Kit 1.4: Colors", web: "https://kit.dev/colors", text: `# Colors\n\n## Using colors\n\n\`fl_color(FL_RED)\` picks the color that is drawn with next. ${filler}\n\n## Color values\n\nA color is a number. ${filler}` },
};
export const own: Record<string, ReferenceText> = {
  "page:1": { title: "Loading data", text: "# Loading data\n\nWe load data with `useRemote`, and never by hand.\n\n```ts\nconst users = useRemote(\"/users\");\n```" },
  "page:2": { title: "Lunch", text: "# Lunch\n\nOn Tuesdays there is soup." },
};

export const pagesOf = (pages: Record<string, ReferenceText>, channel?: number): PagePlace[] => Object.keys(pages).map((item) => ({ channel, item }));
export const readFrom = (...all: Record<string, ReferenceText>[]): ReadPage => async ({ item }) => all.find((pages) => item in pages)?.[item] ?? null;

// `|` is the caret.
export const code = (text: string, language = "cpp") => ({ language, before: text.slice(0, text.indexOf("|")), after: text.slice(text.indexOf("|") + 1) });
export const program = (text: string) => code(`#include <FL/Fl_Window.H>
#include <FL/Fl_Box.H>

int main(int argc, char** argv) {
  Fl_Window* window = new Fl_Window(340, 180, "Hello");
  Fl_Box* box = new Fl_Box(10, 50, 100, 30, "Label");
  window->add(box);

  ${text}
  window->end();
  return Fl::run();
}
`);
