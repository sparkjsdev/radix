/** Params every splat of a render shares, since the draw reads them too. */
export interface SplatViewParams {
    /**
     * How far each Gaussian is drawn, in standard deviations.
     *
     * @default Math.sqrt(8)
     */
    maxStdDev: number;
    /**
     * The alpha below which fragments and splats are dropped.
     *
     * @default 0.5 / 255
     */
    minAlpha: number;
    /**
     * 1 for Gaussian falloff, 0 for flat discs.
     *
     * @default 1
     */
    falloff: number;
}
/** Params per object, over the view's and the renderer's. */
export interface SplatObjectParams {
    /**
     * Whether LoD opacities above 1 grow the splat instead of its opacity.
     *
     * @default true
     */
    lodInflate: boolean;
    /**
     * The anti-aliasing blur with opacity compensation, in pixel area units.
     *
     * @default 0.3
     */
    blurAmount: number;
    /**
     * The blur without opacity compensation, in pixel area units.
     *
     * @default 0
     */
    preBlurAmount: number;
    /**
     * How far outside the frustum ewa keeps splat centers, in NDC.
     *
     * @default 1.4
     */
    clipXY: number;
    /**
     * The radius below which splats are culled, in pixels.
     *
     * @default 0
     */
    minPixelRadius: number;
    /**
     * The largest radius drawn, in pixels.
     *
     * @default 512
     */
    maxPixelRadius: number;
    /**
     * The opacity times area in pixels below which ewa culls a splat.
     *
     * @default 0
     */
    minContribution: number;
    /**
     * The distance to the depth of field's focal plane, or 0 for none.
     *
     * @default 0
     */
    focalDistance: number;
    /**
     * The tangent of half the aperture angle, or 0 for no depth of field.
     *
     * @default 0
     */
    apertureTan: number;
    /**
     * How far outside the view the CPU sort keeps splats, in NDC plus their
     * reach, or 0 for no limit. With it set, re-sort when the view turns.
     *
     * @default 0
     */
    sortGuard: number;
    /**
     * The highest spherical-harmonics band drawn, 0 to 4.
     *
     * @default 4
     */
    maxShDegree: number;
}
declare const nodes: {
    minAlpha: any;
    maxStdDev: any;
    falloff: any;
    lodInflate: any;
    blurAmount: any;
    preBlurAmount: any;
    clipXY: any;
    minPixelRadius: any;
    maxPixelRadius: any;
    minContribution: any;
    focalDistance: any;
    apertureTan: any;
    sortGuard: any;
    maxShDegree: any;
};
/** The view and object params as uniform nodes, each under its param's name. */
export type SplatParamNodes = typeof nodes;
export declare class SplatParams {
    static readonly VIEW: Readonly<SplatViewParams>;
    static readonly OBJECT: Readonly<SplatObjectParams>;
    static readonly nodes: {
        minAlpha: any;
        maxStdDev: any;
        falloff: any;
        lodInflate: any;
        blurAmount: any;
        preBlurAmount: any;
        clipXY: any;
        minPixelRadius: any;
        maxPixelRadius: any;
        minContribution: any;
        focalDistance: any;
        apertureTan: any;
        sortGuard: any;
        maxShDegree: any;
    };
    static setView(params: SplatViewParams): void;
    static setObject(params: SplatObjectParams, overrides?: Partial<SplatObjectParams>): void;
}
export {};
