import * as esbuild from 'esbuild';
const opts = { entryPoints: ['src/admin.js'], outdir: 'dist' };
await esbuild.build(opts);
