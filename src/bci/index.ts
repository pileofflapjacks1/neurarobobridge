export type { BciBackend, BciBackendStatus, BciBackendEvents } from "./types.js";
export {
  registerBciBackend,
  createBciBackend,
  registerBuiltinBciBackends,
  listBciBackends,
} from "./BciRegistry.js";
export type { BciBackendFactory } from "./BciRegistry.js";
export { SimulatorBciBackend } from "./SimulatorBciBackend.js";
export { ManualBciBackend } from "./ManualBciBackend.js";
export { PlaybackBciBackend } from "./PlaybackBciBackend.js";
export {
  LslIntentionBackend,
  InMemoryLslTransport,
} from "./LslIntentionBackend.js";
export type {
  LslSample,
  LslTransport,
  LslIntentionBackendConfig,
} from "./LslIntentionBackend.js";
export { DecodedIntentStreamBackend } from "./DecodedIntentStreamBackend.js";
export type {
  DecodedIntentTransport,
  DecodedIntentStreamConfig,
} from "./DecodedIntentStreamBackend.js";
export {
  parseMotorCortexSample,
} from "./motorCortexSchema.js";
export type { MotorCortexSample } from "./motorCortexSchema.js";
export {
  DEFAULT_LSL_MARKER_MAP,
  mapLslSampleToIntention,
} from "./lslMap.js";
export type { LslMarkerMap } from "./lslMap.js";
export { SCENARIOS, resolveScenario } from "./scenarios.js";
