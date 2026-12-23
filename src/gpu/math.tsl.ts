import { TSL, type TslNode } from "./tsl.js";

const {
  Break,
  Fn,
  If,
  Loop,
  abs,
  atan,
  cos,
  cross,
  dot,
  float,
  inverseSqrt,
  mat3,
  max,
  normalize,
  select,
  sin,
  struct,
  transpose,
  vec3,
  vec4,
} = TSL;

const Eigens = struct({ values: "vec3", basis: "mat3" }, "SplatEigens");

const quatRotate = Fn(([q, v]: [TslNode, TslNode]) => {
  const t = cross(q.xyz, v).mul(2.0).toVar();
  return v.add(q.w.mul(t)).add(cross(q.xyz, t));
});

const quatMul = Fn(([q1, q2]: [TslNode, TslNode]) =>
  vec4(
    q1.w.mul(q2.x).add(q1.x.mul(q2.w)).add(q1.y.mul(q2.z)).sub(q1.z.mul(q2.y)),
    q1.w.mul(q2.y).sub(q1.x.mul(q2.z)).add(q1.y.mul(q2.w)).add(q1.z.mul(q2.x)),
    q1.w.mul(q2.z).add(q1.x.mul(q2.y)).sub(q1.y.mul(q2.x)).add(q1.z.mul(q2.w)),
    q1.w.mul(q2.w).sub(q1.x.mul(q2.x)).sub(q1.y.mul(q2.y)).sub(q1.z.mul(q2.z)),
  ),
);

const scaleQuatMatrix = Fn(([s, q]: [TslNode, TslNode]) => {
  return mat3(
    vec3(
      s.x.mul(float(1.0).sub(float(2.0).mul(q.y.mul(q.y).add(q.z.mul(q.z))))),
      s.x.mul(float(2.0).mul(q.x.mul(q.y).add(q.w.mul(q.z)))),
      s.x.mul(float(2.0).mul(q.x.mul(q.z).sub(q.w.mul(q.y)))),
    ),
    vec3(
      s.y.mul(float(2.0).mul(q.x.mul(q.y).sub(q.w.mul(q.z)))),
      s.y.mul(float(1.0).sub(float(2.0).mul(q.x.mul(q.x).add(q.z.mul(q.z))))),
      s.y.mul(float(2.0).mul(q.y.mul(q.z).add(q.w.mul(q.x)))),
    ),
    vec3(
      s.z.mul(float(2.0).mul(q.x.mul(q.z).add(q.w.mul(q.y)))),
      s.z.mul(float(2.0).mul(q.y.mul(q.z).sub(q.w.mul(q.x)))),
      s.z.mul(float(1.0).sub(float(2.0).mul(q.x.mul(q.x).add(q.y.mul(q.y))))),
    ),
  );
});

// Classic Jacobi, the largest pair first as on the CPU, its entries gathered and scattered by
// selects: a runtime matrix index slows whole shaders on ANGLE Metal
const symEigens = Fn(([xxyyzz, xyxzyz]: [TslNode, TslNode]) => {
  const a00 = xxyyzz.x.toVar();
  const a11 = xxyyzz.y.toVar();
  const a22 = xxyyzz.z.toVar();
  const a01 = xyxzyz.x.toVar();
  const a02 = xyxzyz.y.toVar();
  const a12 = xyxzyz.z.toVar();
  // The rows of the rotation, each one an eigenvector once the loop ends
  const r0 = vec3(1.0, 0.0, 0.0).toVar();
  const r1 = vec3(0.0, 1.0, 0.0).toVar();
  const r2 = vec3(0.0, 0.0, 1.0).toVar();

  Loop(16, () => {
    // Each entry is tested against its own diagonal entries, so small axes converge too
    const tol = float(1e-14);
    const done = a01
      .mul(a01)
      .lessThanEqual(tol.mul(abs(a00.mul(a11))))
      .and(a02.mul(a02).lessThanEqual(tol.mul(abs(a00.mul(a22)))))
      .and(a12.mul(a12).lessThanEqual(tol.mul(abs(a11.mul(a22)))));
    If(done, () => {
      Break();
    });

    // The pair (p, q) with the largest entry and the third index k: 0 1 2, 0 2 1 or 1 2 0
    const is12 = abs(a12)
      .greaterThan(max(abs(a01), abs(a02)))
      .toVar();
    const is02 = abs(a02).greaterThan(abs(a01)).and(is12.not()).toVar();
    const is01 = is12.or(is02).not().toVar();
    const app = select(is12, a11, a00).toVar();
    const aqq = select(is01, a11, a22).toVar();
    const apq = select(is12, a12, select(is02, a02, a01)).toVar();
    const akp = select(is01, a02, a01).toVar();
    const akq = select(is12, a02, a12).toVar();
    const rp = select(is12, r1, r0).toVar();
    const rq = select(is01, r1, r2).toVar();

    const phi = atan(apq.mul(2.0), aqq.sub(app)).mul(0.5);
    const c = cos(phi).toVar();
    const s = sin(phi).toVar();
    // Rows p and q, then columns p and q, in the order of the CPU decomposition
    const pp = c
      .mul(c.mul(app).sub(s.mul(apq)))
      .sub(s.mul(c.mul(apq).sub(s.mul(aqq))))
      .toVar();
    const qq = s
      .mul(s.mul(app).add(c.mul(apq)))
      .add(c.mul(s.mul(apq).add(c.mul(aqq))))
      .toVar();
    const kp = c.mul(akp).sub(s.mul(akq)).toVar();
    const kq = s.mul(akp).add(c.mul(akq)).toVar();
    const np = c.mul(rp).sub(s.mul(rq)).toVar();
    const nq = s.mul(rp).add(c.mul(rq)).toVar();

    const zero = float(0.0);
    a00.assign(select(is12, a00, pp));
    a11.assign(select(is01, qq, select(is12, pp, a11)));
    a22.assign(select(is01, a22, qq));
    a01.assign(select(is01, zero, kp));
    a02.assign(select(is02, zero, select(is01, kp, kq)));
    a12.assign(select(is12, zero, kq));
    r0.assign(select(is12, r0, np));
    r1.assign(select(is01, nq, select(is12, np, r1)));
    r2.assign(select(is01, r2, nq));
  });

  const l0 = a00.toVar();
  const l1 = a11.toVar();
  const l2 = a22.toVar();
  const v0 = normalize(r0).toVar();
  const v1 = normalize(r1).toVar();
  const v2 = normalize(r2).toVar();

  const swap = (la: TslNode, lb: TslNode, va: TslNode, vb: TslNode) => {
    If(la.lessThan(lb), () => {
      const l = la.toVar();
      la.assign(lb);
      lb.assign(l);
      const w = va.toVar();
      va.assign(vb);
      vb.assign(w);
    });
  };
  swap(l0, l1, v0, v1);
  swap(l0, l2, v0, v2);
  swap(l1, l2, v1, v2);

  If(dot(cross(v0, v1), v2).lessThan(0.0), () => {
    v2.assign(v2.negate());
  });
  return Eigens(vec3(l0, l1, l2), mat3(v0, v1, v2));
});

// After glam's Quat::from_rotation_axes, as SplatMath.basisToQuat
const basisToQuat = Fn(([basis]: [TslNode]) => {
  const x = basis.element(0).toVar();
  const y = basis.element(1).toVar();
  const z = basis.element(2).toVar();
  const q = vec4(0.0).toVar();

  const set = (four: TslNode, make: (inv: TslNode) => TslNode) => {
    const inv = inverseSqrt(max(four, 1e-30)).mul(0.5).toVar();
    q.assign(make(inv));
  };
  If(z.z.lessThanEqual(0.0), () => {
    const dif10 = y.y.sub(x.x).toVar();
    const omm22 = float(1.0).sub(z.z).toVar();
    If(dif10.lessThanEqual(0.0), () => {
      const four = omm22.sub(dif10).toVar();
      set(four, (inv) =>
        vec4(
          four.mul(inv),
          x.y.add(y.x).mul(inv),
          x.z.add(z.x).mul(inv),
          y.z.sub(z.y).mul(inv),
        ),
      );
    }).Else(() => {
      const four = omm22.add(dif10).toVar();
      set(four, (inv) =>
        vec4(
          x.y.add(y.x).mul(inv),
          four.mul(inv),
          y.z.add(z.y).mul(inv),
          z.x.sub(x.z).mul(inv),
        ),
      );
    });
  }).Else(() => {
    const sum10 = y.y.add(x.x).toVar();
    const opm22 = float(1.0).add(z.z).toVar();
    If(sum10.lessThanEqual(0.0), () => {
      const four = opm22.sub(sum10).toVar();
      set(four, (inv) =>
        vec4(
          x.z.add(z.x).mul(inv),
          y.z.add(z.y).mul(inv),
          four.mul(inv),
          x.y.sub(y.x).mul(inv),
        ),
      );
    }).Else(() => {
      const four = opm22.add(sum10).toVar();
      set(four, (inv) =>
        vec4(
          y.z.sub(z.y).mul(inv),
          z.x.sub(x.z).mul(inv),
          x.y.sub(y.x).mul(inv),
          four.mul(inv),
        ),
      );
    });
  });

  q.assign(normalize(q));
  return select(q.w.lessThan(0.0), q.negate(), q);
});

/** The TSL twin of SplatMath. */
export class GpuSplatMath {
  /** Rotates a vector by a unit quaternion. */
  static readonly quatRotate: (q: TslNode, v: TslNode) => TslNode = quatRotate;
  /** Multiplies quaternions, q1 applied after q2. */
  static readonly quatMul: (q1: TslNode, q2: TslNode) => TslNode = quatMul;

  /** Returns a quaternion's conjugate, the inverse of a unit one. */
  static quatConj(q: TslNode): TslNode {
    return vec4(q.xyz.negate(), q.w);
  }

  /** The upper-left 3x3 of a mat4, since WGSL has no mat3x3(mat4x4) constructor. */
  static mat3FromMat4(m: TslNode): TslNode {
    return mat3(m.element(0).xyz, m.element(1).xyz, m.element(2).xyz);
  }

  /**
   * R(q) * diag(s), as columns.
   *
   * @param quat The unit quaternion.
   */
  static readonly scaleQuatMatrix: (scales: TslNode, quat: TslNode) => TslNode =
    scaleQuatMatrix;

  /** The covariance M M^T with M = R(q) diag(scales), normalizing q. */
  static covFromScaleQuat(scales: TslNode, quat: TslNode): TslNode {
    const m = scaleQuatMatrix(scales, normalize(quat)).toVar();
    return m.mul(transpose(m));
  }

  /** The symmetric matrix of a covariance. */
  static covMatrix(xxyyzz: TslNode, xyxzyz: TslNode): TslNode {
    const d = xxyyzz.toVar();
    const o = xyxzyz.toVar();
    return mat3(vec3(d.x, o.x, o.y), vec3(o.x, d.y, o.z), vec3(o.y, o.z, d.z));
  }

  /**
   * Diagonalizes a symmetric matrix by Jacobi rotations.
   *
   * @return A struct of descending eigenvalues in "values" and right-handed
   *   eigenvector columns in "basis".
   */
  static readonly symEigens: (xxyyzz: TslNode, xyxzyz: TslNode) => TslNode =
    symEigens;

  /**
   * The quaternion of an orthonormal basis, with w >= 0.
   *
   * @param basis The basis, as columns.
   */
  static readonly basisToQuat: (basis: TslNode) => TslNode = basisToQuat;
}
