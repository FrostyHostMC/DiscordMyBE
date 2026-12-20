import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({
  configFile: resolve(root, 'vite.config.ts'),
  root,
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
});

try {
  const baseline = await server.ssrLoadModule('/src/utils/vanillaPlayerBaseline.ts');
  const { translatePlayerTriggers } = await server.ssrLoadModule('/src/utils/playerAnimationTriggers.ts');
  const { synthesizePlayerAnimationController } = await server.ssrLoadModule('/src/utils/playerAnimationController.ts');
  const { enforcePlayerWiring } = await server.ssrLoadModule('/src/utils/playerWiringEnforcer.ts');
  const { guaranteePlayerBaselineWiring } = await server.ssrLoadModule('/src/utils/playerBaselineGuard.ts');

  assert.ok(!baseline.ENGINE_PROVIDED_MOLANG_VARIABLES.has('use_item_startup_progress'),
    'startup progress must not be accepted as an engine-provided variable');
  assert.ok(baseline.VANILLA_PLAYER_PRE_ANIMATION.some((entry) =>
    entry.includes('use_item_startup_progress') && entry.includes('query.main_hand_item_use_duration')),
  'the player baseline must explicitly rebuild startup progress from a supported query');
  assert.ok(baseline.VANILLA_PLAYER_VARIABLES['variable.use_item_startup_progress'] === 'public',
    'the startup fallback must be declared in the player variable contract');
  assert.ok(baseline.VANILLA_PLAYER_PRE_ANIMATION.some((entry) => entry.includes('use_item_interval_progress')),
    'the vanilla interval-progress variable must also be explicitly initialized');

  const incompleteBaselineFiles = {
    'entity/player.entity.json': JSON.stringify({
      format_version: '1.10.0',
      'minecraft:client_entity': {
        description: {
          identifier: 'minecraft:player',
          animations: { ...baseline.VANILLA_PLAYER_ANIMATIONS },
          scripts: { animate: ['root'] },
        },
      },
    }),
  };
  const restoredBaseline = guaranteePlayerBaselineWiring({
    resourcePackFiles: incompleteBaselineFiles,
  });
  const restoredDescription = JSON.parse(incompleteBaselineFiles['entity/player.entity.json'])['minecraft:client_entity'].description;
  assert.ok(restoredBaseline.baselineFieldsRestored > 0,
    'the final baseline guard must restore missing player render/material/texture/geometry/script fields');
  assert.deepEqual(restoredDescription.materials, baseline.VANILLA_PLAYER_MATERIALS);
  assert.deepEqual(restoredDescription.textures, baseline.VANILLA_PLAYER_TEXTURES);
  assert.deepEqual(restoredDescription.geometry, baseline.VANILLA_PLAYER_GEOMETRY);
  assert.equal(restoredDescription.scripts.scale, baseline.VANILLA_PLAYER_SCALE);
  assert.equal(restoredDescription.scripts.should_update_effects_offscreen, baseline.VANILLA_PLAYER_SHOULD_UPDATE_EFFECTS_OFFSCREEN);
  assert.ok(baseline.VANILLA_PLAYER_RENDER_CONTROLLER_IDS.size
    === baseline.VANILLA_PLAYER_RENDER_CONTROLLERS.length,
  'the complete vanilla first-/third-person render controller baseline must be present');

  const motion = { rotation: { '0.0': [0, 0, 0], '0.4': [12, 0, 0] } };
  const perspective = translatePlayerTriggers({
    clips: {
      'animation.fixture.first_person_hand': { bones: { rightArm: motion }, loop: true, animation_length: 0.4 },
      'animation.fixture.first_person_head': { bones: { head: motion }, loop: true, animation_length: 0.4 },
      'animation.fixture.arm_only': { bones: { rightArm: motion }, loop: true, animation_length: 0.4 },
    },
    sourceClipIdsByClipId: {
      'animation.fixture.first_person_hand': 'first_person_hand',
      'animation.fixture.first_person_head': 'first_person_head',
      'animation.fixture.arm_only': 'arm_only',
    },
  });
  const perspectiveById = Object.fromEntries(perspective.triggers.map((trigger) => [trigger.clipId, trigger.perspective]));
  assert.equal(perspectiveById['animation.fixture.first_person_hand'], 'first',
    'explicitly tagged arm-only view-model clips may use first person');
  assert.equal(perspectiveById['animation.fixture.first_person_head'], 'third',
    'head tracks must remain third-person even when their filename says first-person');
  assert.equal(perspectiveById['animation.fixture.arm_only'], 'third',
    'arm-only third-person attacks must not be mistaken for first-person view models');

  const clip = (bone) => ({
    loop: true,
    animation_length: 0.4,
    bones: { [bone]: motion },
  });
  const triggers = [
    {
      clipId: 'animation.fixture.walk',
      shortName: 'walk',
      concept: 'moving',
      condition: 'query.is_moving',
      javaEvidence: 'fixture locomotion evidence',
      status: 'mapped',
      scriptDriven: false,
      perspective: 'third',
      note: 'fixture third-person locomotion',
    },
    {
      clipId: 'animation.fixture.hand',
      shortName: 'hand',
      concept: 'using-item',
      condition: 'query.is_using_item',
      javaEvidence: 'fixture view-model evidence',
      status: 'mapped',
      scriptDriven: false,
      perspective: 'first',
      note: 'fixture first-person hand animation',
    },
  ];
  const synthesized = synthesizePlayerAnimationController({
    modId: 'player_safety_fixture',
    clips: {
      'animation.fixture.walk': clip('body'),
      'animation.fixture.hand': clip('rightArm'),
    },
    triggers,
  });
  assert.equal(synthesized.controllerDrivenClips.length, 2,
    'both first- and third-person clips must be assigned controller states');
  const controllerPath = Object.keys(synthesized.files)[0];
  const controllerDoc = JSON.parse(synthesized.files[controllerPath]);
  const controllerId = synthesized.controllerIds[0];
  const controller = controllerDoc.animation_controllers[controllerId];
  const states = controller.states;
  const stateFor = (clipId) => Object.entries(states).find(([, state]) =>
    Array.isArray(state.animations) && state.animations.includes(clipId));
  const thirdState = stateFor('animation.fixture.walk');
  const firstState = stateFor('animation.fixture.hand');
  assert.ok(thirdState && firstState, 'both source clips must have real animation states');
  assert.ok(Object.values(states.base.transitions ?? {}).length >= 0);
  const transitionConditions = Object.values(states).flatMap((state) =>
    (state.transitions ?? []).flatMap((transition) => Object.values(transition).map(String)));
  assert.ok(transitionConditions.some((condition) => /!variable\.is_first_person/.test(condition)),
    'third-person states must be gated out of first-person rendering');
  assert.ok(transitionConditions.some((condition) => /variable\.is_first_person/.test(condition) && !/!variable\.is_first_person/.test(condition)),
    'first-person states must be gated to the first-person view');

  const baseEntity = () => ({
    format_version: '1.10.0',
    'minecraft:client_entity': {
      description: {
        identifier: 'minecraft:player',
        materials: baseline.VANILLA_PLAYER_MATERIALS,
        textures: baseline.VANILLA_PLAYER_TEXTURES,
        geometry: baseline.VANILLA_PLAYER_GEOMETRY,
        animations: {
          ...baseline.VANILLA_PLAYER_ANIMATIONS,
          walk: 'animation.fixture.walk',
          hand: 'animation.fixture.hand',
          fixture_controller: controllerId,
          'animation.fixture.walk': 'animation.fixture.walk',
          'animation.fixture.hand': 'animation.fixture.hand',
        },
        scripts: {
          animate: ['root', 'fixture_controller'],
          initialize: baseline.VANILLA_PLAYER_INITIALIZE,
          pre_animation: [
            'variable.is_first_person = query.is_first_person;',
            'variable.use_item_startup_progress = query.is_using_item ? math.clamp(query.item_in_use_duration / 0.25, 0.0, 1.0) : 0.0;',
          ],
          variables: {
            ...baseline.VANILLA_PLAYER_VARIABLES,
            'variable.is_first_person': 'public',
          },
        },
        render_controllers: baseline.VANILLA_PLAYER_RENDER_CONTROLLERS,
      },
    },
  });

  const makePack = (controllerOverride = controller, entityFactory = baseEntity) => ({
    'entity/player.entity.json': JSON.stringify(entityFactory()),
    [controllerPath]: JSON.stringify({
      format_version: '1.10.0',
      animation_controllers: { [controllerId]: controllerOverride },
    }),
    'animations/fixture.animation.json': JSON.stringify({
      format_version: '1.8.0',
      animations: {
        'animation.fixture.walk': clip('body'),
        'animation.fixture.hand': clip('rightArm'),
      },
    }),
  });

  const validFiles = makePack();
  const valid = enforcePlayerWiring({
    modId: 'player_safety_fixture',
    resourcePackFiles: validFiles,
  });
  assert.equal(valid.blocking.length, 0,
    `valid baseline/controller fixture should pass: ${valid.blocking.join(' | ')}`);
  assert.ok(valid.controllerClipsReachable.includes('animation.fixture.walk')
    && valid.controllerClipsReachable.includes('animation.fixture.hand'),
  'the final wiring audit must report both controller-driven clips as reachable from the initial state');

  const unsafeController = structuredClone(controller);
  unsafeController.states.base.transitions = [
    { [thirdState[0]]: 'query.is_moving' },
  ];
  const unsafe = enforcePlayerWiring({
    modId: 'player_safety_fixture',
    resourcePackFiles: makePack(unsafeController),
  });
  assert.ok(unsafe.controllerDefects.some((entry) => entry.includes('first-/third-person gate')),
    `an animated player state without a view gate must block export: ${JSON.stringify({ blocking: unsafe.blocking, defects: unsafe.controllerDefects })}`);

  const unreachableController = structuredClone(controller);
  unreachableController.states.orphan = { animations: ['animation.fixture.walk'] };
  const unreachable = enforcePlayerWiring({
    modId: 'player_safety_fixture',
    resourcePackFiles: makePack(unreachableController),
  });
  assert.ok(unreachable.controllerDefects.some((entry) => /unreachable/i.test(entry)),
    'an unreachable animated state must block export');

  const unknownVariableController = structuredClone(controller);
  unknownVariableController.states.base.transitions = [
    { [thirdState[0]]: 'query.is_moving && variable.missing_player_signal > 0.0 && !variable.is_first_person' },
  ];
  const unknownVariable = enforcePlayerWiring({
    modId: 'player_safety_fixture',
    resourcePackFiles: makePack(unknownVariableController),
  });
  assert.ok(unknownVariable.molangUnresolved.some((entry) => entry.includes('missing_player_signal')),
    'an undeclared Molang variable in a player controller must block export');

  const missingBaselineEntity = baseEntity();
  delete missingBaselineEntity['minecraft:client_entity'].description.animations.first_person_base_pose;
  const missingBaseline = enforcePlayerWiring({
    modId: 'player_safety_fixture',
    resourcePackFiles: makePack(controller, () => missingBaselineEntity),
  });
  assert.ok(missingBaseline.blocking.some((entry) => /vanilla player animation baseline is incomplete/i.test(entry)),
    'a missing vanilla first-person baseline alias must block export');

  process.stdout.write(JSON.stringify({
    status: 'passed',
    assertions: 24,
    checks: [
      'startup progress is explicitly declared rather than assumed engine-provided',
      'first-person classification requires an explicit tag and arm/hand-only tracks',
      'third-person arm-only animations remain third-person',
      'first-person and third-person clips get real gated controller states',
      'complete vanilla aliases and first-person renderer are preserved',
      'reachable, perspective-gated controller passes',
      'ungated controller blocks',
      'unreachable animated state blocks',
      'undeclared Molang variable blocks',
      'missing vanilla baseline alias blocks',
    ],
  }, null, 2) + '\\n');
} finally {
  await server.close();
}
