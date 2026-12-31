import * as esbuild from 'esbuild';
const ctx = await esbuild.context({ entryPoints: ['src/admin.js'], outdir: 'dist' });
await ctx.rebuild();
