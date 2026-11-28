import { app } from './app';
import { queue } from './queue';
import { scheduled } from './scheduled';
import type { DeliveryMessage } from './webhooks';

export { SessionDO } from './session-do';
export { AccountEvents } from './account-events';
export { FaceVerifier } from './face-verifier';

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  queue: (batch, env) => queue(batch as MessageBatch<DeliveryMessage>, env),
  scheduled: (_event, env, ctx) => {
    ctx.waitUntil(scheduled(env));
  },
} satisfies ExportedHandler<Env>;
