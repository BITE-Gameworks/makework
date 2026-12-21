import { greet } from "./util.js";
import { add } from "fake-lib";
import { gone } from "./gone.js";

/** @type {number} */
const total = add(1, 2);
console.log(greet("ada"), total, gone);

/** @type {string} */
const wrong = total;
console.log(wrong);
