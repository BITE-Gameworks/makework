import { greet, Counter } from "./util";
import { formatName } from "@/text/format";
import { add } from "fake-lib";
import { shout } from "fake-lib/extra";
import { legacy } from "fake-untyped";
import type { Shape } from "./shapes";
import { missing } from "./not-here";

const counter = new Counter(1);
counter.increment();
const total: number = add(1, 2);
const square: Shape = { sides: 4 };
console.log(greet(formatName("ada")), shout("hi"), legacy(), total, square, missing);

const wrong: string = total;
console.log(wrong);
