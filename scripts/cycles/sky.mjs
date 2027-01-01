import { lightColor, scalar } from './materials.mjs';
import { panorama } from './panorama.mjs';

function gradient(env) {
    return {
        nodes: `<separate_xyz name="axis"/>
<math name="upper" math_type="greater_than" value2="0"/>
<math name="rise" math_type="absolute"/>
<math name="curve" math_type="power" value2="0.52"/>
<mix name="pole" color1="${lightColor(env.ground ?? '#43657b')}" color2="${lightColor(env.sky ?? '#4283b4')}"/>
<mix name="gradient" color1="${lightColor(env.horizon ?? '#c8dde0')}"/>`,
        links: `<connect from="ray position" to="axis vector"/>
<connect from="axis y" to="upper value1"/>
<connect from="axis y" to="rise value1"/>
<connect from="rise value" to="curve value1"/>
<connect from="upper value" to="pole fac"/>
<connect from="curve value" to="gradient fac"/>
<connect from="pole color" to="gradient color2"/>`,
    };
}

// For Cycles backgrounds Geometry.Position is the world ray direction.
// The player uses Y up and blends in linear light (materials.gd, STUDIO).
// Softboxes already have area emitters, so do not paint them into the sky.
export function world(env, panoramas, asset) {
    const mapped = env.panorama !== undefined;
    const contribution = env.skyFill ?? (mapped ? 1 : 0);
    if (!Number.isFinite(contribution) || contribution < 0 || contribution > 1)
        throw new Error('Expected skyFill between zero and one');
    if (!mapped && contribution === 0 && !env.softboxes?.length) {
        // Preserve the original constant world for scenes without sky lighting.
        const color = lightColor(env.horizon ?? env.sky ?? '#a7c7df');
        const strength = scalar((env.fill ?? 0.8) * 0.62);
        return (
            `<background><background name="dome" color="${color}" strength="${strength}"/>` +
            '<connect from="dome background" to="output surface"/></background>'
        );
    }

    // Keep the visible background independent of the ambient contribution.
    // All non-camera paths see the same radiance, including direct light samples.
    const strength = scalar((env.fill ?? 0.57) * 0.57);
    const { nodes, links } = mapped ? panorama(env, panoramas, asset) : gradient(env);
    return `<background>
<geometry name="ray"/>
${nodes}
<mix name="ambient" color1="${lightColor(env.ambient ?? '#dbeafe')}" fac="${scalar(contribution)}"/>
<background name="light" strength="${strength}"/>
<background name="dome" strength="1"/>
<light_path name="path"/>
<mix_closure name="view"/>
${links}
<connect from="gradient color" to="dome color"/>
<connect from="gradient color" to="ambient color2"/>
<connect from="ambient color" to="light color"/>
<connect from="path is_camera_ray" to="view fac"/>
<connect from="light background" to="view closure1"/>
<connect from="dome background" to="view closure2"/>
<connect from="view closure" to="output surface"/>
</background>`;
}
