export type Point2 = [number, number];
export type Point3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';
export type Section = [
    z: number,
    radiusX: number,
    radiusY: number,
    offsetX?: number,
    offsetY?: number,
];

/** Angles are in radians. Modifiers apply in order to the previous result. */
export type Modifier =
    | { kind: 'twist'; angle: number; axis?: Axis }
    | { kind: 'taper'; factor: number; axis?: Axis }
    | { kind: 'bend'; angle: number; axis?: Axis; towards?: Axis }
    | { kind: 'mirror'; axis: Axis }
    | { kind: 'subdivide'; levels: number }
    | { kind: 'displace'; amplitude: number; frequency: number; seed?: number };

type Shape =
    | { kind: 'box'; size: Point3; bevel?: number; segments?: number }
    | { kind: 'sphere'; radius: number; segments?: number; rings?: number }
    | { kind: 'cylinder'; radius: number; height: number; topRadius?: number; segments?: number }
    | { kind: 'torus'; radius: number; tube: number; segments?: number; rings?: number }
    | { kind: 'plane'; size: Point2; segments?: number; rings?: number }
    | { kind: 'lathe'; profile: Point2[]; segments?: number; capped?: boolean }
    | { kind: 'loft'; sections: Section[]; segments?: number; steps?: number; capped?: boolean }
    | { kind: 'extrude'; polygon: Point2[]; depth: number }
    | {
          kind: 'tube';
          path: Point3[];
          radius: number | number[];
          segments?: number;
          steps?: number;
          capped?: boolean;
          closed?: boolean;
      }
    | { kind: 'mesh'; positions: number[]; indices: number[]; uvs?: number[] };

export type Geometry = Shape & { modifiers?: Modifier[] };

/** Indexed triangles, right-handed, Y up. Textured seams can have duplicate vertices. */
export type Mesh = {
    positions: number[];
    indices: number[];
    normals: number[];
    uvs: number[];
};

/** Upper bounds before generation. Bytes count the packed float32 and uint32 buffers. */
export type MeshEstimate = { vertices: number; triangles: number; bytes: number };

export type Bounds = { min: Point3; max: Point3; size: Point3; center: Point3 };

/** Geometry measurements after generation. Topology joins coincident float32 positions. */
export type MeshReport = MeshEstimate &
    Bounds & {
        area: number;
        signedVolume: number;
        weldedVertices: number;
        boundaryEdges: number;
        nonManifoldEdges: number;
        nonManifoldVertices: number;
        inconsistentEdges: number;
        degenerateTriangles: number;
        components: number;
        eulerCharacteristic: number;
        closed: boolean;
    };
