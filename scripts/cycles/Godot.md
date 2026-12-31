# Godot color transforms

The numeric color transforms in [display.mjs](display.mjs) adapt the SDR
curves and color spaces used by Godot 4.7. See the [tonemap shader](https://github.com/godotengine/godot/blob/4.7/servers/rendering/renderer_rd/shaders/effects/tonemap.glsl),
[environment defaults](https://github.com/godotengine/godot/blob/4.7/scene/resources/environment.h),
[Allen Pestaluky's curve](https://allenwp.com/blog/2025/05/29/allenwp-tonemapping-curve/)
and [Godot contributors](https://github.com/godotengine/godot/blob/4.7/AUTHORS.md).

Copyright (c) 2025 Allen Pestaluky
Copyright (c) 2014-present Godot Engine contributors (see AUTHORS.md).
Copyright (c) 2007-2014 Juan Linietsky, Ariel Manzur.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
