/**
 * The connector's deploy parameters. Defined in a module every function loads, so the deploy's
 * discovery sees them (`firebase deploy` reads them from `functions/.env.<project>`).
 */
import { defineString } from 'firebase-functions/params';

/** The function's public origin, e.g. `https://mcp-abc123-ew.a.run.app`. Set after the first deploy. */
export const MCP_ISSUER_URL = defineString('MCP_ISSUER_URL', {
  default: '',
  description:
    'Public https origin of the mcp function (its Cloud Run URL or a mapped domain), no trailing slash.',
});
/** The Firebase Web API key the consent page signs in with (public by design, like the panel's). */
export const MCP_WEB_API_KEY = defineString('MCP_WEB_API_KEY', {
  default: '',
  description: 'Firebase Web API key of this project, the same value the panel is built with.',
});
