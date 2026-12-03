import { Color, Status } from './enums';
import { showLocal } from './local';
import { useDead } from './dead';

// Knip 6.49.0 #2460 shape: every Color member is read at runtime
// by the loop, so the enum (and each of its members) is used.
for (const key in Color) {
  console.log(key, Color[key]);
}

// Same runtime-read family via Object.keys.
console.log(Object.keys(Status));

showLocal();
useDead();
