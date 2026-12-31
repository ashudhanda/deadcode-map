import * as esbuild from 'esbuild';
const base = ['src/admin.js'];
await esbuild.build({ entryPoints: [...base], outdir: 'dist' });
