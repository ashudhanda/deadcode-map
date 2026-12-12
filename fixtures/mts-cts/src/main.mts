import { liveUtil } from "./live-util.js";
import { toolValue } from "./tool.cjs";
import { helper } from "./helper";
export const mainValue: string = liveUtil() + toolValue + helper();
console.log(mainValue);
