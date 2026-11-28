export { SessionDO } from './session-do';

export default {
  fetch(): Response {
    return new Response('ok');
  },
} satisfies ExportedHandler<Env>;
