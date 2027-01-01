import type { BufferMesh } from '../buffer.ts';

export type Point2 = [number, number];
export type CurvePoint =
    | Point2
    | [number, number, number, number]
    | [number, number, number, number, number, number];
export type Contour = CurvePoint[];
export type OutlineIsland = { outer: Contour; holes?: Contour[] };
export type Outline = { kind: 'outline'; islands: OutlineIsland[]; depth: number; steps?: number };
export type Lettering = {
    kind: 'lettering';
    text: string;
    height: number;
    depth: number;
    steps?: number;
    tracking?: number;
    align?: 'left' | 'center' | 'right';
    width?: number;
    slant?: number;
};
export type Point3 = [number, number, number];
export type Axis = 'x' | 'y' | 'z';
export type TopologyKind = 'vertex' | 'edge' | 'face' | 'boundary';
export type MeshSelection = { kind: TopologyKind; ids: number[] };
export type TopologyModifier =
    | {
          kind: 'transformSelection';
          selection: MeshSelection;
          translation?: Point3;
          rotation?: Point3;
          scale?: Point3;
          pivot?: Point3;
      }
    | { kind: 'deleteFaces'; faces: number[] }
    | { kind: 'extrudeFaces'; faces: number[]; distance: number; inset?: number }
    | { kind: 'fillBoundary'; boundary: number }
    | { kind: 'bridgeBoundaries'; boundaries: [number, number]; offset?: number }
    | { kind: 'splitEdges'; edges: number[]; ratio?: number }
    | {
          kind: 'bevel';
          /** Welded edge IDs or all folds of at least 30 degrees. */
          edges: number[] | 'sharp';
          /** Local setback on each incident plane. */
          width: number;
          segments?: number;
          smooth?: boolean;
      }
    | {
          kind: 'packUV';
          source?: 'box' | 'uv' | 'conformal';
          padding?: number;
          rotate?: boolean;
          /** Extra cuts at welded edge IDs, only for conformal unwrapping. */
          seams?: number[];
      }
    | {
          kind: 'projectUV';
          projection: 'planar' | 'box' | 'cylindrical' | 'spherical';
          axis?: Axis;
          faces?: number[];
          scale?: Point2;
          offset?: Point2;
          rotation?: number;
      };
export type TopologySelector = {
    kind?: TopologyKind;
    ids?: number[];
    around?: { kind: TopologyKind; id: number };
    offset?: number;
    limit?: number;
};

/** IDs refer to the current mesh. A face ID is the triangle index returned by pickMesh. */
export type TopologyItem =
    | {
          kind: 'vertex';
          id: number;
          position: Point3;
          boundary: number | null;
          valence: number;
          neighbors: number[];
          edges: number[];
          faces: number[];
          renderCount: number;
          copies: { id: number; uv: Point2; normal: Point3 }[];
      }
    | {
          kind: 'edge';
          id: number;
          vertices: number[];
          positions: Point3[];
          faces: number[];
          boundary: number | null;
          length: number;
          /** Unsigned angle between geometric face normals. Open edges have only one side. */
          bendDegrees: number | null;
          split: boolean;
          uvSeam: boolean;
          normalSeam: boolean;
      }
    | {
          kind: 'face';
          id: number;
          vertices: number[];
          renderVertices: number[];
          positions: Point3[];
          uvs: Point2[];
          normal: Point3;
          area: number;
          edges: number[];
          neighbors: (number | null)[];
      }
    | {
          kind: 'boundary';
          id: number;
          size: number;
          length: number;
          vertices: number[];
          edges: number[];
      };

export type TopologyPage = {
    kind: TopologyKind;
    counts: {
        vertices: number;
        edges: number;
        faces: number;
        boundaries: number;
        renderVertices: number;
    };
    total: number;
    offset: number;
    items: TopologyItem[];
    nextOffset?: number;
};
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

/** A stored displacement uses an incident edge and the welded normal as its frame. */
export type SculptLayer = {
    level: number;
    strength?: number;
    topology: string;
    offsets: [vertex: number, along: number, x: number, y: number, z: number][];
};
export type SculptLayerInput = {
    level: number;
    strokes: Brush[];
    symmetry?: Axis;
    strength?: number;
};
export type MultiresModifier = {
    kind: 'multires';
    levels: number;
    preview?: number;
    scheme?: 'linear' | 'loop';
    layers?: SculptLayer[];
};

/** Angles are in radians. Modifiers apply in order to the previous result. */
export type Modifier =
    | TopologyModifier
    | MultiresModifier
    | { kind: 'twist'; angle: number; axis?: Axis }
    | { kind: 'taper'; factor: number; axis?: Axis }
    | { kind: 'bend'; angle: number; axis?: Axis; towards?: Axis }
    | { kind: 'mirror'; axis: Axis }
    | { kind: 'subdivide'; levels: number }
    | { kind: 'loop'; levels: number }
    | {
          kind: 'remesh';
          length: number;
          iterations?: number;
          smoothing?: number;
          featureAngle?: number;
          maxSplits?: number;
      }
    | { kind: 'sculpt'; strokes: Brush[]; symmetry?: Axis }
    | { kind: 'solidify'; thickness: number; offset?: number }
    | { kind: 'extrudeRegion'; triangle: number; distance: number; inset?: number }
    | { kind: 'displace'; amplitude: number; frequency: number; seed?: number };

/** A quad control net. Vertex IDs address positions. UV pairs follow the four corners of each face. */
export type Cage = {
    kind: 'cage';
    positions: number[];
    quads: number[];
    levels: 0 | 1 | 2 | 3 | 4;
    creases?: [number, number][];
    cornerUVs?: number[];
    modifiers?: Modifier[];
};

/** Structural edits address the authored controls, before subdivision or mesh modifiers. */
export type CageTopologyEdit =
    | { op: 'cutLoop'; id: string; edge: [number, number]; fractions?: number[] }
    | {
          op: 'extendQuads';
          id: string;
          quads: number[];
          distance: number;
          inset?: number;
          sharp?: boolean;
      };

/** Clamped rational B-spline patch. Columns follow U and vary fastest. */
export type Nurbs = {
    kind: 'nurbs';
    columns: number;
    rows: number;
    positions: number[];
    weights?: number[];
    degree?: [number, number];
    knotsU?: number[];
    knotsV?: number[];
    segments?: [number, number];
    modifiers?: Modifier[];
};

/** A sequential smooth union or subtraction, in the mesh's local coordinates. */
export type ImplicitPart = {
    operation?: 'union' | 'subtract';
    blend?: number;
} & (
    | { kind: 'capsule'; start: Point3; end: Point3; radius: number | [number, number] }
    | { kind: 'ellipsoid'; center: Point3; radii: Point3; rotation?: Point3 }
);

export type ImplicitShape = {
    kind: 'implicit';
    parts: ImplicitPart[];
    resolution?: number;
    blend?: number;
    maxTriangles?: number;
    modifiers?: Modifier[];
};

type Shape =
    | BufferMesh
    | ImplicitShape
    | Nurbs
    | Cage
    | { kind: 'box'; size: Point3; bevel?: number; segments?: number }
    | { kind: 'sphere'; radius: number; segments?: number; rings?: number }
    | {
          kind: 'dome';
          radius: number;
          radii: Point2;
          offset?: Point2;
          segments?: number;
          rings?: number;
      }
    | { kind: 'cylinder'; radius: number; height: number; topRadius?: number; segments?: number }
    | { kind: 'torus'; radius: number; tube: number; segments?: number; rings?: number }
    | { kind: 'plane'; size: Point2; segments?: number; rings?: number }
    | { kind: 'lathe'; profile: Point2[]; segments?: number; capped?: boolean }
    | {
          kind: 'revolve';
          /** Closed cross-section of [radius, axial position] pairs in either winding. */
          profile: Point2[];
          segments?: number;
          axis?: Axis;
          start?: number;
          angle?: number;
          /** Hard corners by authored profile index. Omit for all, [] for none. */
          creases?: number[];
      }
    | { kind: 'loft'; sections: Section[]; segments?: number; steps?: number; capped?: boolean }
    | { kind: 'extrude'; polygon: Point2[]; depth: number }
    | Outline
    | Lettering
    | {
          kind: 'tube';
          path: Point3[];
          radius: number | number[];
          segments?: number;
          steps?: number;
          capped?: boolean;
          closed?: boolean;
      }
    | {
          kind: 'mesh';
          positions: number[];
          indices: number[];
          uvs?: number[];
          /** UV copies sharing a normal with an earlier slot at exactly the same position. */
          smoothSeams?: [slot: number, first: number][];
      };

export type Geometry = Shape & { modifiers?: Modifier[] };

/** Final UV islands. Only the coordinates, indices and shading data go to the renderer. */
export type UVAtlas = {
    source: 'box' | 'uv' | 'conformal';
    padding: number;
    scale: number;
    coverage: number;
    islandByFace: Uint16Array;
    islands: {
        firstTriangle: number;
        triangles: number;
        min: Point2;
        max: Point2;
        origin: Point2;
        rotated: boolean;
        fallback?: 'box';
    }[];
};

/** Indexed triangles, right-handed, Y up. Textured seams can have duplicate vertices. */
export type Mesh = {
    positions: number[];
    indices: number[];
    normals: number[];
    uvs: number[];
    atlas?: UVAtlas;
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
