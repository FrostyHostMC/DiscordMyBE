// Guards the universal player/mob animation porting contract:
//  1. Bedrock-convention keyframes are NOT mirrored (forward lean stays forward).
//  2. Java sibling parts stay independent of the torso on Bedrock's nested rig (world-pose match).
//  3. PlayerAnimator `player_animation` files map body -> root and torso -> body for ANY namespace.
//  4. Rotation-keyed parts override vanilla; position-only parts/compensation stay additive.
//  5. Clips with no recoverable Java condition get universal inferred states; emotes play on demand.
//  6. Long mod ids never collapse base/overlay controllers onto one identifier.
//  7. scripts.animate never starts the same target twice; Molang stripping keeps valid syntax.
//  8. Mob role classification separates walk/run and picks pure clips.
import assert from 'node:assert/strict';
import path from 'node:path';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({ configFile: path.join(root, 'vite.config.ts'), root, logLevel: 'error', server: { middlewareMode: true }, appType: 'custom' });

const deg = (v) => (v * Math.PI) / 180;
function rot(e) {
  const [x, y, z] = e.map(deg);
  const rx = [[1, 0, 0], [0, Math.cos(x), -Math.sin(x)], [0, Math.sin(x), Math.cos(x)]];
  const ry = [[Math.cos(y), 0, Math.sin(y)], [0, 1, 0], [-Math.sin(y), 0, Math.cos(y)]];
  const rz = [[Math.cos(z), -Math.sin(z), 0], [Math.sin(z), Math.cos(z), 0], [0, 0, 1]];
  const mul = (a, b) => a.map((row, i) => b[0].map((_, j) => row.reduce((s, _v, k) => s + a[i][k] * b[k][j], 0)));
  return mul(mul(rz, ry), rx);
}
const apply = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const J = (p) => [p[0], 24 - p[1], p[2]];
const first = (channel) => (Array.isArray(channel) ? channel : channel ? Object.values(channel)[0] : [0, 0, 0]);

try {
  const { retargetJavaPlayerHierarchy } = await server.ssrLoadModule('/src/utils/playerHierarchyRetarget.ts');
  const { inferClipStates, parseClipFacets } = await server.ssrLoadModule('/src/utils/animationStateInference.ts');
  const { dedupeAnimateEntries } = await server.ssrLoadModule('/src/utils/animateEntryDedupe.ts');
  const { stripUnsupportedQueries } = await server.ssrLoadModule('/src/utils/bedrockPostProcess.ts');
  const { classifyClipRoles } = await server.ssrLoadModule('/src/utils/geckolibImporter.ts');
  const { synthesizePlayerAnimationController } = await server.ssrLoadModule('/src/utils/playerAnimationController.ts');
  const { createZipArchive, readZipArchive } = await server.ssrLoadModule('/src/utils/zip.ts');
  const { decompileAndInspectJarAsync } = await server.ssrLoadModule('/src/utils/javaDecompiler.ts');
  const { autoConfigureExperimentsForMod } = await server.ssrLoadModule('/src/utils/bedrockCapabilityQuery.ts');
  const { convertJavaToBedrockAddon } = await server.ssrLoadModule('/src/utils/bedrockGenerator.ts');

  // 1 + 2. Torso lean with an independently posed arm.
  {
    const clip = { loop: true, animation_length: 1, bones: { body: { rotation: [15, 0, 0] }, rightArm: { rotation: [40, 0, 0] } } };
    const { clips, compensationOnlyBones } = retargetJavaPlayerHierarchy({ c: clip });
    const out = clips.c.bones;
    assert.deepEqual(first(out.body.rotation), [15, 0, 0], 'torso rotation must not be mirrored');
    assert.ok(compensationOnlyBones.c?.includes('head'), 'un-keyed head under an animated torso receives a compensation track');
    // World pose of a point 10px down the right arm: Java sibling vs Bedrock nested.
    const pivotArm = J([-5, 22, 0]);
    const javaPoint = apply(rot([40, 0, 0]), [0, 10, 0]).map((v, i) => v + pivotArm[i]);
    const torso = rot(first(out.body.rotation));
    const local = rot(first(out.rightArm.rotation));
    const off = first(out.rightArm.position ?? [0, 0, 0]);
    const rel = [pivotArm[0] - 0 + off[0], pivotArm[1] - 0 - off[1], pivotArm[2] + off[2]];
    const childOrigin = apply(torso, rel);
    const bedrockPoint = apply(torso, apply(local, [0, 10, 0])).map((v, i) => v + childOrigin[i]);
    const error = Math.hypot(...javaPoint.map((v, i) => v - bedrockPoint[i]));
    assert.ok(error < 1e-3, `arm world pose mismatch ${error}`);
  }

  // 5. Universal inference: sibling-aware, mutually exclusive, emotes withheld.
  {
    const names = ['idle', 'walk', 'run', 'crouch', 'crouch_walk', 'walk_backwards', 'jump', 'attack', 'shield', 'shield_sneak', 'emote_wave', 'backflip'];
    const { inferred } = inferClipStates(names.map((name) => ({ clipId: name, name, bones: name.includes('attack') || name.includes('shield') ? ['rightArm'] : ['body', 'leftLeg'] })), 'player');
    const cond = (name) => inferred.get(name)?.condition ?? '';
    assert.ok(cond('walk').includes('!query.is_sprinting') && cond('walk').includes('!(query.is_sneaking)'));
    assert.ok(cond('run').includes('query.is_sprinting'));
    assert.ok(cond('crouch').includes('query.is_sneaking') && cond('crouch').includes('<= 0.05'), 'posture without motion is that posture\'s idle');
    assert.equal(inferred.get('walk_backwards')?.movementScript?.backward, true, 'backwards walking is resolved by the behaviour script');
    for (const [name, state] of inferred) assert.ok(!/position_delta|movement_direction/.test(state.condition), `${name} uses a query minecraft:player cannot evaluate`);
    assert.ok(cond('idle').includes('query.is_on_ground'), 'ground states exclude airborne siblings');
    assert.equal(inferred.get('attack')?.layer, 'overlay');
    assert.ok(cond('shield').includes('!(query.is_sneaking)') && cond('shield_sneak').includes('query.is_sneaking'));
    assert.ok(!inferred.has('emote_wave') && !inferred.has('backflip'), 'emotes / unknown compounds are never auto-started');
    assert.equal(parseClipFacets('backflip'), null);
  }

  // 6. Long mod ids keep distinct base and overlay controllers.
  {
    const clip = { loop: true, animation_length: 1, bones: { rightArm: { rotation: [1, 0, 0] } } };
    const result = synthesizePlayerAnimationController({
      modId: 'a_very_long_mod_identifier_exceeding_thirty_two_chars',
      clips: { a: clip, b: clip },
      triggers: [
        { clipId: 'a', shortName: 'a', concept: 'moving', condition: 'query.is_sneaking', javaEvidence: 'x', status: 'mapped', scriptDriven: false, perspective: 'third', layer: 'base', note: '' },
        { clipId: 'b', shortName: 'b', concept: 'using-item', condition: 'query.is_using_item', javaEvidence: 'x', status: 'mapped', scriptDriven: false, perspective: 'third', layer: 'overlay', note: '' },
      ],
      companions: { a: 'a_additive' },
    });
    assert.equal(new Set(result.controllerIds).size, 2, `controller ids collided: ${result.controllerIds}`);
    assert.equal(Object.keys(result.files).length, 2);
    const baseDoc = JSON.parse(Object.values(result.files).find((json) => json.includes('"a"')));
    const states = Object.values(baseDoc.animation_controllers)[0].states;
    assert.ok(Object.values(states).some((state) => JSON.stringify(state.animations) === JSON.stringify(['a', 'a_additive'])), 'companion plays in the same state');
  }

  // 7. Animate de-dup by resolved target; paren-aware Molang stripping.
  {
    const files = { 'entity/x.entity.json': JSON.stringify({ 'minecraft:client_entity': { description: { animations: { ctrl: 'controller.animation.x', 'controller.animation.x': 'controller.animation.x' }, scripts: { animate: ['ctrl', 'controller.animation.x'] } } } }) };
    const report = dedupeAnimateEntries(files);
    assert.equal(report.entriesRemoved, 1);
    assert.deepEqual(JSON.parse(files['entity/x.entity.json'])['minecraft:client_entity'].description.scripts.animate, ['ctrl']);
    const stripped = stripUnsupportedQueries('a || (b && !(c || (query.has_target && d)))', ['query.has_target']);
    assert.equal((stripped.match(/\(/g) ?? []).length, (stripped.match(/\)/g) ?? []).length, `unbalanced: ${stripped}`);
    assert.ok(stripped.includes('!(c)'), stripped);
  }

  // 8. Mob roles.
  {
    const roles = classifyClipRoles(['animation.m.walk', 'animation.m.run', 'animation.m.idle_to_walk', 'animation.m.idle', 'animation.m.attack_bite', 'animation.m.death']);
    assert.equal(roles.walk, 'animation.m.walk');
    assert.equal(roles.run, 'animation.m.run');
    assert.equal(roles.idle, 'animation.m.idle');
    assert.equal(roles.attack, 'animation.m.attack_bite');
  }

  // 3 + 4 + 5 end to end: a PlayerAnimator pack under an arbitrary namespace.
  {
    const clipDoc = (name, bones, loop = true) => JSON.stringify({ format_version: '1.8.0', animations: { [name]: { loop, animation_length: 1, bones } } });
    const archive = createZipArchive([
      { path: 'pack.mcmeta', data: JSON.stringify({ pack: { pack_format: 15, description: 'x' } }) },
      { path: 'assets/anynamespace/player_animation/idle.json', data: clipDoc('idle', { torso: { rotation: [10, 0, 0] }, body: { position: [0, -1, 0] }, head: { position: [0, 0.5, 0] }, rightArm: { rotation: [5, 0, 0] } }) },
      { path: 'assets/anynamespace/player_animation/walk.json', data: clipDoc('walk', { torso: { rotation: [15, 0, 0] }, leftLeg: { rotation: { '0': [30, 0, 0], '0.5': [-30, 0, 0], '1': [30, 0, 0] } } }) },
      { path: 'assets/anynamespace/player_animation/dance_party.json', data: clipDoc('dance_party', { rightArm: { rotation: [90, 0, 0] } }) },
    ]);
    const entries = await readZipArchive(archive, { maxEntries: 100, maxEntryBytes: 1 << 24, maxTotalBytes: 1 << 26 });
    const brief = 'Port to Bedrock';
    const inspection = await decompileAndInspectJarAsync(entries, 'anyanims.zip', {});
    const automatic = autoConfigureExperimentsForMod(brief, entries, '1.26.63');
    const result = await convertJavaToBedrockAddon({ brief, fileName: 'anyanims.zip', entries, decompileData: inspection, enableUpscaling: false, targetVersion: automatic.targetVersion, experimentConfig: automatic.config, enableGeyser: false, geyserVersion: '2.6.0', onLog: () => {}, onAutoRepairTrigger: () => {} });
    const bundle = await readZipArchive(result.zipBytes, { maxEntries: 100, maxEntryBytes: 1 << 26, maxTotalBytes: 1 << 27 });
    const rpEntry = bundle.find((entry) => /resource/i.test(entry.path) && entry.path.endsWith('.mcpack'));
    const rp = await readZipArchive(rpEntry.data, { maxEntries: 1000, maxEntryBytes: 1 << 26, maxTotalBytes: 1 << 27 });
    const text = (p) => new TextDecoder().decode(rp.find((entry) => entry.path === p)?.data ?? new Uint8Array());
    const anims = JSON.parse(text('animations/player_ported.animation.json')).animations;
    const idle = anims['animation.player.player.idle'];
    const idleAdd = anims['animation.player.player.idle_additive'];
    assert.ok(idle?.override_previous_animation === true && idle.bones.body && idle.bones.rightArm, 'rotation-keyed parts override');
    assert.ok(idleAdd && !idleAdd.override_previous_animation && idleAdd.bones.root?.position && idleAdd.bones.head, 'whole-body root and head stay additive');
    assert.deepEqual(first(idle.bones.body.rotation), [10, 0, 0], 'torso keeps authored sign');
    const triggers = result.playerTriggers.triggers;
    assert.equal(triggers.find((t) => t.clipId.endsWith('.walk'))?.status, 'approximated');
    assert.equal(triggers.find((t) => t.clipId.endsWith('.dance_party'))?.concept, 'emote');
    assert.equal(result.playerEntityWiring.clipsActivated, 3, 'every clip has an activation path');
  }

  console.log('[PASS] Player convention, sibling compensation, PlayerAnimator format, override split, universal inference, on-demand emotes, controller ids, animate de-dup, Molang stripping, and mob roles.');
} finally {
  await server.close();
}
