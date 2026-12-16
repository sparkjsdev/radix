import * as THREE from "three/webgpu";
/** Fly turns about the camera, and orbit about the target in front of it. */
export type CameraControlsMode = "fly" | "orbit";
/** The inertia of keys, sticks and pointer glides. */
export interface CameraControlsInertia {
    /**
     * Seconds for keys and sticks to reach or leave full turn speed, or 0 for
     * none.
     *
     * @default 0.15
     */
    look: number;
    /**
     * Seconds for keys and sticks to reach or leave full speed, or 0 for none.
     *
     * @default 0.15
     */
    move: number;
    /**
     * Seconds a pointer turn glides on after release, or 0 for none.
     *
     * @default 0.15
     */
    pointerLook: number;
    /**
     * Seconds a pointer pan or slide glides on after release, or 0 for none.
     *
     * @default 0.15
     */
    pointerMove: number;
}
/** The settings of CameraControls. */
export interface CameraControlsSettings {
    /**
     * The current mode.
     *
     * @default "fly"
     */
    mode: CameraControlsMode;
    /**
     * The speed of keys and sticks, in meters per second.
     *
     * @default 1
     */
    moveSpeed: number;
    /**
     * The turn speed of keys and sticks, in radians per second.
     *
     * @default 2
     */
    lookSpeed: number;
    /**
     * Radians turned per pixel dragged.
     *
     * @default 0.003
     */
    pointerLookSpeed: number;
    /**
     * Meters panned or slid per pixel, per unit of distance in orbit mode.
     *
     * @default 0.002
     */
    pointerPanSpeed: number;
    /**
     * The zoom per wheel unit, about 100 to a notch: meters in fly mode, a factor
     * of exp(zoomSpeed) in orbit mode.
     *
     * @default 0.0015
     */
    zoomSpeed: number;
    /**
     * The closest orbit distance, in meters.
     *
     * @default 0.05
     */
    minDistance: number;
    /**
     * The farthest orbit distance, in meters.
     *
     * @default 1000
     */
    maxDistance: number;
    /**
     * The speed factor of Shift and the fast gamepad and XR buttons.
     *
     * @default 5
     */
    fastMultiplier: number;
    /**
     * The speed factor of Ctrl and the slow gamepad and XR buttons.
     *
     * @default 0.2
     */
    slowMultiplier: number;
    /**
     * The speed factor while Caps Lock is on.
     *
     * @default 10
     */
    capsMultiplier: number;
    /**
     * Inverts horizontal pointer turns.
     *
     * @default true in mobile browsers, else false
     */
    invertLookX: boolean;
    /**
     * Inverts vertical pointer turns.
     *
     * @default true in mobile browsers, else false
     */
    invertLookY: boolean;
    /**
     * Inverts pans and slides.
     *
     * @default false
     */
    invertPan: boolean;
    /**
     * Inverts zooming.
     *
     * @default false
     */
    invertZoom: boolean;
    /**
     * Inverts the gamepad's look stick vertically.
     *
     * @default false
     */
    invertStickY: boolean;
    /**
     * In fly mode, a click captures the pointer for looking until a click or Esc.
     *
     * @default false
     */
    pointerLock: boolean;
    inertia: CameraControlsInertia;
    /**
     * The KeyboardEvent.code that switches mode, or "" for none.
     *
     * @default "KeyF"
     */
    modeKey: string;
    /**
     * Milliseconds between two presses that make the second drag slide, or 0 for
     * never.
     *
     * @default 300
     */
    doublePress: number;
    /**
     * Stick values below this fraction of the travel count as 0.
     *
     * @default 0.1
     */
    stickDeadZone: number;
    /**
     * The speed of the XR sticks, in meters per second.
     *
     * @default 1
     */
    xrMoveSpeed: number;
    /**
     * The turn speed of the XR sticks, in radians per second.
     *
     * @default 4
     */
    xrTurnSpeed: number;
}
/** The part of renderer.xr that the controls read. */
export interface XrInput {
    isPresenting: boolean;
    getSession(): XRSession | null;
}
/**
 * Orbit and fly camera controls for pointer, touch, keys, gamepads and WebXR.
 *
 * Fly turns about the camera, orbit about the target distance ahead, both in
 * the parent frame. Switching mode keeps the view.
 *
 * - Left drag, one finger: look, or orbit the target.
 * - Double press, then drag: slide.
 * - Right drag, two fingers: pan. In fly mode with pick set, orbit the picked
 *   point.
 * - Wheel, middle drag, pinch: move forward and back, or zoom.
 * - WASD, arrows, Q, E, PgUp, PgDn: move. Shift is fast, Ctrl slow, Caps Lock
 *   faster.
 * - Insert, Delete: turn. Home, End: look up and down. F: switch mode.
 * - Gamepad: left stick moves, right stick looks, LB and RB move down and up,
 *   LT and RT are slow and fast.
 * - WebXR: left stick moves, right stick turns, left trigger and grip move up
 *   and down, right trigger and grip are fast and slow.
 */
export declare class CameraControls {
    static readonly DEFAULTS: CameraControlsSettings;
    readonly canvas: HTMLCanvasElement;
    /** The camera, or an object carrying it. */
    object: THREE.Object3D;
    /**
     * The current settings. Assigning them skips onChange.
     */
    settings: CameraControlsSettings;
    /**
     * The orbit radius, in meters.
     *
     * @default 2
     */
    distance: number;
    /**
     * Whether input moves the object.
     *
     * @default true
     */
    enabled: boolean;
    /** Called after set, reset or the mode key change the settings. */
    onChange?: (settings: CameraControlsSettings) => void;
    /** The XR manager whose controllers move the rig while presenting. */
    xr?: XrInput;
    /**
     * What the XR sticks move. Its parent must be the scene.
     *
     * @default the object's parent
     */
    rig?: THREE.Object3D;
    /**
     * The point under a canvas position in CSS pixels, in the parent frame, which
     * a fly-mode right drag orbits.
     */
    pick?: (x: number, y: number) => Promise<THREE.Vector3 | undefined>;
    private pageDefaults;
    private pivot?;
    private pivotLook;
    private pivotDrag;
    private pointers;
    private lastPress;
    private keys;
    private capsLock;
    private look;
    private pan;
    private zoom;
    private keyLookVelocity;
    private keyMoveVelocity;
    private pointerLookVelocity;
    private pointerPanVelocity;
    private dragStart;
    private dragMoves;
    private lastTime?;
    private abort;
    /**
     * Starts reading input from the canvas and the document.
     *
     * @param options.object The camera, or an object carrying it.
     * @param [options.settings] The page's defaults over CameraControls.DEFAULTS.
     * @param [options.xr] renderer.xr, for moving the rig with XR controllers.
     * @param [options.rig=object.parent] What the XR sticks move. Its parent must
     *   be the scene.
     */
    constructor({ canvas, object, settings, xr, rig, }: {
        canvas: HTMLCanvasElement;
        object: THREE.Object3D;
        settings?: Partial<CameraControlsSettings>;
        xr?: XrInput;
        rig?: THREE.Object3D;
    });
    dispose(): void;
    /**
     * The current mode. Switching keeps the view.
     */
    get mode(): CameraControlsMode;
    set mode(mode: CameraControlsMode);
    /** Changes some settings and calls onChange. */
    set(settings: Partial<CameraControlsSettings>): void;
    /** Goes back to the settings the page passed, and calls onChange. */
    reset(): void;
    /** Returns the orbit target, in the parent frame. */
    getTarget(out?: THREE.Vector3): THREE.Vector3;
    /**
     * Faces a point and orbits it.
     *
     * @param target The point to face, in the parent frame.
     */
    lookAt(target: THREE.Vector3): void;
    /**
     * Applies the input since the last call. Call it once per frame.
     *
     * @return Whether the object moved.
     */
    update(): boolean;
    private clearInput;
    private locked;
    private pointerDown;
    private pointerMove;
    private applyMove;
    private drag;
    private pointerUp;
    private keyDown;
    private updateXr;
}
