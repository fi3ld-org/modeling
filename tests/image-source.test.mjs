import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';
import {
    editProject,
    emptyProject,
    encodeImage,
    exportGlb,
    importGlb,
    packProject,
    ProjectCompiler,
    readProject,
    surfaceAtHit,
    validateProject,
} from '../src/index.ts';

function chunk(name, data) {
    const bytes = Buffer.alloc(12 + data.length);
    bytes.writeUInt32BE(data.length);
    bytes.write(name, 4);
    bytes.set(data, 8);
    bytes.writeUInt32BE(crc32(bytes.subarray(4, -4)), bytes.length - 4);
    return bytes;
}

// Flat grayscale pixels with a contrasting corner. Real dimensions and
// DEFLATE payload without shipping a large fixture or a host image library.
function image(width, height = width) {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    const bytes = Buffer.alloc((width + 1) * height);
    bytes[1] = 255;
    return Buffer.concat([
        Buffer.from('89504e470d0a1a0a', 'hex'),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(bytes)),
        chunk('IEND', Buffer.alloc(0)),
    ]);
}
function scene(base, options = {}) {
    const p = emptyProject();
    p.meshes.panel = { kind: 'box', size: [2, 1, 1] };
    p.textures.poster = encodeImage({ size: 4096, credit: 'Studio', base, ...options });
    p.materials.ink = { color: '#ffffff', texture: 'poster' };
    p.scenes.main.nodes.panel = { mesh: 'panel', material: 'ink' };
    return p;
}

test('4K original survives lower-resolution playback, reopening and full-resolution GLB import/export', async () => {
    const base = image(4096, 2048),
        normal = image(2048),
        orm = image(256),
        ao = image(128);
    const p = scene(base, { size: 2048, normal, orm, ao, occlusion: 0.6, alpha: true });
    const text = JSON.stringify(p);
    assert.ok(text.length < 30000);
    const compiler = new ProjectCompiler();
    const first = await compiler.compile(readProject(text));
    const packet = packProject(first).textures.poster;
    assert.equal(packet.encoded, true);
    assert.equal(packet.size, 2048);
    for (const [key, expected] of Object.entries({ data: base, normal, orm, ao }))
        assert.deepEqual(Buffer.from(packet[key], 'base64'), expected);
    assert.equal(packProject(await compiler.compile(text), first).textures.poster, null);
    const sample = surfaceAtHit(first, {
        mesh: 'panel',
        triangle: 0,
        material: 'ink',
        localPoint: [0, 0, 0],
        barycentric: [1, 0, 0],
    });
    assert.equal(sample.texture, 'poster');
    assert.ok(sample.textureUV);
    assert.equal(sample.texel, undefined);
    const glb = exportGlb(first);
    for (const size of [1024, 2048, 4096]) {
        const { edits } = await importGlb(glb, { id: 'work', credit: 'Studio', size });
        const restored = editProject(emptyProject(), edits);
        assert.deepEqual(restored.textures.work_tex0, { ...p.textures.poster, size });
    }
    p.textures.poster.size = 4096;
    const full = await compiler.compile(p);
    assert.equal(packProject(full, first).textures.poster.size, 4096);
    assert.deepEqual(exportGlb(full), glb);
    const preview = await compiler.compile(p, { imageSizeLimit: 512 });
    assert.equal(packProject(preview, full).textures.poster.size, 512);
    assert.deepEqual(exportGlb(preview), glb);
    assert.equal(p.textures.poster.size, 4096);
    await assert.rejects(compiler.compile(p, { imageSizeLimit: 123 }), /image size/);
});

test('compressed images reject malformed data, budget overflow and edits requiring decoded texels', () => {
    const base = image(64);
    for (const bad of [
        base.subarray(0, -1),
        image(4097, 1),
        Buffer.from('not an image'),
        new Uint8Array(12000000),
    ])
        assert.throws(() => scene(bad), /PNG|JPEG|image/);
    const corrupt = Buffer.from(base);
    corrupt[42] ^= 1;
    assert.throws(() => scene(corrupt), /PNG checksum/);
    const p = scene(base);
    for (const mutate of [
        (t) => (t.base.mimeType = 'image/jpeg'),
        (t) => (t.base.data[0] = '!'),
        (t) => (t.base.bytes = -1),
        (t) => (t.size = 8192),
        (t) => (t.strokes = []),
        (t) => (t.occlusion = 0.1),
        (t) => (t.height = { uri: 'external' }),
    ]) {
        const copy = structuredClone(p);
        mutate(copy.textures.poster);
        assert.throws(() => validateProject(copy));
    }
    p.textures.projection = { kind: 'wrap', mesh: 'panel', source: 'poster', size: 64 };
    assert.throws(() => validateProject(p), /compressed image/);
    const original = scene(image(4096));
    for (let i = 0; i < 4; i++) original.textures['copy' + i] = original.textures.poster;
    assert.throws(() => validateProject(original), /image pixel budget/);
});

test(
    'Godot loads compressed planes at their aspect ratio with mipmaps and independent AO',
    { skip: !process.env.GODOT },
    async (t) => {
        const dir = mkdtempSync(join(tmpdir(), 'modeling-images-'));
        t.after(() => rmSync(dir, { recursive: true, force: true }));
        for (const file of ['project.godot', 'materials.gd', 'water.gd'])
            copyFileSync(new URL('../godot/' + file, import.meta.url), join(dir, file));
        const source = scene(image(4096, 2048), {
            size: 2048,
            normal: image(128),
            orm: image(32),
            ao: image(16),
            height: image(64),
            occlusion: 0.5,
        });
        const packed = packProject(await new ProjectCompiler().compile(source));
        writeFileSync(join(dir, 'fixture.json'), JSON.stringify(packed.textures.poster));
        writeFileSync(
            join(dir, 'check.gd'),
            `
extends SceneTree
const Materials=preload("res://materials.gd")
func _initialize()->void:
    var data:Dictionary=JSON.parse_string(FileAccess.get_file_as_string("res://fixture.json"))
    var image:=Materials.image_plane(data,"data")
    assert(image.get_size()==Vector2i(2048,1024))
    assert(Materials.upload(image)!=null and image.has_mipmaps())
    data.size=4096
    var tex:=Materials.make_texture(data)
    assert(tex.get_size()==Vector2(4096,2048))
    var mat:=Materials.build({"texture":"p","color":"#ffffff","heightScale":1.0},{"p":tex}) as StandardMaterial3D
    assert(mat.normal_enabled and mat.normal_texture.get_width()==128)
    assert(mat.heightmap_enabled and mat.heightmap_texture.get_width()==64)
    assert(mat.ao_enabled and mat.ao_texture.get_width()==16 and mat.roughness_texture.get_width()==32)
    var jpg:=Image.create_empty(128,64,false,Image.FORMAT_RGB8)
    jpg.fill(Color.RED)
    var bytes:=jpg.save_jpg_to_buffer()
    var file:=FileAccess.open("res://original.jpg",FileAccess.WRITE)
    file.store_buffer(bytes)
    file.close()
    data.data=Marshalls.raw_to_base64(bytes)
    assert(Materials.image_plane(data,"data").get_size()==Vector2i(128,64))
    data.normal=""
    assert(Materials.make_texture(data)==null)
    print("IMAGES VERIFIED")
    quit()
`
        );
        const result = spawnSync(
            process.env.GODOT,
            [
                '--headless',
                '--audio-driver',
                'Dummy',
                '--path',
                dir,
                '--script',
                'res://check.gd',
                '--log-file',
                join(dir, 'test.log'),
                '--quit-after',
                '3',
            ],
            { encoding: 'utf8', timeout: 30000 }
        );
        if (result.error) throw result.error;
        const out = result.stdout + '\n' + result.stderr;
        assert.equal(result.status, 0, out);
        assert.doesNotMatch(out, /SCRIPT ERROR|ERROR:|failed to load|leaked/i);
        assert.match(out, /IMAGES VERIFIED/);
        const jpg = readFileSync(join(dir, 'original.jpg'));
        const glb = exportGlb(await new ProjectCompiler().compile(scene(jpg)));
        const { edits } = await importGlb(glb, { id: 'work', size: 4096 });
        const restored = editProject(emptyProject(), edits).textures.work_tex0;
        assert.equal(restored.base.mimeType, 'image/jpeg');
        assert.deepEqual(Buffer.from(restored.base.data.join(''), 'base64'), jpg);
    }
);
