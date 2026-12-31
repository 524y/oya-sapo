import { authenticateWithAccess } from "./access.ts";
import { createFetchHandler } from "./app.ts";
import type { Env } from "./env.ts";

export { CallRoom } from "./call-room.ts";
export { Registry } from "./registry.ts";

export default { fetch: createFetchHandler(authenticateWithAccess) } satisfies ExportedHandler<Env>;
