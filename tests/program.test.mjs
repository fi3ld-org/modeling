import assert from 'node:assert/strict';
import test from 'node:test';
import {
    bakeProgram,
    buildMesh,
    editProject,
    emptyProject,
    inspectGenerator,
    inspectMesh,
    packProject,
    ProjectCompiler,
    readExpandedProject,
    readProject,
} from '../src/index.ts';

const scooter = {
    kind: 'program',
    params: { width: 0.42, steps: 24 },
    material: 'paint',
    source: [
        '// A swept, tapered fairing and three individual curved vents',
        'let length=1.3;',
        'patch shell(steps*2,steps) wrapU {',
        '  let a=tau*u;',
        '  let r=width*(0.6+0.4*sin(pi*v));',
        '  point(r*sin(a),length*v,0.68*r*cos(a)+0.25*v^2);',
        '}',
        'patch vent(16,3) repeat(3) material black-rubber {',
        '  let t=(i+1)/(n+1)*0.45+0.24+0.015*v;',
        '  let a=mix(-0.9,0.9,u);',
        '  let r=width*(0.6+0.4*sin(pi*t))+0.006;',
        '  point(r*sin(a),length*t,0.68*r*cos(a)+0.25*t^2);',
        '}',
    ],
};

function model(value = scooter) {
    const p = emptyProject();
    p.materials.paint = { color: '#ee9933' };
    p.materials['black-rubber'] = { color: '#222222' };
    return editProject(p, [
        { op: 'generate', id: 'scooter', value },
        { op: 'node', id: 'bike', scene: 'main', value: { model: 'scooter' } },
    ]);
}

test('editable fairing retains its source, independent vents and exact realized meshes', async () => {
    const p = model(),
        text = JSON.stringify(p);
    assert.deepEqual(p.meshes, {});
    assert.deepEqual(readProject(text).models.scooter.generator, scooter);
    const page = inspectGenerator(p, 'scooter', 1, 2);
    assert.equal(page.total, 4);
    assert.deepEqual(
        page.nodes.map((node) => node.id),
        ['vent_0', 'vent_1']
    );
    assert.equal(page.nodes[0].part.material, 'black-rubber');
    assert.equal(page.diagnostics.triangles, 48 * 24 * 2 + 3 * 16 * 3 * 2);
    assert.equal(page.diagnostics.parts.shell.vertices, 49 * 25);
    assert.ok(
        page.diagnostics.parts.vent_0.bounds.max[1] < page.diagnostics.parts.vent_1.bounds.min[1]
    );
    const q = editProject(p, [
        {
            op: 'node',
            model: 'scooter',
            id: 'vent_0',
            value: { mesh: 'scooter_vent_0', material: 'paint' },
        },
    ]);
    assert.equal(inspectGenerator(q, 'scooter', 1, 1).nodes[0].overridden, true);
    const baked = editProject(q, [{ op: 'realize', id: 'scooter' }]);
    assert.ok(JSON.stringify(baked).length > 50 * text.length);
    assert.deepEqual(readExpandedProject(JSON.stringify(q)), baked);
    assert.deepEqual(readProject(JSON.stringify(baked)), baked);
    assert.equal(baked.models.scooter.generator, undefined);
    assert.equal(baked.models.scooter.nodes.vent_0.material, 'paint');
    assert.equal(baked.meshes.scooter_shell.kind, 'mesh');
    const compiler = new ProjectCompiler();
    assert.deepEqual(
        packProject(await compiler.compile(q)),
        packProject(await compiler.compile(baked))
    );
    assert.equal(JSON.stringify(p), text);
});

test('head features change locally while spherical poles and smooth normals stay closed', () => {
    const portrait = {
        id: 'bust',
        params: { nose: 0.16 },
        source: [
            'patch head(96,80) wrapU {',
            ' let t=pi*(v-0.5); let a=tau*u;',
            ' let y=sin(t); let z=cos(t)*cos(a);',
            ' let x=cos(t)*sin(a)*(0.66+0.1*smoothstep(-0.7,0.35,y));',
            ' let bridge=nose*gaussian(x,0,0.085)*gaussian(y,0.025,0.23);',
            ' let eye=gaussian(abs(x),0.29,0.14)*gaussian(y,0.14,0.095);',
            ' let lip=gaussian(y,-0.33+0.28*x^2,0.047)*gaussian(x,0,0.19);',
            ' let face=smoothstep(0.35,0.78,z)*(bridge-0.1*eye+0.055*lip);',
            ' point(x,y,0.85*z+face);',
            '}',
        ],
    };
    const result = bakeProgram(portrait);
    const mesh = buildMesh(result.meshes.bust_head),
        report = inspectMesh(mesh);
    assert.equal(report.closed, true);
    assert.equal(report.degenerateTriangles, 0);
    assert.equal(report.eulerCharacteristic, 2);
    assert.ok(report.signedVolume > 0);
    assert.equal(result.diagnostics.parts.head.poles, 2);
    assert.equal(result.diagnostics.triangles, 96 * 79 * 2);
    for (const [a, b] of result.meshes.bust_head.smoothSeams) {
        assert.deepEqual(
            mesh.normals.slice(a * 3, a * 3 + 3),
            mesh.normals.slice(b * 3, b * 3 + 3)
        );
        assert.notDeepEqual(mesh.uvs.slice(a * 2, a * 2 + 2), mesh.uvs.slice(b * 2, b * 2 + 2));
    }
    const flat = bakeProgram({ ...portrait, params: { nose: 0 } });
    // Compare the same front-center sample. The lip can be the furthest
    // point when the bridge is absent.
    const tip = mesh.uvs.findIndex((u, k) => k % 2 === 0 && u === 0 && mesh.uvs[k + 1] === 0.5) / 2;
    assert.ok(tip >= 0);
    const delta = mesh.positions[3 * tip + 2] - flat.meshes.bust_head.positions[3 * tip + 2];
    assert.ok(Math.abs(delta - 0.16 * Math.exp(-0.5 * (0.025 / 0.23) ** 2)) < 1e-6);
    assert.equal(report.min[2], flat.diagnostics.parts.head.bounds.min[2]);
    assert.deepEqual(result, bakeProgram(JSON.parse(JSON.stringify(portrait))));
});

function bake(source, options = {}) {
    return bakeProgram({ id: 'm', source, ...options });
}
const run = (source) => buildMesh(bake(source).meshes.m_p);

test('both wrapping axes preserve UV order, smooth torus corners and reversible winding', () => {
    const sphere =
        'patch p(16,32) wrapV flip {let t=pi*u; point(sin(t)*sin(tau*v),-cos(t),sin(t)*cos(tau*v));}';
    const result = inspectMesh(run(sphere));
    assert.ok(result.signedVolume > 4 && result.closed);
    assert.equal(inspectMesh(run(sphere.replace('flip', ''))).signedVolume, -result.signedVolume);
    const ring = run(
        'patch p(32,16) wrapU wrapV {let r=1+0.2*cos(tau*v);point(r*sin(tau*u),0.2*sin(tau*v),r*cos(tau*u));}'
    );
    const topology = inspectMesh(ring);
    assert.equal(topology.closed, true);
    assert.equal(topology.eulerCharacteristic, 0);
    assert.ok(topology.signedVolume > 0);
    assert.deepEqual(ring.uvs.slice(-2), [1, 1]);
    assert.deepEqual(ring.normals.slice(-3), ring.normals.slice(0, 3));
    const plane = run('patch p(1,1){ point(u,v,0); }');
    assert.deepEqual(plane.normals.slice(0, 3), [0, 0, 1]);
    assert.deepEqual(plane.uvs, [0, 0, 1, 0, 0, 1, 1, 1]);
});

test('numeric expressions use conventional precedence, constant lets and finite guarded math', () => {
    const mesh = run([
        'let r=2^3^2 - 2*2^2 + -2^2;',
        'let q=exp(log(3))+sqrt(4)+pow(2,-1)+1e-1;',
        'patch p(1,1){',
        ' let b=atan2(1,0)+atan(0)+acos(1)+asin(0)-pi/2;',
        ' let t=clamp(2,0,1)+floor(.8)+ceil(.8)+round(.8)+sign(-2);',
        ' point(u+r+b,v+q,min(3,5)+max(2,7)+hypot(3,4)+tan(0)+t+5%2);',
        '}',
    ]);
    assert.deepEqual(mesh.positions.slice(0, 3), [500, Math.fround(5.6), 18]);
    assert.deepEqual(mesh.positions.slice(-3), [501, Math.fround(6.6), 18]);
});

test('cache reuses identical recipes, invalidates live parameter changes, and rolls back failures', async () => {
    const compiler = new ProjectCompiler();
    const p = model();
    const first = await compiler.compile(p);
    p.scenes.main.nodes.bike.position = [2, 0, 0];
    const moved = await compiler.compile(p);
    assert.equal(moved.meshes.scooter_shell, first.meshes.scooter_shell);
    const params = p.models.scooter.generator.params;
    params.width = 0;
    await assert.rejects(compiler.compile(p), /Degenerate/);
    params.width = 0.42;
    assert.equal((await compiler.compile(p)).meshes.scooter_shell, first.meshes.scooter_shell);
    params.width = 0.65;
    const updated = await compiler.compile(p);
    assert.notEqual(updated.meshes.scooter_shell, first.meshes.scooter_shell);
    assert.ok(inspectMesh(updated.meshes.scooter_shell).size[0] > 1.29);
    delete p.materials.paint;
    await assert.rejects(compiler.compile(p), /missing material/);
});

test('syntax, names, math and geometry failures reject the complete source edit with locations', () => {
    const p = model(),
        text = JSON.stringify(p);
    const invalid = [
        ['patch p(2,2){point(Math.sin(u),v,0);}', /unexpected character/],
        ['patch p(2,2){point(globalThis,v,0);}', /unknown name/],
        ['patch p(2,2){point(constructor(1),v,0);}', /unknown name/],
        ['patch p(2,2){let u=0;point(u,v,0);}', /reserved/],
        ['let a=a; patch p(2,2){point(u,v,a);}', /unknown name/],
        ['patch p(2,2){point(1/0,v,0);}', /constant arithmetic/],
        ['patch p(2,2){point(u,v,1e99);}', /number out of range/],
        ['patch p(2,2){point(u,v,1e6);}', /coordinate out of range/],
        ['patch p(2,2){point(u,v,1\u002f(u-.5));}', /u=0.5/],
        [['patch p(2,2){', 'point(u,v,sqrt(-v));', '}'], /program 2:.*invalid arithmetic/],
        ['patch p(2,2){point(u,v);}', /expected ,/],
        ['patch p(2,2){point(u,v,0)}', /expected ;/],
        ['patch p(2,2){point(u,v,0);', /unexpected end|expected }/],
        ['patch p(2,2) wrapU {point(u,v,0);}', /three intervals/],
        ['patch p(2,2) flip flip {point(u,v,0);}', /duplicate/],
        ['patch p(2,2){point(1,1,1);}', /Degenerate/],
        ['patch p(4,1) wrapU {point(v,v,v);}', /adjacent poles/],
        ['patch p(1,1){point(u,v,0);} patch p(1,1){point(u,v,0);}', /duplicate/],
    ];
    for (const [source, reason] of invalid) {
        assert.throws(
            () =>
                editProject(p, [
                    { op: 'generate', id: 'scooter', value: { kind: 'program', source } },
                ]),
            reason
        );
    }
    assert.throws(
        () =>
            editProject(p, [
                {
                    op: 'put',
                    collection: 'meshes',
                    id: 'scooter_shell',
                    value: { kind: 'box', size: [1, 1, 1] },
                },
            ]),
        /already used/
    );
    assert.equal(JSON.stringify(p), text);
});

test('work, nesting, names and aggregate operation limits are bounded before large allocations', () => {
    const plane = 'patch p(1,1){point(u,v,0);}';
    for (const params of [
        { u: 2 },
        { sin: 0 },
        { 'not-an-id': 3 },
        { k: Infinity },
        { k: 'hi' },
        { k: 1e6 },
        null,
    ])
        assert.throws(() => bake(plane, { params }));
    for (const source of [
        undefined,
        [],
        {},
        '',
        ' '.repeat(1025),
        Array(257).fill(''),
        Array(20).fill(' '.repeat(900)),
        Array(10).fill('+'.repeat(500)),
        'patch p(1,1){point(' + '-'.repeat(100) + 'u,v,0);}',
        'patch p(1,1){point(' + 'u^'.repeat(100) + '1,v,0);}',
        'patch p(1.5,2){point(u,v,0);}',
        'patch p(257,1){point(u,v,0);}',
        'patch p(1,1) repeat(65){point(u,v,0);}',
    ])
        assert.throws(() => bake(source));
    assert.throws(() => bake('patch p(256,256){point(u,v,0);}'), /vertex budget/);
    assert.throws(
        () => bake('patch p(127,127){point(u,v,u' + '+1'.repeat(300) + ');}'),
        /operation budget/
    );
    assert.throws(
        () => bakeProgram({ id: 'm', source: 'patch p(16,16){point(u,v,1/u);}' }, 100),
        /project operation budget/
    );
    const slow = ['patch p(63,63){point(u,v,u', ...Array(3).fill('+1'.repeat(250)), ');}'];
    const p = emptyProject();
    for (const id of ['one', 'two', 'three'])
        p.models[id] = { nodes: {}, generator: { kind: 'program', source: slow } };
    assert.throws(() => readProject(JSON.stringify(p)), /project operation budget/);
});

test('signed zero in parameters and output stays stable across JSON storage', () => {
    const recipe = {
        id: 'm',
        params: { zero: -0 },
        source: 'patch p(1,1){point(-u,v,atan2(zero,-1));}',
    };
    const baked = bakeProgram(recipe);
    assert.deepEqual(baked, bakeProgram(JSON.parse(JSON.stringify(recipe))));
    assert.deepEqual(baked, JSON.parse(JSON.stringify(baked)));
});
