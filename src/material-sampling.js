const surfaceMaps = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'alphaMap', 'emissiveMap'];

// Set the sampler before the first GPU upload. At street level the footprint
// of a pixel on cobbles and wall trims can span several texels in one axis.
export function configureMapTextureSampling(root, renderer) {
  const level = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  if (level <= 1) return;
  root.traverse(mesh => {
    const material = mesh.material;
    if (!material?.isMeshStandardMaterial) return;
    for (const slot of surfaceMaps) {
      const texture = material[slot];
      if (texture && texture.mipmaps.length > 1 && texture.anisotropy < level) {
        texture.anisotropy = level;
      }
    }
  });
}
