import { Counter } from "./util";

interface Drawable {
  width(): number;
}

class Icon implements Drawable {}

export function gaps(counter: Counter) {
  counter.reset(2);
  return missing(3, new Icon());
}
