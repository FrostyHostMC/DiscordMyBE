/**
 * Bedrock player baseline copied from Mojang/bedrock-samples
 * resource_pack/entity/player.entity.json (preview; fetched from Mojang/bedrock-samples).
 *
 * A resource pack that ships entity/player.entity.json replaces the engine file.
 * Preserve its complete animation alias map, render-controller gates, materials,
 * textures, geometry, initialization, pre-animation variables and attachable support.
 * Mod-specific clips are layered on top; the baseline is not reconstructed from guesses.
 */
export type PlayerBaselineKind = 'animation' | 'controller';
export interface PlayerBaselineEntry {
  alias: string;
  identifier: string;
  kind: PlayerBaselineKind;
  gate: string | null;
  animate?: boolean;
}
export const FIRST_PERSON_GATE = 'query.is_first_person';

export const VANILLA_PLAYER_MATERIALS: Record<string, string> = {
  "default": "entity_alphatest",
  "cape": "entity_alphatest",
  "animated": "player_animated",
  "spectator": "player_spectator"
};
export const VANILLA_PLAYER_TEXTURES: Record<string, string> = {
  "default": "textures/entity/steve",
  "cape": "textures/entity/cape_invisible"
};
export const VANILLA_PLAYER_GEOMETRY: Record<string, string> = {
  "default": "geometry.humanoid.custom",
  "cape": "geometry.cape"
};
/** Mojang's current player.entity.json baseline values (1.26.0). */
export const VANILLA_PLAYER_SCALE = '0.9375';
export const VANILLA_PLAYER_SHOULD_UPDATE_EFFECTS_OFFSCREEN = '1.0';
export const VANILLA_PLAYER_INITIALIZE: string[] = [
  "v.is_holding_right = 0.0;",
  "v.is_blinking = 0.0;",
  "v.last_blink_time = 0.0;",
  "v.hand_bob = 0.0;",
  "v.melee_spear_java_to_bedrock_scale = 40.0;"
];
// The current stable target lacks the newer kinetic-weapon Molang queries. Keep the Mojang spear pose graph live using documented item-use/attack timing fallbacks instead of shipping unsupported query calls.
export const VANILLA_PLAYER_PRE_ANIMATION: string[] = [
  "v.helmet_layer_visible = !query.has_head_gear;",
  "v.leg_layer_visible = 1.0;",
  "v.boot_layer_visible = 1.0;",
  "v.chest_layer_visible = 1.0;",
  "v.attack_body_rot_y = Math.sin(360 * Math.sqrt(v.attack_time)) * 10.0;",
  "v.tcos0 = math.cos(query.modified_distance_moved * 38.17) * query.modified_move_speed / v.gliding_speed_value * 57.3;",
  "v.first_person_item_rotation_factor = math.sin((1 - v.attack_time) * 180.0);",
  "v.hand_bob = query.life_time < 0.01 ? 0.0 : v.hand_bob + ((query.is_on_ground && query.is_alive ? math.clamp(query.modified_move_speed, 0.0, 0.1) : 0.0) - v.hand_bob) * 0.02;",
  "v.mainhand_map_or_photo = q.get_equipped_item_name('main_hand') == 'filled_map' || q.get_equipped_item_name('main_hand') == 'photo_item';",
  "v.offhand_map_or_photo = q.get_equipped_item_name('off_hand') == 'filled_map' || q.get_equipped_item_name('off_hand') == 'photo_item';",
  "v.two_handed_map = v.mainhand_map_or_photo && q.get_equipped_item_name('off_hand') == '';",
  "v.map_angle = math.clamp(1 - v.player_x_rotation / 45.1, 0.0, 1.0);",
  "v.item_use_duration = query.main_hand_item_use_duration > 0.0 ? (query.main_hand_item_max_duration - (query.main_hand_item_use_duration - query.frame_alpha + 1.0)) : 0.0;",
  "v.item_use_normalized = query.main_hand_item_use_duration / query.main_hand_item_max_duration;",
  // Some Bedrock runtimes do not expose this vanilla controller variable to player entities.
  // Rebuild its startup ramp from the documented item-in-use duration query instead of assuming it exists.
  "v.use_item_startup_progress = query.is_using_item ? math.clamp(query.main_hand_item_use_duration / 0.25, 0.0, 1.0) : 0.0;",
  "v.use_item_interval_progress = query.is_using_item ? math.clamp((query.main_hand_item_use_duration - 0.25) / math.max(query.main_hand_item_max_duration - 0.25, 0.001), 0.0, 1.0) : 0.0;",
  "v.riding_y_offset = query.is_riding_any_entity_of_type('minecraft:minecart', 'minecraft:boat', 'minecraft:chest_boat', 'minecraft:strider') ? -3.0 : 0.0;",
  "v.melee_spear_equipped = query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_spear');",
  "v.tp_melee_spear_base_arm_rotation_x = (query.is_swimming || query.is_gliding) ? (-115.0 - variable.player_x_rotation) : (query.is_crawling ? -115.0 : -30.0);",
  "t.melee_spear_use_finish_raise_tick = v.melee_spear_equipped ? (20.0) : 0.0;",
  "t.melee_spear_use_finish_sway_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_raise_tick + 20.0) : 0.0;",
  "t.melee_spear_use_start_sway_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_sway_tick - 20.0) : 0.0;",
  "t.melee_spear_use_finish_lower_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_raise_tick + 20.0) : 0.0;",
  "t.melee_spear_use_start_lower_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_lower_tick - 40.0) : 0.0;",
  "t.melee_spear_use_finish_raise_back_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_raise_tick + 20.0) : 0.0;",
  "t.melee_spear_use_start_raise_back_tick = v.melee_spear_equipped ? (t.melee_spear_use_finish_raise_back_tick - 5.0) : 0.0;",
  "t.melee_spear_use_raise_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.0, t.melee_spear_use_finish_raise_tick, v.item_use_duration), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_raise_progress_start = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.0, 0.5, t.melee_spear_use_raise_progress), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_raise_progress_middle = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.5, 0.8, t.melee_spear_use_raise_progress), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_raise_progress_end = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.8, 1.0, t.melee_spear_use_raise_progress), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_sway_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(t.melee_spear_use_start_sway_tick, t.melee_spear_use_finish_sway_tick, v.item_use_duration), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_lower_progress = v.melee_spear_equipped ? (math.ease_in_out_elastic(0.0, 1.0, math.clamp(math.inverse_lerp(t.melee_spear_use_start_lower_tick, t.melee_spear_use_finish_lower_tick, v.item_use_duration - 20.0), 0.0, 1.0))) : 0.0;",
  "t.melee_spear_use_raise_back_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(t.melee_spear_use_start_raise_back_tick, t.melee_spear_use_finish_raise_back_tick, v.item_use_duration), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_use_sway_intensity = v.melee_spear_equipped ? (math.ease_out_circ(0.0, 2.0, t.melee_spear_use_sway_progress) + math.ease_in_circ(0.0, -2.0, t.melee_spear_use_raise_back_progress)) : 0.0;",
  "t.melee_spear_use_sway_scale_slow = v.melee_spear_equipped ? (math.sin(v.item_use_duration * 19.0) * t.melee_spear_use_sway_intensity) : 0.0;",
  "t.melee_spear_use_sway_scale_fast = v.melee_spear_equipped ? (math.sin(v.item_use_duration * 30.0) * t.melee_spear_use_sway_intensity) : 0.0;",
  "v.fp_melee_spear_use_item_position_x = v.melee_spear_equipped ? ((t.melee_spear_use_raise_progress_start * 0.05 + t.melee_spear_use_raise_progress_end * -0.05 + t.melee_spear_use_sway_scale_slow * 0.005) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_use_item_position_y = v.melee_spear_equipped ? ((t.melee_spear_use_raise_progress_start * -0.075 + t.melee_spear_use_raise_progress_middle * 0.075 + t.melee_spear_use_sway_scale_fast * 0.01) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_use_item_position_z = v.melee_spear_equipped ? ((t.melee_spear_use_raise_progress_start * 0.05 + t.melee_spear_use_raise_progress_end * -0.05 + t.melee_spear_use_sway_scale_slow * 0.005) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_use_item_rotation_y = v.melee_spear_equipped ? (t.melee_spear_use_raise_progress * 20.0 + t.melee_spear_use_lower_progress * 20.0 + t.melee_spear_use_sway_scale_slow * 0.5 + t.melee_spear_use_raise_back_progress * -40.0) : 0.0;",
  "v.fp_melee_spear_use_item_rotation_z = v.melee_spear_equipped ? (math.ease_in_out_back(0.0, -60.0, t.melee_spear_use_raise_progress) + t.melee_spear_use_lower_progress * -25.0 + t.melee_spear_use_raise_back_progress * 85.0 + t.melee_spear_use_sway_scale_fast * 0.5) : 0.0;",
  "v.fp_melee_spear_use_attachable_rotation_z = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.5, 0.55, t.melee_spear_use_raise_progress), 0.0, 1.0) * -50.0 + t.melee_spear_use_sway_progress * 90.0 + t.melee_spear_use_raise_back_progress * -40.0) : 0.0;",
  "v.tp_melee_spear_use_arm_rotation_x = v.melee_spear_equipped ? (t.melee_spear_use_raise_progress_start * -40.0 + t.melee_spear_use_raise_progress_middle * 30.0 + t.melee_spear_use_raise_progress_end * -20.0 + t.melee_spear_use_lower_progress * 20.0 + t.melee_spear_use_raise_back_progress * 10.0) : 0.0;",
  "v.tp_melee_spear_use_arm_rotation_x = v.melee_spear_equipped ? (v.tp_melee_spear_use_arm_rotation_x + t.melee_spear_use_sway_scale_slow * 0.6) : 0.0;",
  "v.tp_melee_spear_use_arm_rotation_y = v.melee_spear_equipped ? (t.melee_spear_use_sway_scale_fast * 1.0) : 0.0;",
  "v.tp_melee_spear_use_arm_rotation_z = v.melee_spear_equipped ? (t.melee_spear_use_sway_scale_slow * 0.5) : 0.0;",
  "v.tp_melee_spear_use_item_rotation_x = v.melee_spear_equipped ? (t.melee_spear_use_raise_progress * 60.0 + t.melee_spear_use_raise_back_progress * -60.0) : 0.0;",
  "v.tp_melee_spear_use_attachable_rotation_z = v.melee_spear_equipped ? (t.melee_spear_use_raise_progress * 90.0 + t.melee_spear_use_sway_progress * -90.0) : 0.0;",
  "t.melee_spear_attack_duration_ratio = v.melee_spear_equipped ? (1.0 / 1.0) : 0.0;",
  "t.melee_spear_attack_raise_end = v.melee_spear_equipped ? (0.05 * t.melee_spear_attack_duration_ratio) : 0.0;",
  "t.melee_spear_attack_thrust_end = v.melee_spear_equipped ? (0.2 * t.melee_spear_attack_duration_ratio) : 0.0;",
  "t.melee_spear_attack_recover_start = v.melee_spear_equipped ? (1.0 - (0.6 * t.melee_spear_attack_duration_ratio)) : 0.0;",
  "t.melee_spear_attack_raise_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(0.0, t.melee_spear_attack_raise_end, v.attack_time), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_attack_thrust_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(t.melee_spear_attack_raise_end, t.melee_spear_attack_thrust_end, v.attack_time), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_attack_recover_progress = v.melee_spear_equipped ? (math.clamp(math.inverse_lerp(t.melee_spear_attack_recover_start, 1.0, v.attack_time), 0.0, 1.0)) : 0.0;",
  "t.melee_spear_attack_raise_scale = v.melee_spear_equipped ? (math.ease_in_out_sine(0.0, 1.0, t.melee_spear_attack_raise_progress)) : 0.0;",
  "t.melee_spear_attack_thrust_scale = v.melee_spear_equipped ? (math.ease_in_quad(0.0, 1.0, t.melee_spear_attack_thrust_progress)) : 0.0;",
  "t.melee_spear_attack_recover_scale = v.melee_spear_equipped ? (math.ease_in_out_expo(0.0, 1.0, t.melee_spear_attack_recover_progress)) : 0.0;",
  "v.fp_melee_spear_attack_item_position_x = v.melee_spear_equipped ? ((t.melee_spear_attack_raise_scale * 0.1 + t.melee_spear_attack_thrust_scale * -0.1) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_attack_item_position_y = v.melee_spear_equipped ? ((t.melee_spear_attack_raise_scale * -0.075 + t.melee_spear_attack_recover_scale * 0.075) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_attack_item_position_z = v.melee_spear_equipped ? ((t.melee_spear_attack_raise_scale * 0.65 + t.melee_spear_attack_thrust_scale * -0.65) * v.melee_spear_java_to_bedrock_scale) : 0.0;",
  "v.fp_melee_spear_attack_item_rotation_y = v.melee_spear_equipped ? (t.melee_spear_attack_raise_scale * 20.0 + t.melee_spear_attack_recover_scale * -20.0) : 0.0;",
  "v.fp_melee_spear_attack_item_rotation_z = v.melee_spear_equipped ? (t.melee_spear_attack_raise_scale * -60.0 + t.melee_spear_attack_recover_scale * 60.0) : 0.0;",
  "v.fp_melee_spear_attack_attachable_rotation_z = v.melee_spear_equipped ? (t.melee_spear_attack_raise_scale * 40.0 + t.melee_spear_attack_recover_scale * -40.0) : 0.0;",
  "v.tp_melee_spear_attack_arm_rotation_x = v.melee_spear_equipped ? (t.melee_spear_attack_raise_scale * 90.0 + t.melee_spear_attack_thrust_scale * -120.0 + t.melee_spear_attack_recover_scale * 30.0) : 0.0;",
  "v.tp_melee_spear_attack_item_rotation_x = v.melee_spear_equipped ? (t.melee_spear_attack_thrust_scale * 60.0 + t.melee_spear_attack_recover_scale * -60.0) : 0.0;",
  "v.tp_melee_spear_attack_attachable_position_z = v.melee_spear_equipped ? ((t.melee_spear_attack_thrust_scale * -0.15 + t.melee_spear_attack_recover_scale * 0.15) * v.melee_spear_java_to_bedrock_scale) : 0.0;",

];
export const VANILLA_PLAYER_VARIABLES: Record<string, string> = {
  "variable.fp_melee_spear_use_attachable_rotation_z": "public",
  "variable.tp_melee_spear_use_attachable_rotation_z": "public",
  "variable.fp_melee_spear_attack_attachable_rotation_z": "public",
  "variable.tp_melee_spear_attack_attachable_position_z": "public",
  "variable.attack_time": "public",
  "variable.item_use_normalized": "public",
  "variable.use_item_startup_progress": "public",
  "variable.use_item_interval_progress": "public"
};
export const VANILLA_PLAYER_SCALE = "0.9375";
export const VANILLA_PLAYER_SHOULD_UPDATE_EFFECTS_OFFSCREEN = "1.0";
export const VANILLA_PLAYER_ENABLE_ATTACHABLES = true;
export const VANILLA_PLAYER_RENDER_CONTROLLERS: Array<string | Record<string, string>> = [
  {
    "controller.render.player.first_person_spectator": "variable.is_first_person && query.is_spectator"
  },
  {
    "controller.render.player.third_person_spectator": "!variable.is_first_person && !variable.map_face_icon && query.is_spectator"
  },
  {
    "controller.render.player.first_person": "variable.is_first_person && !query.is_spectator"
  },
  {
    "controller.render.player.third_person": "!variable.is_first_person && !variable.map_face_icon && !query.is_spectator"
  },
  {
    "controller.render.player.map": "variable.map_face_icon"
  }
];

export const ENGINE_PROVIDED_MOLANG_VARIABLES = new Set<string>([
  'gliding_speed_value',
  'short_arm_offset_left',
  'short_arm_offset_right',
  // Current Mojang player.entity.json reads these without declaring an assignment:
  // player_x_rotation feeds map_angle; map_face_icon gates the map render controller.
  'player_x_rotation',
  'map_face_icon',
  'is_first_person',
  // Remaining vanilla player-controller inputs supplied by Bedrock's player animation runtime.
  'is_holding_spyglass',
  'is_tooting_goat_horn',
  'is_using_brush',
  'is_using_vr',
  'bob_animation',
]);

export const PLAYER_SCOPE_VARIABLE_EXPRESSIONS: Record<string, {
  expression: string;
  evidence: string;
  always?: boolean;
  initializeExpression?: string;
}> = {
  tcos0: {
    expression: '(math.cos(query.modified_distance_moved * 38.17) * query.modified_move_speed / variable.gliding_speed_value) * 57.3',
    evidence: 'Mojang bedrock-samples resource_pack/entity/player.entity.json pre_animation expression',
    always: true,
  },
  melee_spear_equipped: {
    expression: "query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_spear')",
    evidence: 'Mojang Bedrock spear item definitions carry the minecraft:is_spear tag; the documented equipped_item_any_tag query detects every spear material without hardcoding one item id',
    always: true,
  },
  // Reconstruct player controller inputs absent on some Bedrock runtime versions.
  is_holding_left: {
    expression: "query.get_equipped_item_name('off_hand') != ''",
    evidence: 'The player off-hand slot contains an equipped item; reconstructed from the documented equipped-item-name query.',
    always: true
  },
  is_brandishing_spear: {
    expression: "query.is_using_item && query.equipped_item_any_tag('slot.weapon.mainhand', 'minecraft:is_spear')",
    evidence: 'Spear brandishing is active while the player uses a main-hand item tagged minecraft:is_spear.',
    always: true
  },
  damage_nearby_mobs: {
    expression: 'query.is_delayed_attacking',
    evidence: 'Approximation: delayed player attack state is the closest documented player query; Bedrock exposes no direct equivalent of the vanilla nearby-mob-damage runtime flag.',
    always: true
  },
  swim_amount: {
    expression: 'query.is_swimming ? 1.0 : 0.0',
    evidence: 'Binary swimming state reconstructed from the documented player swimming query; smooth engine blend amount is not exposed on all target versions.',
    always: true
  },
  use_item_startup_progress: {
    expression: 'query.is_using_item ? math.clamp(query.main_hand_item_use_duration / 0.25, 0.0, 1.0) : 0.0',
    evidence: 'Reconstructed for player runtimes that omit the vanilla startup-progress variable, using the documented query.main_hand_item_use_duration signal; the 0.25-second startup window is an explicit approximation.',
    always: true,
  },
  use_item_interval_progress: {
    expression: 'query.is_using_item ? math.clamp((query.main_hand_item_use_duration - 0.25) / math.max(query.main_hand_item_max_duration - 0.25, 0.001), 0.0, 1.0) : 0.0',
    evidence: 'Main-hand item-use interval reconstructed from the documented use/max-duration queries after the explicit 0.25-second startup phase; this is an approximation of the vanilla timing curve.',
    always: true,
  },
  // Serious Player Animations 1.1.0 mirrors its Java prevbyaw field, which starts at zero.
  // Horizontal move speed is calculated from query.position_delta directly in the animation
  // controller; it must not be approximated with the player's walk-speed attribute.
  spa_turn_delta: {
    expression: 'query.body_y_rotation - variable.spa_previous_body_yaw',
    evidence: 'SeriousPlayerAnimationsMixin.animate(): turn = byaw - prevbyaw',
  },
  spa_previous_body_yaw: {
    expression: 'query.body_y_rotation',
    initializeExpression: '0.0',
    evidence: 'SeriousPlayerAnimationsMixin initializes prevbyaw to 0 and updates it to byaw after each tick',
  },
};


export const VANILLA_PLAYER_ANIMATIONS: Record<string, string> = {
  "root": "controller.animation.player.root",
  "base_controller": "controller.animation.player.base",
  "hudplayer": "controller.animation.player.hudplayer",
  "humanoid_base_pose": "animation.humanoid.base_pose",
  "look_at_target": "controller.animation.humanoid.look_at_target",
  "look_at_target_ui": "animation.player.look_at_target.ui",
  "look_at_target_default": "animation.humanoid.look_at_target.default",
  "look_at_target_gliding": "animation.humanoid.look_at_target.gliding",
  "look_at_target_swimming": "animation.humanoid.look_at_target.swimming",
  "look_at_target_inverted": "animation.player.look_at_target.inverted",
  "cape": "animation.player.cape",
  "move.arms": "animation.player.move.arms",
  "move.legs": "animation.player.move.legs",
  "swimming": "animation.player.swim",
  "swimming.legs": "animation.player.swim.legs",
  "riding.arms": "animation.player.riding.arms",
  "riding.legs": "animation.player.riding.legs",
  "holding": "animation.player.holding",
  "brandish_spear": "animation.humanoid.brandish_spear",
  "charging": "animation.humanoid.charging",
  "attack.positions": "animation.player.attack.positions",
  "attack.rotations": "animation.player.attack.rotations",
  "sneaking": "animation.player.sneaking",
  "bob": "animation.player.bob",
  "damage_nearby_mobs": "animation.humanoid.damage_nearby_mobs",
  "bow_and_arrow": "animation.humanoid.bow_and_arrow",
  "use_item_progress": "animation.humanoid.use_item_progress",
  "skeleton_attack": "animation.skeleton.attack",
  "sleeping": "animation.player.sleeping",
  "first_person_base_pose": "animation.player.first_person.base_pose",
  "first_person_empty_hand": "animation.player.first_person.empty_hand",
  "first_person_swap_item": "animation.player.first_person.swap_item",
  "first_person_attack_controller": "controller.animation.player.first_person_attack",
  "first_person_attack_rotation": "animation.player.first_person.attack_rotation",
  "first_person_attack_rotation_item": "animation.player.first_person.attack_rotation_item",
  "first_person_vr_attack_rotation": "animation.player.first_person.vr_attack_rotation",
  "first_person_walk": "animation.player.first_person.walk",
  "first_person_map_controller": "controller.animation.player.first_person_map",
  "first_person_map_hold": "animation.player.first_person.map_hold",
  "first_person_map_hold_attack": "animation.player.first_person.map_hold_attack",
  "first_person_map_hold_off_hand": "animation.player.first_person.map_hold_off_hand",
  "first_person_map_hold_main_hand": "animation.player.first_person.map_hold_main_hand",
  "first_person_crossbow_equipped": "animation.player.first_person.crossbow_equipped",
  "first_person_crossbow_hold": "animation.player.first_person.crossbow_hold",
  "first_person_breathing_bob": "animation.player.first_person.breathing_bob",
  "third_person_crossbow_equipped": "animation.player.crossbow_equipped",
  "third_person_bow_equipped": "animation.player.bow_equipped",
  "crossbow_hold": "animation.player.crossbow_hold",
  "crossbow_controller": "controller.animation.player.crossbow",
  "shield_block_main_hand": "animation.player.shield_block_main_hand",
  "shield_block_off_hand": "animation.player.shield_block_off_hand",
  "blink": "controller.animation.persona.blink",
  "fishing_rod": "animation.humanoid.fishing_rod",
  "holding_spyglass": "animation.humanoid.holding_spyglass",
  "first_person_shield_block": "animation.player.first_person.shield_block",
  "tooting_goat_horn": "animation.humanoid.tooting_goat_horn",
  "holding_brush": "animation.humanoid.holding_brush",
  "brushing": "animation.humanoid.brushing",
  "crawling": "animation.player.crawl",
  "crawling.legs": "animation.player.crawl.legs",
  "swimming.no_right_arm": "animation.player.swim.no_right_arm",
  "crawling.no_right_arm": "animation.player.crawl.no_right_arm",
  "riding.root": "animation.player.riding.root",
  "holding_heavy_core": "animation.player.holding_heavy_core",
  "first_person_melee_spear_use": "animation.player.first_person.melee_spear_use",
  "first_person_melee_spear_hold": "animation.player.first_person.melee_spear_hold",
  "first_person_melee_spear_attack": "animation.player.first_person.melee_spear_attack",
  "first_person_melee_spear_controller": "controller.animation.player.first_person_melee_spear",
  "third_person_melee_spear_use": "animation.humanoid.melee_spear_use",
  "third_person_melee_spear_hold": "animation.humanoid.melee_spear_hold",
  "third_person_melee_spear_attack": "animation.player.melee_spear_attack",
  "third_person_melee_spear_controller": "controller.animation.player.melee_spear",
  "base_pose": "animation.humanoid.base_pose"
};
export const PLAYER_BASELINE_ENTRIES: PlayerBaselineEntry[] = Object.entries(VANILLA_PLAYER_ANIMATIONS).map(([alias, identifier]) => ({
  alias,
  identifier,
  kind: identifier.startsWith('controller.') ? 'controller' : 'animation',
  gate: alias.startsWith('first_person') ? FIRST_PERSON_GATE : null,
  animate: alias === 'root',
}));
export const VANILLA_PLAYER_ANIMATE: Array<string | Record<string, string>> = ['root'];
export const VANILLA_PLAYER_ANIMATION_IDS = new Set<string>(
  Object.values(VANILLA_PLAYER_ANIMATIONS).filter((identifier) => identifier.startsWith('animation.')),
);
export const VANILLA_PLAYER_CONTROLLER_IDS = new Set<string>(
  Object.values(VANILLA_PLAYER_ANIMATIONS).filter((identifier) => identifier.startsWith('controller.animation.')),
);
export const VANILLA_PLAYER_RENDER_CONTROLLER_IDS = new Set<string>([
  "controller.render.player.first_person_spectator",
  "controller.render.player.third_person_spectator",
  "controller.render.player.first_person",
  "controller.render.player.third_person",
  "controller.render.player.map"
]);
export const VANILLA_PLAYER_GEOMETRY_IDS = new Set<string>([
  'geometry.humanoid.custom',
  'geometry.humanoid.customSlim',
  'geometry.cape',
  'geometry.player.armor',
]);
export const VANILLA_PLAYER_DOCUMENT_PATHS = new Set<string>([
  'entity/player.entity.json',
  'animations/player.animation.json',
  'animations/humanoid.animation.json',
  'animation_controllers/player.animation_controllers.json',
  'animation_controllers/humanoid.animation_controllers.json',
  'render_controllers/player.render_controllers.json',
]);
export const FIRST_PERSON_BASELINE_IDS = new Set<string>(
  PLAYER_BASELINE_ENTRIES.filter((entry) => entry.gate === FIRST_PERSON_GATE).map((entry) => entry.identifier),
);

export function findPlayerClientEntityPath(files: Record<string, string | Uint8Array>): string | null {
  let fallback: string | null = null;
  for (const [path, raw] of Object.entries(files)) {
    if (typeof raw !== 'string' || !/\.entity\.json$/i.test(path)) continue;
    if (path.toLowerCase() === 'entity/player.entity.json') fallback = path;
    try {
      const doc = JSON.parse(raw) as Record<string, unknown>;
      const client = doc['minecraft:client_entity'] as Record<string, unknown> | undefined;
      const description = client?.description as Record<string, unknown> | undefined;
      if (description?.identifier === 'minecraft:player') return path;
    } catch {
      // Malformed documents are reported by the pack validation stage.
    }
  }
  return fallback;
}

export function isVanillaPlayerDocumentPath(path: string): boolean {
  return VANILLA_PLAYER_DOCUMENT_PATHS.has(path.toLowerCase());
}

export function isVanillaPlayerBaselineIdentifier(identifier: string): boolean {
  return VANILLA_PLAYER_ANIMATION_IDS.has(identifier) || VANILLA_PLAYER_CONTROLLER_IDS.has(identifier);
}

export function isFirstPersonBaselineIdentifier(identifier: string): boolean {
  return FIRST_PERSON_BASELINE_IDS.has(identifier);
}