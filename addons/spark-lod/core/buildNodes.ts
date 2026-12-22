// A LoD tree's nodes while it is built, and their merge into a parent, after Spark's gsplat
import {
  Encoding,
  Sh,
  Splats,
  type ArrayData,
  type ExtSplats,
  type Quat,
  type Rgb,
  type ShDegree,
  type Vec3,
} from "@sparkjsdev/radix/core";

export const MAX_CHILDREN = 0xffff;
export const NONE = 0xffffffff;

// The size on screen of an opacity above 1, as Spark's lod_opacity: 1 to 5
export const dilation = (opacity: number) =>
  opacity <= 1 ? 1 : Math.min(opacity * 4 - 3, 5);

// Opacity above 1 as the weight a merge gave it, and back
export function rawOpacity(opacity: number) {
  if (opacity <= 1) {
    return opacity;
  }
  const d = opacity * 4 - 3;
  return Math.exp((d * d - 1) / Math.E);
}

const storedOpacity = (raw: number) =>
  raw <= 1 ? raw : 0.25 * (Math.sqrt(Math.log(raw) * Math.E + 1) + 3);

// Thomsen's approximation of the surface of an ellipsoid, from the logarithms of its scales
function ellipsoidArea(lx: number, ly: number, lz: number) {
  const p = 1.6075;
  const sum =
    Math.exp(p * (lx + ly)) + Math.exp(p * (lx + lz)) + Math.exp(p * (ly + lz));
  return 4 * Math.PI * Math.exp(Math.log(sum / 3) / p);
}

// Every half float, and its exponential: a scale's logarithm and the scale
export const lnHalf = new Float32Array(65536);
const expHalf = new Float32Array(65536);
let tabled = false;
function tables() {
  if (!tabled) {
    tabled = true;
    for (let h = 0; h < 65536; h += 1) {
      lnHalf[h] = Encoding.decodeHalf(h);
      expHalf[h] = Math.exp(lnHalf[h]);
    }
  }
}

// The area of node i's ellipsoid
export function areaOf(b: Uint32Array, i: number) {
  return ellipsoidArea(
    lnHalf[b[i * 4 + 1] & 0xffff],
    lnHalf[b[i * 4 + 1] >>> 16],
    lnHalf[b[i * 4 + 2] & 0xffff],
  );
}

// Grows node i by what its opacity above 1 stands for and leaves it opaque, as
// the renderer's lodInflate draws it (Spark's INFLATE_SCALE): for a layout
// that holds no opacity above 1
export function inflate(
  a: Uint32Array,
  b: Uint32Array,
  i: number,
  opacity: number,
) {
  if (!(opacity > 1)) {
    return;
  }
  const d = dilation(opacity);
  // The logarithm of the cube root of the weight that the opacity stands for
  const grow = (d * d - 1) / (3 * Math.E);
  const grown = (half: number) => Encoding.encodeHalf(lnHalf[half] + grow);
  const i4 = i * 4;
  b[i4 + 1] =
    (grown(b[i4 + 1] & 0xffff) | (grown(b[i4 + 1] >>> 16) << 16)) >>> 0;
  b[i4 + 2] = ((b[i4 + 2] & 0xffff0000) | grown(b[i4 + 2] & 0xffff)) >>> 0;
  a[i4 + 3] =
    ((a[i4 + 3] & 0xffffff) | (Encoding.encodeLodOpacity(1) << 24)) >>> 0;
}

// The nodes of a tree under construction, as ext splat words: the leaves
// first, then the parents as they are merged
export class BuildNodes {
  readonly a: Uint32Array<ArrayBuffer>;
  readonly b: Uint32Array<ArrayBuffer>;
  // Centers, 4 floats apart
  readonly centers: Float32Array;
  // What orders a build: twice the largest scale, times the dilation
  readonly sizes: Float32Array;
  // Opacities, above 1 for what overlaps. The words hold 8 bits of each, too
  // few for a parent of splats far apart, whose weight would round to none.
  readonly opacities: Float32Array;
  readonly sh?: Uint32Array;
  readonly shDegree?: ShDegree;
  readonly shStride: number;
  readonly leaves: number;
  count: number;
  // The parent of each node, NONE for none yet
  readonly parent: Uint32Array;
  private readonly weights = new Float64Array(MAX_CHILDREN);
  private readonly childScales = new Float64Array(MAX_CHILDREN * 3);
  private readonly cov = new Float64Array(6);
  private readonly eigen = makeEigen();
  private readonly childSh = new Float32Array(Sh.VALUES);
  private readonly sumSh = new Float32Array(Sh.VALUES);
  private readonly pbr: boolean;

  // Takes the splats of data that have a size, an opacity and finite values,
  // its SH included. With pbr a parent gets the mean of its children's
  // normals, roughness and metalness, else a splat's defaults.
  constructor(data: ArrayData, { pbr = false }: { pbr?: boolean } = {}) {
    tables();
    this.pbr = pbr;
    const ext = Splats.convert(data, { layout: "extSplats" }).bundles
      .extSplats as ExtSplats;
    const sourceA = ext.channels.extA.data;
    const sourceB = ext.channels.extB.data;
    const source = Encoding.floatView(sourceA);
    const found = Sh.find(data.bundles);
    const decodeSh = found && Sh.decoder(data, found);
    const coeffs = new Float32Array(Sh.VALUES);
    const scales: Vec3 = { x: 0, y: 0, z: 0 };

    const keep = new Uint8Array(data.count);
    let leaves = 0;
    for (let i = 0; i < data.count; i += 1) {
      const opacity = Encoding.decodeLodOpacity(sourceA[i * 4 + 3] >>> 24);
      const { x, y, z } = scalesOf(sourceB, i, scales);
      // One splat that is not finite would spoil every node above it
      const finite = Number.isFinite(
        source[i * 4] + source[i * 4 + 1] + source[i * 4 + 2] + x + y + z,
      );
      if (opacity > 0 && Math.max(x, y, z) > 0 && finite) {
        keep[i] = 1;
        leaves += 1;
      }
    }
    if (leaves === 0) {
      throw new Error("LodBuilder.build: no splats with a size");
    }

    // Every merge takes two nodes or more, so a tree has fewer than twice its leaves
    const capacity = 2 * leaves;
    this.leaves = leaves;
    this.count = leaves;
    this.a = new Uint32Array(capacity * 4);
    this.b = new Uint32Array(capacity * 4);
    this.centers = Encoding.floatView(this.a);
    this.sizes = new Float32Array(capacity);
    this.opacities = new Float32Array(capacity);
    this.parent = new Uint32Array(capacity).fill(NONE);
    this.shDegree = found?.degree;
    this.shStride = found ? Sh.texels("ext", found.degree) * 4 : 0;
    this.sh = found ? new Uint32Array(capacity * this.shStride) : undefined;
    const shCodec = Sh.codec("ext");
    const texels =
      found?.codec === "ext"
        ? Object.values(data.bundles[found.name].channels).map(
            (channel) => channel.data as Uint32Array,
          )
        : undefined;
    for (let i = 0, at = 0; i < data.count; i += 1) {
      if (keep[i] === 0) {
        continue;
      }
      for (let k = 0; k < 4; k += 1) {
        this.a[at * 4 + k] = sourceA[i * 4 + k];
        this.b[at * 4 + k] = sourceB[i * 4 + k];
      }
      if (this.sh && texels) {
        // SH in the builder's codec is taken as it is
        for (let t = 0; t < texels.length; t += 1) {
          for (let k = 0; k < 4; k += 1) {
            this.sh[at * this.shStride + t * 4 + k] = texels[t][i * 4 + k];
          }
        }
      } else if (this.sh && decodeSh) {
        shCodec.encode(
          decodeSh(i, coeffs),
          found.degree,
          this.sh,
          at * this.shStride,
        );
      }
      this.opacities[at] = Encoding.decodeLodOpacity(sourceA[i * 4 + 3] >>> 24);
      const { x, y, z } = scalesOf(sourceB, i, scales);
      this.sizes[at] = 2 * Math.max(x, y, z) * dilation(this.opacities[at]);
      at += 1;
    }
  }

  // Drops the nodes that are not kept, and returns each node's new index
  compact(keep: Uint8Array): Uint32Array {
    const { a, b, sizes, opacities, parent, sh, shStride } = this;
    const map = new Uint32Array(this.count).fill(NONE);
    let at = 0;
    for (let i = 0; i < this.count; i += 1) {
      if (keep[i] === 0) {
        continue;
      }
      map[i] = at;
      if (at !== i) {
        a.copyWithin(at * 4, i * 4, i * 4 + 4);
        b.copyWithin(at * 4, i * 4, i * 4 + 4);
        sh?.copyWithin(at * shStride, i * shStride, (i + 1) * shStride);
        sizes[at] = sizes[i];
        opacities[at] = opacities[i];
        parent[at] = parent[i];
      }
      at += 1;
    }
    // A kept node's parent is kept, and comes after it
    for (let i = 0; i < at; i += 1) {
      if (parent[i] !== NONE) {
        parent[i] = map[parent[i]];
      }
    }
    this.count = at;
    return map;
  }

  // Merges nodes indices[start..end) into a new parent, and returns it: the
  // mean center, color and SH by area times opacity, the mixture's covariance
  // as scales and a rotation, and an opacity above 1 for what overlaps
  merge(indices: Uint32Array, start: number, end: number): number {
    const { a, b, centers, weights, cov, sh, shDegree, shStride } = this;
    const { childSh, sumSh, childScales, opacities, pbr } = this;
    const n = end - start;
    if (n > MAX_CHILDREN) {
      throw new Error(`LodBuilder: ${n} children, more than ${MAX_CHILDREN}`);
    }
    const parent = this.count++;
    let total = 0;
    for (let i = 0; i < n; i += 1) {
      const index = indices[start + i];
      const { x, y, z } = scalesOf(b, index, scales);
      childScales[i * 3] = x;
      childScales[i * 3 + 1] = y;
      childScales[i * 3 + 2] = z;
      weights[i] = areaOf(b, index) * rawOpacity(opacities[index]);
      total += weights[i];
      this.parent[index] = parent;
    }
    total = Math.max(total, 1e-30);

    let cx = 0;
    let cy = 0;
    let cz = 0;
    let red = 0;
    let green = 0;
    let blue = 0;
    let roughness = 255;
    let metallic = 0;
    normal.x = normal.y = normal.z = 0;
    if (pbr) {
      roughness = 0;
      for (let i = 0; i < n; i += 1) {
        const index = indices[start + i];
        const w = weights[i] / total;
        roughness += w * ((b[index * 4 + 2] >>> 16) & 0xff);
        metallic += w * (b[index * 4 + 2] >>> 24);
        // A child without a normal has no say in its parent's
        const code = a[index * 4 + 3] & 0xffffff;
        if (code !== 0) {
          Encoding.decodeOct24(code, childNormal);
          normal.x += w * childNormal.x;
          normal.y += w * childNormal.y;
          normal.z += w * childNormal.z;
        }
      }
    }
    const shValues = shDegree ? Sh.COEFFICIENTS[shDegree] * 3 : 0;
    sumSh.fill(0, 0, shValues);
    for (let i = 0; i < n; i += 1) {
      const index = indices[start + i];
      const w = weights[i] / total;
      cx += w * centers[index * 4];
      cy += w * centers[index * 4 + 1];
      cz += w * centers[index * 4 + 2];
      Encoding.decodeExtRgb(b[index * 4], rgb);
      red += w * rgb.r;
      green += w * rgb.g;
      blue += w * rgb.b;
      if (sh && shDegree) {
        shCodec.decode(sh, index * shStride, shDegree, childSh);
        for (let v = 0; v < shValues; v += 1) {
          sumSh[v] += w * childSh[v];
        }
      }
    }

    // Each child's covariance, plus its offset from the mean
    cov.fill(0);
    for (let i = 0; i < n; i += 1) {
      const index = indices[start + i];
      scales.x = childScales[i * 3];
      scales.y = childScales[i * 3 + 1];
      scales.z = childScales[i * 3 + 2];
      Encoding.decodeQuatOct32(b[index * 4 + 3], quat);
      addCovariance(
        cov,
        weights[i] / total,
        centers[index * 4] - cx,
        centers[index * 4 + 1] - cy,
        centers[index * 4 + 2] - cz,
        scales,
        quat,
      );
    }
    const { values, vectors } = eigens(cov, this.eigen);
    const sx = Math.max(Math.sqrt(Math.max(0, values[0])), 1e-30);
    const sy = Math.max(Math.sqrt(Math.max(0, values[1])), 1e-30);
    const sz = Math.max(Math.sqrt(Math.max(0, values[2])), 1e-30);
    quatFromBasis(vectors, quat);
    const area = ellipsoidArea(Math.log(sx), Math.log(sy), Math.log(sz));
    const opacity = storedOpacity(Math.max(1e-6, Math.min(1000, total / area)));

    const p4 = parent * 4;
    centers[p4] = cx;
    centers[p4 + 1] = cy;
    centers[p4 + 2] = cz;
    // Normals that cancel leave none, as zero encodes
    a[p4 + 3] =
      ((Encoding.encodeLodOpacity(opacity) << 24) |
        Encoding.encodeOct24(normal)) >>>
      0;
    rgb.r = red;
    rgb.g = green;
    rgb.b = blue;
    b[p4] = Encoding.encodeExtRgb(rgb);
    b[p4 + 1] =
      (Encoding.encodeHalf(Math.log(sx)) |
        (Encoding.encodeHalf(Math.log(sy)) << 16)) >>>
      0;
    b[p4 + 2] =
      (Encoding.encodeHalf(Math.log(sz)) |
        (Math.round(roughness) << 16) |
        (Math.round(metallic) << 24)) >>>
      0;
    b[p4 + 3] = Encoding.encodeQuatOct32(quat);
    if (sh && shDegree) {
      shCodec.encode(sumSh, shDegree, sh, parent * shStride);
    }
    opacities[parent] = opacity;
    this.sizes[parent] = 2 * Math.max(sx, sy, sz) * dilation(opacity);
    return parent;
  }
}

const shCodec = Sh.codec("ext");
const scales: Vec3 = { x: 0, y: 0, z: 0 };
const quat: Quat = { x: 0, y: 0, z: 0, w: 1 };
const rgb: Rgb = { r: 0, g: 0, b: 0 };
const normal: Vec3 = { x: 0, y: 0, z: 0 };
const childNormal: Vec3 = { x: 0, y: 0, z: 0 };

// The first count indices ordered by their sizes, smallest first: a radix sort
// of the sizes' bits, which order as the sizes do since none is negative
export function bySize(sizes: Float32Array, count: number): Uint32Array {
  const bits = new Uint32Array(sizes.buffer, sizes.byteOffset, count);
  let from = Uint32Array.from({ length: count }, (_, i) => i);
  let to = new Uint32Array(count);
  const counts = new Uint32Array(65536);
  for (const shift of [0, 16]) {
    counts.fill(0);
    for (let i = 0; i < count; i += 1) {
      counts[(bits[i] >>> shift) & 0xffff] += 1;
    }
    for (let k = 0, sum = 0; k < 65536; k += 1) {
      const n = counts[k];
      counts[k] = sum;
      sum += n;
    }
    for (let i = 0; i < count; i += 1) {
      const index = from[i];
      to[counts[(bits[index] >>> shift) & 0xffff]++] = index;
    }
    [from, to] = [to, from];
  }
  return from;
}

export function scalesOf(b: Uint32Array, i: number, out: Vec3) {
  out.x = expHalf[b[i * 4 + 1] & 0xffff];
  out.y = expHalf[b[i * 4 + 1] >>> 16];
  out.z = expHalf[b[i * 4 + 2] & 0xffff];
  return out;
}

// The rotation of a quaternion times s, by columns, into m
export function scaledAxes(q: Quat, s: Vec3, m: Float64Array) {
  const { x, y, z, w } = q;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  m[0] = (1 - (yy + zz)) * s.x;
  m[1] = (xy + wz) * s.x;
  m[2] = (xz - wy) * s.x;
  m[3] = (xy - wz) * s.y;
  m[4] = (1 - (xx + zz)) * s.y;
  m[5] = (yz + wx) * s.y;
  m[6] = (xz + wy) * s.z;
  m[7] = (yz - wx) * s.z;
  m[8] = (1 - (xx + yy)) * s.z;
  return m;
}

const axes = new Float64Array(9);

// cov (xx, yy, zz, xy, xz, yz) += w * (d d^T + R diag(s^2) R^T)
function addCovariance(
  cov: Float64Array,
  w: number,
  dx: number,
  dy: number,
  dz: number,
  s: Vec3,
  q: Quat,
) {
  const m = scaledAxes(q, s, axes);
  cov[0] += w * (dx * dx + m[0] * m[0] + m[3] * m[3] + m[6] * m[6]);
  cov[1] += w * (dy * dy + m[1] * m[1] + m[4] * m[4] + m[7] * m[7]);
  cov[2] += w * (dz * dz + m[2] * m[2] + m[5] * m[5] + m[8] * m[8]);
  cov[3] += w * (dx * dy + m[0] * m[1] + m[3] * m[4] + m[6] * m[7]);
  cov[4] += w * (dx * dz + m[0] * m[2] + m[3] * m[5] + m[6] * m[8]);
  cov[5] += w * (dy * dz + m[1] * m[2] + m[4] * m[5] + m[7] * m[8]);
}

type Axis = [number, number, number];

interface Eigen {
  a: Float64Array;
  v: Float64Array;
  values: Axis;
  vectors: [Axis, Axis, Axis];
}

function makeEigen(): Eigen {
  return {
    a: new Float64Array(9),
    v: new Float64Array(9),
    values: [0, 0, 0],
    vectors: [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0],
    ],
  };
}

function swapAxes({ values, vectors }: Eigen, i: number, j: number) {
  const value = values[i];
  values[i] = values[j];
  values[j] = value;
  const vector = vectors[i];
  vectors[i] = vectors[j];
  vectors[j] = vector;
}

// Jacobi eigendecomposition of a symmetric matrix: values descending, vectors right-handed
function eigens(cov: Float64Array, e: Eigen): Eigen {
  const { a, v, values, vectors } = e;
  a[0] = cov[0];
  a[1] = cov[3];
  a[2] = cov[4];
  a[3] = cov[3];
  a[4] = cov[1];
  a[5] = cov[5];
  a[6] = cov[4];
  a[7] = cov[5];
  a[8] = cov[2];
  v.fill(0);
  v[0] = 1;
  v[4] = 1;
  v[8] = 1;
  const eps = 1e-6 * (Math.abs(cov[0]) + Math.abs(cov[1]) + Math.abs(cov[2]));
  for (let iter = 0; iter < 32; iter += 1) {
    let p = 0;
    let q = 1;
    let max = Math.abs(a[1]);
    if (Math.abs(a[2]) > max) {
      max = Math.abs(a[2]);
      q = 2;
    }
    if (Math.abs(a[5]) > max) {
      max = Math.abs(a[5]);
      p = 1;
      q = 2;
    }
    if (max <= eps) {
      break;
    }
    const app = a[p * 4];
    const aqq = a[q * 4];
    const apq = a[p * 3 + q];
    const phi = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    for (let r = 0; r < 3; r += 1) {
      if (r !== p && r !== q) {
        const arp = a[r * 3 + p];
        const arq = a[r * 3 + q];
        a[r * 3 + p] = a[p * 3 + r] = c * arp - s * arq;
        a[r * 3 + q] = a[q * 3 + r] = s * arp + c * arq;
      }
    }
    a[p * 4] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q * 4] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p * 3 + q] = a[q * 3 + p] = 0;
    for (let r = 0; r < 3; r += 1) {
      const vrp = v[r * 3 + p];
      const vrq = v[r * 3 + q];
      v[r * 3 + p] = c * vrp - s * vrq;
      v[r * 3 + q] = s * vrp + c * vrq;
    }
  }
  for (let j = 0; j < 3; j += 1) {
    values[j] = a[j * 4];
    const length =
      Math.sqrt(v[j] * v[j] + v[3 + j] * v[3 + j] + v[6 + j] * v[6 + j]) || 1;
    vectors[j][0] = v[j] / length;
    vectors[j][1] = v[3 + j] / length;
    vectors[j][2] = v[6 + j] / length;
  }
  if (values[0] < values[1]) {
    swapAxes(e, 0, 1);
  }
  if (values[0] < values[2]) {
    swapAxes(e, 0, 2);
  }
  if (values[1] < values[2]) {
    swapAxes(e, 1, 2);
  }
  const c0 = vectors[0];
  const c1 = vectors[1];
  const c2 = vectors[2];
  const det =
    c0[0] * (c1[1] * c2[2] - c1[2] * c2[1]) -
    c1[0] * (c0[1] * c2[2] - c0[2] * c2[1]) +
    c2[0] * (c0[1] * c1[2] - c0[2] * c1[1]);
  if (det < 0) {
    c2[0] = -c2[0];
    c2[1] = -c2[1];
    c2[2] = -c2[2];
  }
  return e;
}

// The quaternion of the rotation whose columns are a basis
function quatFromBasis(basis: [Axis, Axis, Axis], out: Quat) {
  const x = basis[0];
  const y = basis[1];
  const z = basis[2];
  const m00 = x[0];
  const m10 = x[1];
  const m20 = x[2];
  const m01 = y[0];
  const m11 = y[1];
  const m21 = y[2];
  const m02 = z[0];
  const m12 = z[1];
  const m22 = z[2];
  const trace = m00 + m11 + m22;
  if (trace > 0) {
    const s = 0.5 / Math.sqrt(trace + 1);
    out.x = (m21 - m12) * s;
    out.y = (m02 - m20) * s;
    out.z = (m10 - m01) * s;
    out.w = 0.25 / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = 2 * Math.sqrt(1 + m00 - m11 - m22);
    out.x = 0.25 * s;
    out.y = (m01 + m10) / s;
    out.z = (m02 + m20) / s;
    out.w = (m21 - m12) / s;
  } else if (m11 > m22) {
    const s = 2 * Math.sqrt(1 + m11 - m00 - m22);
    out.x = (m01 + m10) / s;
    out.y = 0.25 * s;
    out.z = (m12 + m21) / s;
    out.w = (m02 - m20) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m22 - m00 - m11);
    out.x = (m02 + m20) / s;
    out.y = (m12 + m21) / s;
    out.z = 0.25 * s;
    out.w = (m10 - m01) / s;
  }
  const length =
    Math.sqrt(out.x * out.x + out.y * out.y + out.z * out.z + out.w * out.w) ||
    1;
  out.x /= length;
  out.y /= length;
  out.z /= length;
  out.w /= length;
  return out;
}
