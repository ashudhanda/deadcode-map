import { build } from 'esbuild';
await build({ entryPoints: { admin: 'src/admin.js' }, outdir: 'dist' });
