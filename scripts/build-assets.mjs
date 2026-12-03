import { copyFile, mkdir } from 'node:fs/promises';

// Ship the pinned renderer with the application: no third-party runtime CDN.
const destination = new URL('../public/vendor/', import.meta.url);
await mkdir(destination, { recursive: true });
for (const file of ['three.module.min.js', 'three.core.min.js']) {
  await copyFile(new URL('../node_modules/three/build/' + file, import.meta.url), new URL(file, destination));
}
await copyFile(new URL('../node_modules/three/LICENSE', import.meta.url), new URL('THREE-LICENSE.txt', destination));
console.log('Three.js assets ready (0.180.0).');
