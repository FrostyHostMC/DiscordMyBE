import { createServer } from 'vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const server = await createServer({
  configFile: path.join(root, 'vite.config.ts'),
  root,
  logLevel: 'error',
  server: { middlewareMode: true },
  appType: 'custom',
});

try {
  const { applyControllerAnimationLoopOverrides, synthesizeAnimationControllersFromBytecode, orderPlayerAnimationControllerIds } =
    await server.ssrLoadModule('/src/utils/animationControllerSynthesizer.ts');

  const field = (owner, name) => ({
    index: 1, tag: 9, kind: 'Fieldref', owner, name, descriptor: 'Lfixture/State;',
  });
  const method = (owner, name) => ({
    index: 2, tag: 10, kind: 'Methodref', owner, name, descriptor: '()Z',
  });
  const string = (value) => ({ index: 3, tag: 8, kind: 'String', value });
  const ins = (offset, mnemonic, opcode, constant, branchTargets = []) => ({
    offset, mnemonic, opcode, size: 1, operands: [], constant, branchTargets,
  });
  const block = (start, instructionOffsets, successors = []) => ({
    start, end: start + 10, instructionOffsets, successors, exceptionalSuccessors: [],
  });
  const methodIR = (name, instructions, blocks, calls = []) => ({
    name, descriptor: '()V', access: 0x0001, maxStack: 4, maxLocals: 2,
    instructions, blocks, calls, fieldAccesses: [], localVariables: [],
    exceptionHandlers: [], codeLength: 64, decodeWarnings: [],
  });

  const stateEnum = {
    path: 'fixture/State.class', name: 'fixture.State', superName: 'java.lang.Enum',
    interfaces: [], access: 0x4001, majorVersion: 61, minorVersion: 0,
    fields: [
      { name: 'IDLE', descriptor: 'Lfixture/State;', access: 0x4019 },
      { name: 'RUN', descriptor: 'Lfixture/State;', access: 0x4019 },
    ],
    methods: [], references: [], bootstrapMethods: [], decodeWarnings: [],
  };

  const controller = {
    path: 'fixture/TestController.class', name: 'fixture.TestController',
    superName: 'java.lang.Object', interfaces: [], access: 0x0001,
    majorVersion: 61, minorVersion: 0,
    fields: [{ name: 'state', descriptor: 'Lfixture/State;', access: 0x0002 }],
    methods: [
      methodIR('<init>', [ins(0, 'getstatic', 0xb2, field('fixture.State', 'IDLE'))],
        [block(0, [0])]),
      methodIR('updateIdle', [
        ins(0, 'getstatic', 0xb2, field('fixture.State', 'IDLE')),
        ins(3, 'ldc', 0x12, string('animation.fixture.idle')),
        ins(4, 'invokevirtual', 0xb6, method('fixture.Entity', 'isMoving')),
        ins(7, 'ifne', 0x9a, undefined, [20]),
        ins(10, 'return', 0xb1, undefined),
        ins(20, 'getstatic', 0xb2, field('fixture.State', 'RUN')),
        ins(23, 'ldc', 0x12, string('animation.fixture.run')),
      ], [
        block(0, [0, 3, 4, 7], [20, 10]),
        block(10, [10], []),
        block(20, [20, 23], []),
      ], [method('fixture.Entity', 'isMoving')]),
      methodIR('updateRun', [
        ins(30, 'getstatic', 0xb2, field('fixture.State', 'RUN')),
        ins(33, 'ldc', 0x12, string('animation.fixture.run')),
        ins(34, 'invokevirtual', 0xb6, method('fixture.Entity', 'isMoving')),
        ins(37, 'ifeq', 0x99, undefined, [50]),
        ins(40, 'return', 0xb1, undefined),
        ins(50, 'getstatic', 0xb2, field('fixture.State', 'IDLE')),
        ins(53, 'ldc', 0x12, string('animation.fixture.idle')),
      ], [
        block(30, [30, 33, 34, 37], [50, 40]),
        block(40, [40], []),
        block(50, [50, 53], []),
      ], [method('fixture.Entity', 'isMoving')]),
    ],
    references: [], bootstrapMethods: [], decodeWarnings: [],
  };

  const result = synthesizeAnimationControllersFromBytecode(['fixture:entity'], {
    controllerClasses: ['fixture.TestController'],
    animationIds: ['animation.fixture.idle', 'animation.fixture.run'],
    bytecodeClasses: [controller, stateEnum],
    entityClasses: [{
      className: 'Entity', qualifiedClassName: 'fixture.Entity',
      role: 'entity', methods: [], registryIds: ['fixture:entity'],
    }],
  });

  if (result.controllers.length !== 1) {
    throw new Error('The bytecode reconstructor did not recover the explicit two-state controller graph: ' +
      JSON.stringify(result.analysis));
  }
  const recovered = result.controllers[0];
  const document = JSON.parse(recovered.json);
  const graph = document.animation_controllers[recovered.controllerId];
  if (graph.initial_state !== 'IDLE' ||
      graph.states.IDLE.animations[0] !== 'animation.fixture.idle' ||
      graph.states.RUN.animations[0] !== 'animation.fixture.run') {
    throw new Error('Recovered state bindings or initial state differ from the bytecode fixture.');
  }
  const idleToRun = graph.states.IDLE.transitions.find((entry) => entry.RUN);
  const runToIdle = graph.states.RUN.transitions.find((entry) => entry.IDLE);
  if (idleToRun?.RUN !== 'query.is_moving' || runToIdle?.IDLE !== '!query.is_moving') {
    throw new Error('Branch polarity was not reconstructed into the expected Molang state guards.');
  }
  if (result.controllerIdsByOwner['fixture:entity']?.[0] !== recovered.controllerId) {
    throw new Error('The reconstructed controller was not indexed under its resolved entity owner.');
  }

  // javac lowers enum switch statements through a synthetic ordinal lookup table.
  // This fixture verifies that case labels, state-to-clip bindings and transition branches
  // survive that compiler transformation rather than only handling direct enum Fieldrefs.
  const switchMapField = {
    index: 20, tag: 9, kind: 'Fieldref', owner: 'fixture.SwitchController$1',
    name: '$SwitchMap$fixture$State', descriptor: '[I',
  };
  const switchMapClass = {
    path: 'fixture/SwitchController$1.class', name: 'fixture.SwitchController$1',
    superName: 'java.lang.Object', interfaces: [], access: 0x1000,
    majorVersion: 61, minorVersion: 0,
    fields: [{ name: '$SwitchMap$fixture$State', descriptor: '[I', access: 0x0018 }],
    methods: [methodIR('<clinit>', [
      ins(0, 'getstatic', 0xb2, switchMapField),
      ins(3, 'getstatic', 0xb2, field('fixture.State', 'IDLE')),
      ins(6, 'invokevirtual', 0xb6, { ...method('fixture.State', 'ordinal'), descriptor: '()I' }),
      ins(9, 'iconst_1', 0x04),
      ins(10, 'iastore', 0x4f),
      ins(11, 'getstatic', 0xb2, switchMapField),
      ins(14, 'getstatic', 0xb2, field('fixture.State', 'RUN')),
      ins(17, 'invokevirtual', 0xb6, { ...method('fixture.State', 'ordinal'), descriptor: '()I' }),
      ins(20, 'iconst_2', 0x05),
      ins(21, 'iastore', 0x4f),
      ins(22, 'return', 0xb1),
    ], [block(0, [0,3,6,9,10,11,14,17,20,21,22])])],
    references: [], bootstrapMethods: [], decodeWarnings: [],
  };
  const switchController = {
    path: 'fixture/SwitchController.class', name: 'fixture.SwitchController',
    superName: 'java.lang.Object', interfaces: [], access: 0x0001,
    majorVersion: 61, minorVersion: 0,
    fields: [{ name: 'state', descriptor: 'Lfixture/State;', access: 0x0002 }],
    methods: [
      methodIR('<init>', [ins(0, 'getstatic', 0xb2, field('fixture.State', 'IDLE'))], [block(0, [0])]),
      methodIR('tick', [
        ins(0, 'getfield', 0xb4, { ...field('fixture.SwitchController', 'state'), descriptor: 'Lfixture/State;' }),
        ins(3, 'invokevirtual', 0xb6, { ...method('fixture.State', 'ordinal'), descriptor: '()I' }),
        ins(6, 'getstatic', 0xb2, switchMapField),
        ins(9, 'iaload', 0x2e),
        { ...ins(10, 'tableswitch', 0xaa, undefined, [60,20,40]), operands: [1,2] },
        ins(20, 'ldc', 0x12, string('animation.fixture.idle')),
        ins(21, 'invokevirtual', 0xb6, method('fixture.Entity', 'isMoving')),
        ins(24, 'ifne', 0x9a, undefined, [30]),
        ins(27, 'return', 0xb1),
        ins(30, 'getstatic', 0xb2, field('fixture.State', 'RUN')),
        ins(33, 'return', 0xb1),
        ins(40, 'ldc', 0x12, string('animation.fixture.run')),
        ins(41, 'invokevirtual', 0xb6, method('fixture.Entity', 'isMoving')),
        ins(44, 'ifeq', 0x99, undefined, [50]),
        ins(47, 'return', 0xb1),
        ins(50, 'getstatic', 0xb2, field('fixture.State', 'IDLE')),
        ins(53, 'return', 0xb1),
        ins(60, 'return', 0xb1),
      ], [
        block(0, [0,3,6,9,10], [60,20,40]),
        block(20, [20,21,24], [30,27]),
        block(27, [27], []),
        block(30, [30,33], []),
        block(40, [40,41,44], [50,47]),
        block(47, [47], []),
        block(50, [50,53], []),
        block(60, [60], []),
      ], [method('fixture.Entity', 'isMoving')]),
    ],
    references: [], bootstrapMethods: [], decodeWarnings: [],
  };
  const switchResult = synthesizeAnimationControllersFromBytecode(['player', 'fixture:entity'], {
    controllerClasses: ['fixture.SwitchController'],
    playerClassNames: ['fixture.SwitchController'],
    animationIds: ['animation.fixture.idle', 'animation.fixture.run'],
    bytecodeClasses: [switchController, switchMapClass, stateEnum],
    entityClasses: [{
      className: 'Entity', qualifiedClassName: 'fixture.Entity',
      role: 'entity', methods: [], registryIds: ['fixture:entity'],
    }],
  });
  if (switchResult.controllers.length !== 1 || switchResult.controllers[0].ownerId !== 'player') {
    throw new Error('The bytecode reconstructor did not recover a javac enum-switch controller: ' +
      JSON.stringify(switchResult.analysis));
  }
  const switchGraph = JSON.parse(switchResult.controllers[0].json)
    .animation_controllers[switchResult.controllers[0].controllerId];
  if (switchGraph.states.IDLE.animations[0] !== 'animation.fixture.idle' ||
      switchGraph.states.RUN.animations[0] !== 'animation.fixture.run' ||
      switchGraph.states.IDLE.transitions[0]?.RUN !== 'query.is_moving' ||
      switchGraph.states.RUN.transitions[0]?.IDLE !== '!query.is_moving') {
    throw new Error('The javac enum-switch state bindings or guarded transitions were not reconstructed.');
  }

    // Some Java compilers emit a direct enum ordinal lookupswitch instead of a synthetic map.
  const directSwitchController = structuredClone(switchController);
  directSwitchController.path = 'fixture/DirectSwitchController.class';
  directSwitchController.name = 'fixture.DirectSwitchController';
  const directTick = directSwitchController.methods[1];
  directTick.instructions.splice(2, 2);
  directTick.instructions[2] = { offset: 10, opcode: 0xab, mnemonic: 'lookupswitch', size: 1, operands: [0,1], branchTargets: [60,20,40] };
  directTick.blocks[0].instructionOffsets = [0,3,10];
  const directResult = synthesizeAnimationControllersFromBytecode(['player', 'fixture:entity'], {
    controllerClasses: ['fixture.DirectSwitchController'],
    playerClassNames: ['fixture.DirectSwitchController'],
    animationIds: ['animation.fixture.idle', 'animation.fixture.run'],
    bytecodeClasses: [directSwitchController, stateEnum],
    entityClasses: [{ className: 'Entity', qualifiedClassName: 'fixture.Entity', role: 'entity', methods: [], registryIds: ['fixture:entity'] }],
  });
  if (directResult.controllers.length !== 1 || directResult.controllers[0].ownerId !== 'player') {
    throw new Error('Direct enum ordinal lookupswitch states were not reconstructed or assigned to the player owner: ' + JSON.stringify(directResult.analysis));
  }
  const directGraph = JSON.parse(directResult.controllers[0].json).animation_controllers[directResult.controllers[0].controllerId];
  if (directGraph.states.IDLE.animations[0] !== 'animation.fixture.idle' || directGraph.states.RUN.animations[0] !== 'animation.fixture.run') {
    throw new Error('Direct enum ordinal lookupswitch case values were not mapped to declared enum states.');
  }
  const lambdaHandle = {
    index: 6, tag: 15, kind: 'MethodHandle',
    reference: { index: 7, tag: 10, kind: 'Methodref', owner: 'fixture.LambdaController', name: 'lambda$controller$0', descriptor: '(Lfixture/AnimationState;)V' },
  };
  const lambdaRegistration = methodIR('registerControllers', [
    ins(0, 'ldc', 0x12, string('move_controller')),
    ins(1, 'iconst_5', 0x08, undefined),
    ins(2, 'invokedynamic', 0xba, { index: 8, tag: 18, kind: 'InvokeDynamic', bootstrapMethod: { methodReference: undefined, arguments: [lambdaHandle] } }),
    ins(5, 'ldc', 0x12, string('attack_controller')),
    ins(6, 'iconst_3', 0x06, undefined),
    ins(7, 'invokedynamic', 0xba, { index: 9, tag: 18, kind: 'InvokeDynamic', bootstrapMethod: { methodReference: undefined, arguments: [{
      index: 10, tag: 15, kind: 'MethodHandle',
      reference: { index: 11, tag: 10, kind: 'Methodref', owner: 'fixture.LambdaController', name: 'lambda$controller$1', descriptor: '(Lfixture/AnimationState;)V' },
    }] } }),
    ins(10, 'invokespecial', 0xb7, method('software.bernie.geckolib.animation.AnimationController', '<init>')),
  ], [block(0, [0,1,2,5,6,7,10])], [method('software.bernie.geckolib.animation.AnimationController', '<init>')]);
  const lambdaHandler = methodIR('lambda$controller$0', [
    ins(0, 'invokevirtual', 0xb6, method('fixture.AnimationState', 'isMoving')),
    ins(3, 'iconst_0', 0x03, undefined),
    ins(4, 'if_icmpne', 0xa0, undefined, [20]),
    ins(10, 'ldc', 0x12, string('animation.fixture.idle')),
    ins(11, 'return', 0xb1, undefined),
    ins(20, 'ldc', 0x12, string('animation.fixture.run')),
    ins(21, 'return', 0xb1, undefined),
  ], [
    block(0, [0,3,4], [20,10]),
    block(10, [10,11], []),
    block(20, [20,21], []),
  ], [method('fixture.AnimationState', 'isMoving')]);
  const lambdaController = {
    path: 'fixture/LambdaController.class', name: 'fixture.LambdaController',
    superName: 'java.lang.Object', interfaces: [], access: 0x0001,
    majorVersion: 61, minorVersion: 0, fields: [],
    methods: [lambdaRegistration, lambdaHandler, methodIR('lambda$controller$1', [
      ins(30, 'invokevirtual', 0xb6, method('fixture.AnimationState', 'isMoving')),
      ins(33, 'ifeq', 0x99, undefined, [70]),
      ins(40, 'invokevirtual', 0xb6, method('fixture.AnimationState', 'isSprinting')),
      ins(43, 'ifne', 0x9a, undefined, [60]),
      ins(50, 'ldc', 0x12, string('animation.fixture.walk')),
      ins(51, 'return', 0xb1, undefined),
      ins(60, 'ldc', 0x12, string('animation.fixture.attack')),
      ins(61, 'return', 0xb1, undefined),
      ins(70, 'ldc', 0x12, string('animation.fixture.attack_idle')),
      ins(71, 'return', 0xb1, undefined),
    ], [
      block(30, [30,33], [70,40]),
      block(40, [40,43], [60,50]),
      block(50, [50,51], []),
      block(60, [60,61], []),
      block(70, [70,71], []),
    ], [method('fixture.AnimationState', 'isMoving'), method('fixture.AnimationState', 'isSprinting')])], references: [], bootstrapMethods: [], decodeWarnings: [],
  };
  lambdaHandler.descriptor = '(Lfixture/AnimationState;)V';
  lambdaController.methods[2].descriptor = '(Lfixture/AnimationState;)V';

  const lambdaResult = synthesizeAnimationControllersFromBytecode(['player'], {
    controllerClasses: ['fixture.LambdaController'],
    animationIds: ['animation.fixture.idle', 'animation.fixture.run', 'animation.fixture.attack_idle', 'animation.fixture.attack', 'animation.fixture.walk'],
    bytecodeClasses: [lambdaController],
    playerClassNames: ['fixture.LambdaController'],
    entityClasses: [{
      className: 'LambdaController', qualifiedClassName: 'fixture.LambdaController',
      role: 'entity', methods: [], registryIds: ['fixture:entity'],
    }],
  });
  if (lambdaResult.controllers.length !== 2 || lambdaResult.controllers.some((entry) => entry.ownerId !== 'player')) {
    throw new Error('Multiple lambda-driven GeckoLib controllers were not reconstructed for the player owner: ' + JSON.stringify(lambdaResult.analysis));
  }
  if (new Set(lambdaResult.controllers.map((entry) => entry.controllerId)).size !== 2) {
    throw new Error('Two Java-registered controllers collapsed to the same Bedrock identifier.');
  }
  for (const entry of lambdaResult.controllers) {
    const lambdaDoc = JSON.parse(entry.json);
    const lambdaGraph = lambdaDoc.animation_controllers[entry.controllerId];
    const lambdaTransitions = lambdaGraph.states.default.transitions;
    const actualConditions = lambdaTransitions.map((item) => Object.values(item)[0]);
    const expectedConditions = entry.controllerId.includes('attack_controller')
      ? ['(query.is_moving) && (query.is_sprinting)', '(query.is_moving) && (!(query.is_sprinting))', '(!(query.is_moving))']
      : ['(query.is_moving)', '(!(query.is_moving))'];
    if (lambdaGraph.initial_state !== 'default' ||
        expectedConditions.some((condition) => !actualConditions.includes(condition))) {
      throw new Error('Lambda branch predicates did not become ordered Bedrock state transitions: ' + JSON.stringify(actualConditions));
    }
    const activeStates = Object.values(lambdaGraph.states).filter((state) => Array.isArray(state.animations) && state.animations.length > 0);
    const expectedCount = entry.controllerId.includes('attack_controller') ? 3 : 2;
    if (activeStates.length !== expectedCount || !activeStates.every((state) => [0.25, 0.15].includes(state.blend_transition))) {
      throw new Error('GeckoLib constructor transition ticks were not preserved as Bedrock blend_transition seconds.');
    }
    if (entry.controllerId.includes('attack_controller')) {
      const defaultTransitions = lambdaGraph.states.default.transitions;
      const conditionFor = (clipId) => {
        const stateName = Object.keys(lambdaGraph.states).find((name) => lambdaGraph.states[name].animations?.[0] === clipId);
        return defaultTransitions.find((transition) => Object.prototype.hasOwnProperty.call(transition, stateName))?.[stateName];
      };
      if (conditionFor('animation.fixture.attack') !== '(query.is_moving) && (query.is_sprinting)' ||
          conditionFor('animation.fixture.walk') !== '(query.is_moving) && (!(query.is_sprinting))' ||
          conditionFor('animation.fixture.attack_idle') !== '(!(query.is_moving))') {
        throw new Error('Compound Java state predicates were not reconstructed across basic-block paths.');
      }
    }
  }

  // PAL registers a player AnimationController through registerFactory(id, priority, factory).
  // Its priority is an ordering value, not a transition duration. The state handler receives
  // AnimationData, whose isMoving threshold is exactly 0.015F and whose first-person pass is
  // explicitly exposed by the library.
  const palLayerRegistration = methodIR('registerPalLayer', [
    ins(0, 'ldc', 0x12, string('demo:locomotion')),
    { ...ins(1, 'sipush', 0x11, undefined), operands: [1000] },
    ins(2, 'invokedynamic', 0xba, { index: 30, tag: 18, kind: 'InvokeDynamic', bootstrapMethod: { arguments: [{
      index: 31, tag: 15, kind: 'MethodHandle',
      reference: { index: 32, tag: 10, kind: 'Methodref', owner: 'fixture.PalController', name: 'lambda$palHandler$0', descriptor: '(Lcom/zigythebird/playeranimcore/animation/AnimationData;)V' },
    }] } }),
    ins(5, 'invokeinterface', 0xb9, { ...method('com.zigythebird.playeranim.api.PlayerAnimationFactory$FactoryHolder', 'registerFactory'), descriptor: '(Lnet/minecraft/resources/Identifier;ILcom/zigythebird/playeranim/api/PlayerAnimationFactory;)V' }),
    ins(9, 'return', 0xb1),
  ], [block(0, [0,1,2,5,9])], [method('com.zigythebird.playeranim.api.PlayerAnimationFactory$FactoryHolder', 'registerFactory')]);
  const palHandler = methodIR('lambda$palHandler$0', [
    ins(0, 'invokevirtual', 0xb6, method('com.zigythebird.playeranimcore.animation.AnimationData', 'isMoving')),
    ins(3, 'ifeq', 0x99, undefined, [20]),
    ins(10, 'getstatic', 0xb2, { index: 40, tag: 9, kind: 'Fieldref', owner: 'fixture.PalController', name: 'PAL_WALK', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;' }),
    ins(11, 'return', 0xb1),
    ins(20, 'invokevirtual', 0xb6, method('com.zigythebird.playeranimcore.animation.AnimationData', 'isFirstPersonPass')),
    ins(23, 'ifeq', 0x99, undefined, [50]),
    ins(30, 'ldc', 0x12, string('animation.fixture.pal_first_person')),
    ins(31, 'return', 0xb1),
    ins(50, 'ldc', 0x12, string('animation.fixture.pal_idle')),
    ins(51, 'return', 0xb1),
  ], [
    block(0, [0,3], [20,10]),
    block(10, [10,11], []),
    block(20, [20,23], [50,30]),
    block(30, [30,31], []),
    block(50, [50,51], []),
  ], [
    method('com.zigythebird.playeranimcore.animation.AnimationData', 'isMoving'),
    method('com.zigythebird.playeranimcore.animation.AnimationData', 'isFirstPersonPass'),
  ]);
  palHandler.descriptor = '(Lcom/zigythebird/playeranimcore/animation/AnimationData;)V';
  const palController = {
    path: 'fixture/PalController.class', name: 'fixture.PalController',
    superName: 'java.lang.Object', interfaces: [], access: 0x0001,
    majorVersion: 61, minorVersion: 0,
    fields: [
      { name: 'MOD_ID', descriptor: 'Ljava/lang/String;', access: 0x0018, constant: { index: 60, tag: 8, kind: 'String', value: 'fixture' } },
      { name: 'PAL_WALK_ID', descriptor: 'Lnet/minecraft/resources/Identifier;', access: 0x0008 },
      { name: 'PAL_WALK', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;', access: 0x0008 },
    ],
    methods: [palLayerRegistration, palHandler, methodIR('<clinit>', [
      ins(0, 'getstatic', 0xb2, { index: 61, tag: 9, kind: 'Fieldref', owner: 'fixture.PalController', name: 'MOD_ID', descriptor: 'Ljava/lang/String;' }),
      ins(3, 'ldc', 0x12, string('pal_walk')),
      ins(4, 'invokestatic', 0xb8, method('net.minecraft.resources.Identifier', 'fromNamespaceAndPath')),
      ins(7, 'putstatic', 0xb3, { index: 62, tag: 9, kind: 'Fieldref', owner: 'fixture.PalController', name: 'PAL_WALK_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(10, 'invokestatic', 0xb8, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'begin')),
      ins(13, 'getstatic', 0xb2, { index: 63, tag: 9, kind: 'Fieldref', owner: 'fixture.PalController', name: 'PAL_WALK_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(16, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'thenLoop')),
      ins(19, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'build')),
      ins(22, 'putstatic', 0xb3, { index: 64, tag: 9, kind: 'Fieldref', owner: 'fixture.PalController', name: 'PAL_WALK', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;' }),
      ins(25, 'return', 0xb1),
    ], [block(0, [0,3,4,7,10,13,16,19,22,25])])],
    references: [], bootstrapMethods: [], decodeWarnings: [],
  };
  const palResult = synthesizeAnimationControllersFromBytecode(['player'], {
    bytecodeClasses: [palController],
    playerClassNames: ['fixture.PalController'],
    animationIds: [
      'animation.player.player.pal_walk',
      'animation.fixture.pal_first_person',
      'animation.fixture.pal_idle',
    ],
    sourceClipIdToExportedClipId: {
      'animation.fixture.pal_walk': 'animation.player.player.pal_walk',
    },
  });
  const palControllerResult = palResult.controllers.find((controller) => controller.sourceClass === 'fixture.PalController');
  if (!palControllerResult || palControllerResult.ownerId !== 'player') {
    throw new Error('PAL registerFactory lambda was not reconstructed as a player controller: ' + JSON.stringify(palResult.analysis));
  }
  const palGraph = JSON.parse(palControllerResult.json)
    .animation_controllers[palControllerResult.controllerId];
  const palGraphJson = JSON.stringify(palGraph);
  if (palGraphJson.includes('query.position_delta') || !palGraphJson.includes('query.modified_move_speed > 0.015')) {
    throw new Error('PAL player movement controller emitted an entity-scoped query or lost the source threshold: ' + palGraphJson);
  }
  const palDefaultTransitions = palGraph.states.default.transitions;
  const palConditions = palDefaultTransitions.map((entry) => Object.values(entry)[0]);
  const palWalkCondition = palConditions.find((condition) => String(condition).includes('query.modified_move_speed > 0.015'));
  const palFirstPersonCondition = palConditions.find((condition) => String(condition).includes('query.is_first_person'));
  if (!palWalkCondition || !String(palWalkCondition).includes('> 0.015') || palGraphJson.includes('!query.modified_move_speed >') ||
      !palFirstPersonCondition || !palGraph.states.state_pal_walk || palGraph.states.state_pal_walk.animations?.[0] !== 'animation.player.player.pal_walk' ||
      palControllerResult.priority !== 1000 ||
      palControllerResult.animationLoopOverrides?.['animation.player.player.pal_walk'] !== true ||
      Object.values(palGraph.states).some((state) => state.blend_transition !== undefined)) {
    throw new Error('PAL movement/first-person predicates or factory priority semantics were not preserved: ' + JSON.stringify(palGraph));
  }
  const sharedClip = 'animation.fixture.shared';
  const sharedSourceClip = {
    animation_length: 0.5,
    loop: false,
    bones: { right_arm: { rotation: { '0': [0, 0, 0], '0.5': [20, 0, 0] } } },
  };
  const loopOverrideFixtures = [
    {
      filePath: 'animation_controllers/pal_loop.controller.json',
      controllerId: 'controller.animation.pal_loop',
      ownerId: 'player',
      sourceClass: 'fixture.PalLoop',
      kind: 'animation-controller',
      states: ['default', 'play'],
      animationLoopOverrides: { [sharedClip]: true },
      json: JSON.stringify({ format_version: '1.10.0', animation_controllers: {
        'controller.animation.pal_loop': { initial_state: 'default', states: { default: { transitions: [{ play: 'query.is_moving' }] }, play: { animations: [sharedClip], transitions: [] } } },
      } }),
    },
    {
      filePath: 'animation_controllers/pal_hold.controller.json',
      controllerId: 'controller.animation.pal_hold',
      ownerId: 'player',
      sourceClass: 'fixture.PalHold',
      kind: 'animation-controller',
      states: ['default', 'play'],
      animationLoopOverrides: { [sharedClip]: 'hold_on_last_frame' },
      json: JSON.stringify({ format_version: '1.10.0', animation_controllers: {
        'controller.animation.pal_hold': { initial_state: 'default', states: { default: { transitions: [{ play: 'query.is_using_item' }] }, play: { animations: [sharedClip], transitions: [] } } },
      } }),
    },
  ];
  const loopAliasResult = applyControllerAnimationLoopOverrides(loopOverrideFixtures, { [sharedClip]: sharedSourceClip });
  const loopControllerDocs = loopAliasResult.controllers.map((controller) => JSON.parse(controller.json));
  const loopAliasIds = loopControllerDocs.map((doc) => Object.values(doc.animation_controllers)[0].states.play.animations[0]);
  if (loopAliasResult.aliasesCreated !== 2 || loopAliasIds[0] === loopAliasIds[1] ||
      loopAliasResult.clips[sharedClip].loop !== false ||
      loopAliasResult.clips[loopAliasIds[0]].loop !== true ||
      loopAliasResult.clips[loopAliasIds[1]].loop !== 'hold_on_last_frame') {
    throw new Error('PAL controller-scoped loop aliases mutated a shared source clip or conflated layer modes: ' + JSON.stringify({
      aliasesCreated: loopAliasResult.aliasesCreated,
      loopAliasIds,
      sourceLoop: loopAliasResult.clips[sharedClip].loop,
    }));
  }

  // PAL RawAnimation chains preserve play -> wait -> hold as separate Bedrock states.
  const palChainRegistration = methodIR('registerPalChainLayer', [
    ins(0, 'ldc', 0x12, string('demo:attack_chain')),
    { ...ins(1, 'sipush', 0x11, undefined), operands: [200] },
    ins(2, 'invokedynamic', 0xba, { index: 130, tag: 18, kind: 'InvokeDynamic', bootstrapMethod: { arguments: [{
      index: 131, tag: 15, kind: 'MethodHandle',
      reference: { index: 132, tag: 10, kind: 'Methodref', owner: 'fixture.PalChainController', name: 'lambda$palChainHandler$0', descriptor: '(Lcom/zigythebird/playeranimcore/animation/AnimationData;)V' },
    }] } }),
    ins(5, 'invokeinterface', 0xb9, { ...method('com.zigythebird.playeranim.api.PlayerAnimationFactory$FactoryHolder', 'registerFactory'), descriptor: '(Lnet/minecraft/resources/Identifier;ILcom/zigythebird/playeranim/api/PlayerAnimationFactory;)V' }),
    ins(9, 'return', 0xb1),
  ], [block(0, [0,1,2,5,9])], [method('com.zigythebird.playeranim.api.PlayerAnimationFactory$FactoryHolder', 'registerFactory')]);
  const palChainHandler = methodIR('lambda$palChainHandler$0', [
    ins(0, 'invokevirtual', 0xb6, method('com.zigythebird.playeranimcore.animation.AnimationData', 'isFirstPersonPass')),
    ins(3, 'ifeq', 0x99, undefined, [20]),
    ins(10, 'getstatic', 0xb2, { index: 140, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_CHAIN', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;' }),
    ins(11, 'return', 0xb1),
    ins(20, 'ldc', 0x12, string('animation.fixture.pal_idle')),
    ins(21, 'return', 0xb1),
  ], [
    block(0, [0,3], [20,10]),
    block(10, [10,11], []),
    block(20, [20,21], []),
  ], [method('com.zigythebird.playeranimcore.animation.AnimationData', 'isFirstPersonPass')]);
  palChainHandler.descriptor = '(Lcom/zigythebird/playeranimcore/animation/AnimationData;)V';
  const palChainController = {
    path: 'fixture/PalChainController.class', name: 'fixture.PalChainController',
    superName: 'java.lang.Object', interfaces: [], access: 0x0001,
    majorVersion: 61, minorVersion: 0,
    fields: [
      { name: 'MOD_ID', descriptor: 'Ljava/lang/String;', access: 0x0018, constant: { index: 160, tag: 8, kind: 'String', value: 'fixture' } },
      { name: 'PAL_START_ID', descriptor: 'Lnet/minecraft/resources/Identifier;', access: 0x0008 },
      { name: 'PAL_HOLD_ID', descriptor: 'Lnet/minecraft/resources/Identifier;', access: 0x0008 },
      { name: 'PAL_CHAIN', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;', access: 0x0008 },
    ],
    methods: [palChainRegistration, palChainHandler, methodIR('<clinit>', [
      ins(0, 'getstatic', 0xb2, { index: 161, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'MOD_ID', descriptor: 'Ljava/lang/String;' }),
      ins(3, 'ldc', 0x12, string('pal_attack_start')),
      ins(4, 'invokestatic', 0xb8, method('net.minecraft.resources.Identifier', 'fromNamespaceAndPath')),
      ins(7, 'putstatic', 0xb3, { index: 162, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_START_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(10, 'getstatic', 0xb2, { index: 163, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'MOD_ID', descriptor: 'Ljava/lang/String;' }),
      ins(13, 'ldc', 0x12, string('pal_attack_hold')),
      ins(14, 'invokestatic', 0xb8, method('net.minecraft.resources.Identifier', 'fromNamespaceAndPath')),
      ins(17, 'putstatic', 0xb3, { index: 164, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_HOLD_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(20, 'invokestatic', 0xb8, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'begin')),
      ins(23, 'getstatic', 0xb2, { index: 165, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_START_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(26, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'thenPlay')),
      { ...ins(29, 'sipush', 0x11, undefined), operands: [4] },
      ins(32, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'thenWait')),
      ins(35, 'getstatic', 0xb2, { index: 166, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_HOLD_ID', descriptor: 'Lnet/minecraft/resources/Identifier;' }),
      ins(38, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'thenPlayAndHold')),
      ins(41, 'invokevirtual', 0xb6, method('com.zigythebird.playeranim.PlayerRawAnimationBuilder', 'build')),
      ins(44, 'putstatic', 0xb3, { index: 167, tag: 9, kind: 'Fieldref', owner: 'fixture.PalChainController', name: 'PAL_CHAIN', descriptor: 'Lcom/zigythebird/playeranimcore/animation/RawAnimation;' }),
      ins(47, 'return', 0xb1),
    ], [block(0, [0,3,4,7,10,13,14,17,20,23,26,29,32,35,38,41,44,47])])],
    references: [], bootstrapMethods: [], decodeWarnings: [],
  };
  const palChainResult = synthesizeAnimationControllersFromBytecode(['player'], {
    bytecodeClasses: [palChainController],
    playerClassNames: ['fixture.PalChainController'],
    animationIds: [
      'animation.fixture.pal_attack_start',
      'animation.fixture.pal_attack_hold',
      'animation.fixture.pal_idle',
    ],
    animationLoopModes: {
      'animation.fixture.pal_attack_start': false,
      'animation.fixture.pal_attack_hold': false,
    },
  });
  const palChainSynth = palChainResult.controllers.find((controller) => controller.sourceClass === 'fixture.PalChainController');
  if (!palChainSynth) throw new Error('PAL RawAnimation play/wait/hold chain was not reconstructed.');
  const palChainGraph = JSON.parse(palChainSynth.json)
    .animation_controllers[palChainSynth.controllerId];
  const chainStartState = Object.values(palChainGraph.states).find((state) =>
    state.animations?.includes('animation.fixture.pal_attack_start'),
  );
  const chainWaitStateName = Object.keys(palChainGraph.states).find((name) =>
    name.includes('stage_2') && palChainGraph.states[name].on_entry,
  );
  const chainWaitState = chainWaitStateName ? palChainGraph.states[chainWaitStateName] : undefined;
  const chainHoldState = Object.values(palChainGraph.states).find((state) =>
    state.animations?.includes('animation.fixture.pal_attack_hold'),
  );
  if (!chainStartState?.transitions?.some((transition) =>
        Object.values(transition).includes('query.any_animation_finished')) ||
      !chainWaitState?.on_entry?.some((entry) => String(entry).includes('query.life_time')) ||
      !chainWaitState?.transitions?.some((transition) => String(Object.values(transition)[0]).includes('>= 0.200')) ||
      !chainHoldState?.transitions?.some((transition) => Object.keys(transition).includes('default')) ||
      palChainSynth.animationLoopOverrides?.['animation.fixture.pal_attack_hold'] !== 'hold_on_last_frame') {
    throw new Error('PAL RawAnimation chain stages, wait timing, or hold semantics were not preserved: ' + JSON.stringify(palChainGraph));
  }

  const orderedPalLayers = orderPlayerAnimationControllerIds(
    ['player_base', 'pal_high_first', 'pal_low', 'pal_high_second'],
    [
      { controllerId: 'pal_high_first', ownerId: 'player', priority: 1000 },
      { controllerId: 'pal_high_second', ownerId: 'player', priority: 1000 },
      { controllerId: 'pal_low', ownerId: 'player', priority: 10 },
    ],
  );
  if (orderedPalLayers.join(',') !== 'player_base,pal_low,pal_high_second,pal_high_first') {
    throw new Error('PAL priority and first-registered tie-break were not applied to Bedrock controller order: ' + orderedPalLayers.join(','));
  }

  console.log('[PASS] JVM enum states, GeckoLib lambdas, and PAL factory handlers preserve branch guards, exact clip bindings, unique identity, transition timing, and player ownership.');
} finally {
  await server.close();
}
