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

/** A local brush stamp. A stroke's center is also the origin of its flattening plane. */
export type Brush = {
    center: Point3;
    radius: number;
    falloff?: 'smooth' | 'linear' | 'constant';
} & (
    | { mode: 'inflate'; amount: number }
    | { mode: 'drag'; delta: Point3 }
    | { mode: 'smooth'; strength: number }
    | { mode: 'flatten'; normal: Point3; strength?: number }
);

/** Angles are in radians. Modifiers apply in order to the previous result. */
export type Modifier =
    | { kind: 'twist'; angle: number; axis?: Axis }
    | { kind: 'taper'; factor: number; axis?: Axis }
    | { kind: 'bend'; angle: number; axis?: Axis; towards?: Axis }
    | { kind: 'mirror'; axis: Axis }
    | { kind: 'subdivide'; levels: number }
    | { kind: 'loop'; levels: number }
    | { kind: 'sculpt'; strokes: Brush[]; symmetry?: Axis }
    | { kind: 'solidify'; thickness: number; offset?: number }
    | { kind: 'extrudeRegion'; triangle: number; distance: number; inset?: number }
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

/** Nearest hit in local coordinates. Triangle IDs and barycentric weights follow index order. */
export type MeshHit = {
    triangle: number;
    distance: number;
    point: Point3;
    normal: Point3;
    faceNormal: Point3;
    barycentric: Point3;
    uv: Point2;
    frontFacing: boolean;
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
