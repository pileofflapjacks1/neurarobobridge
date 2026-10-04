/**
 * Node-only entry. The browser demo does not import this file.
 */

import type { IntentionInput } from "./types/intention.js";
import {
  LocalIntentionServer,
  type LocalIntentionServerOptions,
} from "./bci/LocalIntentionServer.js";

export { LocalIntentionServer };
export type { LocalIntentionServerOptions };

export interface IntentionSink {
  injectIntention(input: IntentionInput): void;
}

/**
 * Listen on loopback for NeuralIntention JSON and feed it to the bridge.
 * The socket does not call enableControl.
 */
export async function listenForIntentions(
  bridge: IntentionSink,
  options: LocalIntentionServerOptions = {}
): Promise<LocalIntentionServer> {
  const server = new LocalIntentionServer(options);
  await server.start((input) => bridge.injectIntention(input));
  return server;
}
