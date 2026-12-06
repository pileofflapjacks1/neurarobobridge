/**
 * NeuraRoboBridge — BCI-to-Robot connector / middleware.
 *
 * @packageDocumentation
 */

export { NeuraRoboBridge } from "./core/NeuraRoboBridge.js";

export {
  TypedEventEmitter,
  Logger,
  translateIntention,
  createId,
  resolveConfig,
  DEFAULT_SAFETY,
  DEFAULT_WORKSPACE,
  DEFAULT_ARM_JOINT_LIMITS,
  DEFAULT_BCI_SIMULATOR,
  DEFAULT_SIMULATED_ARM,
  DEFAULT_CONFIRM_TASKS,
} from "./core/index.js";

export {
  SafetyEngine,
  extractPosition,
  ConfirmManager,
  Watchdog,
} from "./safety/index.js";
export type { SafetyDecision } from "./safety/index.js";

export {
  registerBciBackend,
  createBciBackend,
  registerBuiltinBciBackends,
  listBciBackends,
  SimulatorBciBackend,
  ManualBciBackend,
  PlaybackBciBackend,
  LslIntentionBackend,
  InMemoryLslTransport,
  DecodedIntentStreamBackend,
  parseMotorCortexSample,
  DEFAULT_LSL_MARKER_MAP,
  mapLslSampleToIntention,
  SCENARIOS,
  resolveScenario,
} from "./bci/index.js";
export type {
  BciBackend,
  BciBackendStatus,
  BciBackendEvents,
  BciBackendFactory,
  LslSample,
  LslTransport,
  LslIntentionBackendConfig,
  DecodedIntentTransport,
  DecodedIntentStreamConfig,
  MotorCortexSample,
  LslMarkerMap,
} from "./bci/index.js";

export {
  registerRobotBackend,
  createRobotBackend,
  registerBuiltinRobotBackends,
  listRobotBackends,
  SimulatedArmBackend,
  SimulatedHumanoidBackend,
  NullRobotBackend,
  Ros2TopicBackend,
  MemoryRos2Client,
  DEFAULT_ROS2_TOPICS,
  yawFromQuat,
  quatFromYaw,
  rotateYaw,
  basePoseOf,
  baseToWorld,
  worldToBase,
  resolveCommandFrame,
} from "./robot/index.js";
export type {
  CommandFrame,
  RobotBackend,
  RobotBackendStatus,
  RobotBackendFactory,
  Ros2Message,
  Ros2Client,
  Ros2TopicMap,
  Ros2TopicBackendConfig,
} from "./robot/index.js";

export {
  SessionRecorder,
  buildBlackBox,
  formatBlackBoxReport,
  compareBlackBoxes,
} from "./recording/index.js";
export type {
  SessionBlackBox,
  MotionExplanation,
  BlackBoxDiff,
} from "./recording/index.js";

// Skills (shared autonomy)
export {
  registerSkill,
  unregisterSkill,
  getSkill,
  listSkills,
  registerBuiltinSkills,
  clearSkills,
  SkillRuntime,
  BUILTIN_SKILLS,
  pickObjectSkill,
  placeObjectSkill,
  handOverSkill,
  goToSkill,
  followMeSkill,
  openDoorSkill,
  waitSkill,
  waveSkill,
  pushButtonSkill,
  pourSkill,
  composeSkills,
  checkPreconditions,
  pickAndPlaceSkill,
  emptyWorld,
  findWorldObject,
  resolveTargetPosition,
  hasAffordance,
} from "./skills/index.js";
export type {
  SkillStep,
  SkillModulation,
  SkillContext,
  SkillDefinition,
  SkillRunStatus,
  SkillFailureKind,
  ActiveSkill,
  SkillRuntimeHandlers,
  SkillRuntimeOptions,
  SkillPrecondition,
  SkillGraphNode,
  ComposeSkillsOptions,
  WorldObject,
  WorldContext,
} from "./skills/index.js";

// Policy plugins
export {
  PolicyEngine,
  createKeepOutZonesPolicy,
  createHomeGeofencePolicy,
  createNoLocomotionWhileGraspingPolicy,
  createMaxSpeedByZonePolicy,
  createNoFreeMoveDuringSkillPolicy,
  createHumanProximityPolicy,
} from "./policy/index.js";
export type {
  PolicyContext,
  PolicyResult,
  SafetyPolicy,
  Zone3,
  ProximityCapsule,
} from "./policy/index.js";

// Golden scenarios (CI)
export {
  GOLDEN_SCENARIOS,
  getGoldenScenario,
  listGoldenScenarioIds,
  hangingSkill,
  createHangingRobotBackend,
  runGoldenScenario,
  runAllGoldenScenarios,
} from "./scenarios/index.js";
export type {
  ScenarioExpectation,
  ScenarioStepDef,
  GoldenScenario,
  ScenarioTraceEvent,
  ScenarioStepResult,
  ScenarioRunResult,
} from "./scenarios/index.js";

// Neurabridge adapter (zero hard dependency)
export {
  mapNeurabridgeIntention,
  mapNeurabridgeGesture,
  NeurabridgeAdapter,
  attachNeurabridge,
} from "./adapters/index.js";
export type {
  NeurabridgeIntentionLike,
  NeurabridgeGestureLike,
  IntentionMapFn,
  GestureMapFn,
  NeurabridgeLike,
  NeurabridgeAdapterOptions,
} from "./adapters/index.js";

export {
  INTENTION_PRIORITY,
  PRIORITY_RANK,
  priorityOf,
  priorityRank,
  armCapabilities,
  humanoidCapabilities,
  nullCapabilities,
} from "./types/index.js";

export type {
  IntentionKind,
  Vec3,
  Quat,
  Pose,
  MovePayload,
  GraspPayload,
  ReleasePayload,
  NavigatePayload,
  CustomPayload,
  ConfirmPayload,
  IntentionPayload,
  NeuralIntention,
  IntentionInput,
  RobotCommandKind,
  RobotCommand,
  JointState,
  GripperState,
  RobotMode,
  RobotState,
  WorkspaceLimits,
  JointLimits,
  SafetyReason,
  SafetySeverity,
  SafetyEvent,
  SafetyConfig,
  LatencySloConfig,
  SafetyStatus,
  BciBackendId,
  RobotBackendId,
  BciSimulatorConfig,
  ScenarioStep,
  SimulatedArmConfig,
  SimulatedHumanoidConfig,
  RecordingConfig,
  LogLevel,
  NeuraRoboBridgeConfig,
  BridgeStatus,
  BridgeStatusEvent,
  BridgeErrorEvent,
  ControlModeEvent,
  NeuraRoboBridgeEvents,
  NeuraRoboBridgeEventName,
  SessionEventType,
  SessionMarker,
  SessionEvent,
  SessionRecording,
  ControlMode,
  IntentionPriority,
  RobotCapabilities,
  EffectorInfo,
  FeedbackKind,
  RobotFeedback,
  LatencySample,
  TaskName,
  TaskPayload,
  ModulatePayload,
  PendingConfirmation,
  TaskStatus,
  ActiveTask,
  SkillRuntimeConfig,
  PolicyConfig,
} from "./types/index.js";
