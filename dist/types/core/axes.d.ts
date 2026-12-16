import type { ArrayData } from "./ArrayData.js";
import type { Cov, Quat, Vec3 } from "./math.js";
import { type Progress } from "./progress.js";
import { type ShDegree, type ShPalette } from "./sh.js";
import { type ExtSplat, type Splat } from "./splats.js";
/** Where +x, +y and +z point, each R or L, U or D, B or F. */
export type CoordinateSystem = "LDB" | "RDB" | "LUB" | "RUB" | "LDF" | "RDF" | "LUF" | "RUF" | "LFD" | "RFD" | "LFU" | "RFU" | "LBD" | "RBD" | "LBU" | "RBU";
/** Converts values between two coordinate systems, in place. */
export interface AxesConverter {
    /** The 3x3 row-major matrix from one system's coordinates to the other's. */
    readonly matrix: number[];
    readonly identity: boolean;
    /** Converts a position or direction in place. */
    vec(v: Vec3): Vec3;
    /**
     * Converts a rotation in place. Convert the scales with it, since the splat's
     * axes turn.
     */
    quat(q: Quat): Quat;
    /** Permutes scales in place as the splat's axes turn. */
    scales(s: Vec3): Vec3;
    /** Converts a covariance in place. */
    cov(c: Cov): Cov;
    /** Converts a splat's center, rotation, scales and normal in place. */
    splat<S extends Splat | ExtSplat>(s: S): S;
    /**
     * Converts SH in place.
     *
     * @param coeffs Coefficient-major RGB values of bands 1 to degree.
     */
    sh(coeffs: Float32Array, degree: ShDegree): Float32Array;
}
/** Converts splats, tables and SH between SPZ's 16 coordinate systems. */
export declare class Axes {
    /** All 16 systems, in SPZ's numbering. */
    static readonly SYSTEMS: readonly CoordinateSystem[];
    /** The 3x3 row-major matrix from one system's coordinates to another's. */
    static matrix(from: CoordinateSystem, to: CoordinateSystem): number[];
    static converter(from: CoordinateSystem, to: CoordinateSystem): AxesConverter;
    /**
     * Converts a table's splat bundle and per-splat SH in place, and sets
     * meta.coordinateSystem.
     *
     * @param [options.from=data.meta.coordinateSystem] The system the data is in.
     * @param [options.shPalette] An SH palette to convert as well.
     */
    static convert(data: ArrayData, to: CoordinateSystem, { from, shPalette, progress, }?: {
        from?: CoordinateSystem;
        shPalette?: ShPalette;
        progress?: Progress;
    }): ArrayData;
}
