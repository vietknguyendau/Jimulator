import { notConfigured, server } from './_lib/neon.js';

export default {
  fetch(req: Request) {
    const s = server();
    return s ? s.league(req) : notConfigured();
  },
};
