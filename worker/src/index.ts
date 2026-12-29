import { authenticateWithAccess } from "./access.ts";
import { createFetchHandler } from "./app.ts";
import type { Env } from "./env.ts";

export { FamilyHub } from "./family-hub.ts";

export default { fetch: createFetchHandler(authenticateWithAccess) } satisfies ExportedHandler<Env>;
