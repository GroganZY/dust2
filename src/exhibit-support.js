import section from './exhibit-section.json';

// The section uses display coordinates. It belongs to the overview pedestal,
// whose visibility is switched off before entering the original game world.
export function createExhibitSupport(T) {
  function decode(encoded, Element) {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    return new Element(bytes.buffer);
  }
  const quantized = decode(section.positions, Int16Array);
  const vertices = Float32Array.from(quantized, value => value * section.scale);
  const categories = decode(section.material, Uint8Array);
  const palette = ['#a99982', '#c4beb0', '#b39b78'].map(value => new T.Color(value));
  const colors = new Float32Array(vertices.length);
  for (let i = 0; i < categories.length; i++) {
    palette[categories[i]].toArray(colors, i * 3);
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(vertices, 3));
  geometry.setAttribute('color', new T.BufferAttribute(colors, 3));
  geometry.setIndex(new T.BufferAttribute(decode(section.indices, Uint16Array), 1));
  const material = new T.MeshLambertMaterial({vertexColors:true, flatShading:true, emissive:0x343331});
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const sectionMesh = new T.Mesh(geometry, material);
  sectionMesh.name = 'Display-only terrain section';
  sectionMesh.receiveShadow = true;
  sectionMesh.raycast = () => {};
  return sectionMesh;
}
