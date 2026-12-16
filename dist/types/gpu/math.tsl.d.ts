import { type TslNode } from "./tsl.js";
/** The TSL twin of SplatMath. */
export declare class GpuSplatMath {
    /** Rotates a vector by a unit quaternion. */
    static readonly quatRotate: (q: TslNode, v: TslNode) => TslNode;
    /** Multiplies quaternions, q1 applied after q2. */
    static readonly quatMul: (q1: TslNode, q2: TslNode) => TslNode;
    static quatConj(q: TslNode): TslNode;
    /** The upper-left 3x3 of a mat4, since WGSL has no mat3x3(mat4x4) constructor. */
    static mat3FromMat4(m: TslNode): TslNode;
    /**
     * R(q) * diag(s), as columns.
     *
     * @param quat The unit quaternion.
     */
    static readonly scaleQuatMatrix: (scales: TslNode, quat: TslNode) => TslNode;
    /** The covariance M M^T with M = R(q) diag(scales), normalizing q. */
    static covFromScaleQuat(scales: TslNode, quat: TslNode): TslNode;
    /** The symmetric matrix of a covariance. */
    static covMatrix(xxyyzz: TslNode, xyxzyz: TslNode): TslNode;
    /**
     * Diagonalizes a symmetric matrix by Jacobi rotations.
     *
     * @return A struct of descending eigenvalues in "values" and right-handed
     *   eigenvector columns in "basis".
     */
    static readonly symEigens: (xxyyzz: TslNode, xyxzyz: TslNode) => TslNode;
    /**
     * The quaternion of an orthonormal basis, with w >= 0.
     *
     * @param basis The basis, as columns.
     */
    static readonly basisToQuat: (basis: TslNode) => TslNode;
}
