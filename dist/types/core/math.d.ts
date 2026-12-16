/** A 3D vector. */
export interface Vec3 {
    x: number;
    y: number;
    z: number;
}
/** A quaternion. */
export interface Quat {
    x: number;
    y: number;
    z: number;
    w: number;
}
/** An RGB color. */
export interface Rgb {
    r: number;
    g: number;
    b: number;
}
/** A symmetric 3x3 matrix, as its six distinct entries. */
export interface Cov {
    xx: number;
    yy: number;
    zz: number;
    xy: number;
    xz: number;
    yz: number;
}
/** The quaternion and covariance math of the splat codecs, matching GpuSplatMath. */
export declare class SplatMath {
    /**
     * Normalizes a quaternion, giving the identity for a zero one.
     *
     * @return out.
     */
    static normalizeQuat(q: Quat, out: Quat): Quat;
    /**
     * Computes the covariance M M^T, where M = R(q) diag(scales).
     *
     * @return out.
     */
    static covFromScaleQuat(scales: Vec3, q: Quat, out: Cov): Cov;
    /**
     * Computes the eigenvalues and eigenvectors of a symmetric 3x3 matrix.
     *
     * @return The eigenvalues in descending order, and the eigenvectors as the
     *   columns of a right-handed basis.
     */
    static symEigens(c: Cov): {
        values: Vec3;
        basis: number[];
    };
    /**
     * Converts an orthonormal basis to a quaternion with w >= 0.
     *
     * @param m The basis, as columns.
     * @return out.
     */
    static basisToQuat(m: number[], out: Quat): Quat;
}
