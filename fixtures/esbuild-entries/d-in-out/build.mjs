import * as esbuild from 'esbuild';
await esbuild.build({ entryPoints: [{ in: 'src/admin.js', out: 'admin' }], outdir: 'dist' });
