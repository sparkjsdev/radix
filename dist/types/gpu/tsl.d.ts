import * as TSLStrict from "three/tsl";
/** A TSL node, typed any since @types/three's per-type nodes would need casts everywhere. */
export type TslNode = any;
/** three/tsl with node types loosened to TslNode. */
export declare const TSL: Record<keyof typeof TSLStrict, TslNode>;
export declare function texelCoord(texel: TslNode, yBits: TslNode, yMask: TslNode): {
    x: any;
    y: any;
    layer: any;
};
