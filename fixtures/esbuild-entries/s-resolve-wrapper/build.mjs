import * as esbuild from 'esbuild';
import { resolve } from 'node:path';
await esbuild.build({ entryPoints: [resolve('src/admin.js')], outdir: 'dist' });
