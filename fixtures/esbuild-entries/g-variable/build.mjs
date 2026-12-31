import * as esbuild from 'esbuild';
const entries = ['src/admin.js'];
await esbuild.build({ entryPoints: entries, outdir: 'dist' });
