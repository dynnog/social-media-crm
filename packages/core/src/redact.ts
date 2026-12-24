const SECRET_FIELD =
  /\b(access_token|refresh_token|fb_exchange_token|client_secret|appsecret_proof|code_verifier|token_encryption_key|x-api-key|anthropic_api_key|mcp_auth_token|mobile_api_token|stripe_secret_key|stripe_webhook_secret|supabase_publishable_key|apikey|database_url|database_direct_url)(["']?\s*[=:]\s*["']?)[^&\s"',}]+/gi;
/** Short names, so only when they are clearly URL parameters. */
const SECRET_PARAMETER = /([?&](?:code|state)=)[^&\s"']+/gi;
/** Recognizable by themselves, without a name in front. */
const ANTHROPIC_KEY = /\bsk-ant-[\w-]+/g;
const STRIPE_KEY = /\b(?:sk|rk|whsec)_[\w]{8,}/g;
/** Of the MCP server. See `MCP_TOKEN_PREFIX`. */
const MCP_TOKEN = /\bucrm_mcp_[\w-]+/g;
const STRIPE_SIGNATURE = /(stripe-signature["']?\s*[=:]\s*["']?)[^\s"'}]+/gi;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]*/g;
/** The password in the address of a database. */
const URL_PASSWORD = /(\b[a-z][a-z\d+.-]*:\/\/[^\s:/@]*:)[^\s/@]+@/gi;
const AUTHORIZATION = /\b(Bearer|Basic|OAuth)\s+[A-Za-z0-9._~+/=|-]{16,}/gi;

/** Removes credentials from text that may reach a log or an error message. */
export function redactSecrets(text: string): string {
  return text
    .replace(SECRET_FIELD, '$1$2[redacted]')
    .replace(ANTHROPIC_KEY, '[redacted]')
    .replace(STRIPE_KEY, '[redacted]')
    .replace(STRIPE_SIGNATURE, '$1[redacted]')
    .replace(MCP_TOKEN, '[redacted]')
    .replace(JWT, '[redacted]')
    .replace(URL_PASSWORD, '$1[redacted]@')
    .replace(SECRET_PARAMETER, '$1[redacted]')
    .replace(AUTHORIZATION, '$1 [redacted]');
}
