const esbuild = await import('esbuild');
await esbuild.build({ entryPoints: ['src/admin.js'], outdir: 'dist' });
