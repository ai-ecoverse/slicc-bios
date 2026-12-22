import { UNIDENTIFIED } from './users.js';

const ERRNO = new Set([
  'EINVAL',
  'ENOENT',
  'EACCES',
  'EEXIST',
  'EAGAIN',
  'ETIMEDOUT',
  'ENOTCONN',
  'ENOTSUP',
  'EIO',
  'ECANCELED',
]);

export const VAULT_CAUSES = {
  'policy-paused':
    'a credential policy file is missing, so the vault paused secrets; restore /etc/fnox/config.toml or /etc/slicc/secrets-policy.toml',
  'no-placeholder': 'the request carries no placeholder of this vault',
  'url-invalid': 'the request has no valid URL',
  'placeholder-in-url': 'a placeholder works only in a header, not in the URL',
  'placeholder-in-header-name': 'a placeholder works only in a header value, not its name',
  'url-credentials': 'credentials in the URL are refused',
  'insecure-destination': 'credentials are sent only over https on port 443',
  'path-ambiguous': 'the path is ambiguous (encoded dots or slashes)',
  'exit-encoded-bodies': 'this route returns encoded bodies, which the vault cannot scrub',
  'record-removed': 'the credential behind the placeholder was removed; add it again in Settings',
  'record-kind': 'the placeholder is a secret where a model or MCP sign-in goes, or the reverse',
  'record-expired':
    'the sign-in expired and the vault is refreshing it; try again in a minute, or sign in again in Settings',
  'vault-locked': "SLICC's vault is locked; unlock it in the vault window",
  'no-rule':
    'no [[proxy.rules]] entry in /etc/fnox/config.toml lets this secret be used; add one for this domain, method, path and header',
  'config-entry':
    'this secret has no [secrets] entry in /etc/fnox/config.toml with value = "<placeholder>" (the entry is missing, has no value, or a value that isn\'t its placeholder), so the vault dropped the entry and its rules; add the entry with its placeholder (the vault\'s own message and its warning on that file name the secret)',
  'rule-domain':
    "this secret's rules in /etc/fnox/config.toml are for other domains; add a rule for this one",
  'rule-request':
    "this secret's rules in /etc/fnox/config.toml don't allow this method, path or header; widen the one rule that should",
  'rule-exit':
    "/etc/slicc/secrets-policy.toml doesn't allow this secret on this route; add the route to the secret's exits",
  'rule-scheme':
    "this secret's rule in /etc/fnox/config.toml takes the header only as exactly Bearer <placeholder>",
  'record-uid':
    'this secret is bound to other kernel users, so the vault fills it in only for their programs',
  'placeholder-repeated': 'a placeholder appears more than once in one header',
  'mcp-server':
    "the placeholder isn't a sign-in of the MCP server at this URL; sign in to this server in Settings › MCP servers",
  'exit-follows-redirects': "the credential needs a route that doesn't follow redirects",
  'value-overlaps': "the credential's value contains another stored value",
  'basic-invalid': 'a Basic credential that holds a placeholder must be valid base64 of UTF-8',
  'basic-user': "a substituted Basic user can't contain :",
  'header-unsafe': 'a filled-in header would contain CR, LF or NUL',
  'users-off': "kernel users aren't enforced, so SLICC can't tell which process asks",
  'endpoint-protected':
    'this URL is a model or MCP endpoint, where the vault never fills in a secret',
  'endpoint-model': 'this URL is a model endpoint, where MCP sign-ins never go',
  'mcp-body-framing': 'the MCP request said it has no body but carries one, or the reverse',
  'value-in-url':
    "the method, the URL or a header name holds a stored value, which the vault can't scrub",
  changed:
    "the route, the credential policy or SLICC's vault changed while the request was prepared; send it again",
};

export const FORWARD_CAUSES = {
  ...VAULT_CAUSES,
  'protocol-version':
    "the kernel asked in a forwarding protocol this SLICC doesn't speak; update SLICC",
  unidentified: UNIDENTIFIED,
  'body-framing': 'the kernel framed the request body inconsistently',
  'vault-reply': "SLICC's vault answered in a form this SLICC doesn't take; reload SLICC",
  'vault-error': "SLICC's vault rejected the forwarding call",
  'vault-refused': "SLICC's vault refused it without naming why; a newer vault names the reason",
  'vault-unavailable':
    "SLICC's vault isn't connected or doesn't forward credentials; open the vault window and try again",
  'policy-syncing':
    'SLICC is still handing its credential policy to the vault; try again in a moment',
  'policy-missing':
    "/etc/fnox/config.toml or /etc/slicc/secrets-policy.toml is missing and SLICC's vault hasn't confirmed a pause for it, so SLICC forwards no credential; restore it as a root-owned file",
  'policy-unaccepted':
    "SLICC's vault hasn't accepted the credential policy in /etc/fnox/config.toml and /etc/slicc/secrets-policy.toml; see the vault window",
  'policy-unavailable': "SLICC couldn't hand its credential policy to the vault; reload SLICC",
  'destination-protected':
    "credentials are never filled in for SLICC's own, loopback, reserved or protected addresses",
  'exit-link':
    "this host goes through a linked device whose slicc CLI doesn't carry credentialed requests; update that slicc CLI, or send this host through this computer under Network",
  'exit-tailnet':
    'this host goes through the tailnet, which carries no credentialed request yet; stop using the exit node, or reach this host off the tailnet',
  'extension-outdated':
    'slicc-extension is older than 7.11.0 and carries no credentialed request; update it',
  'exit-not-credentialed': "this host's network route carries no credentialed request",
  'route-inactive': "this host's network route isn't connected; try again",
  'body-too-large': 'the request body is larger than this route carries',
  'request-invalid':
    "the request's method, route or body isn't in a form SLICC's vault takes for a registered MCP call",
  'scrub-unavailable':
    "SLICC's vault can't scrub requests now: its stored values are over its size limit or don't compile",
};

export function vaultCause(cause) {
  return typeof cause === 'string' && Object.hasOwn(VAULT_CAUSES, cause) ? cause : undefined;
}

export function explained(cause, code) {
  const text = FORWARD_CAUSES[cause];
  return cause === 'vault-error' && ERRNO.has(code) ? `${text} (${code})` : text;
}

const SCOPED = new Set(['request-invalid', 'scrub-unavailable', 'body-too-large', 'vault-error']);

export function scopedCause(cause) {
  return vaultCause(cause) ?? (typeof cause === 'string' && SCOPED.has(cause) ? cause : undefined);
}

export const SCRUB_CAUSES = {
  'insecure-destination': 'a registered MCP server is reached only over https on port 443',
  'exit-follows-redirects': "a registered MCP call needs a route that doesn't follow redirects",
  'header-unsafe': 'a scrubbed header would contain CR, LF or NUL',
  'body-too-large': "the request body is larger than SLICC's vault scrubs or this route carries",
  'destination-protected':
    "a registered MCP call isn't sent to SLICC's own, loopback, reserved or protected addresses",
  'exit-link':
    "this host goes through a linked device whose slicc CLI doesn't carry scrubbed requests; update that slicc CLI, or send this host through this computer under Network",
  'exit-tailnet':
    'this host goes through the tailnet, which carries no scrubbed request yet; stop using the exit node, or reach this host off the tailnet',
  'extension-outdated':
    'slicc-extension is older than 7.11.0 and carries no scrubbed request; update it',
  'exit-not-credentialed': "this host's network route carries no scrubbed request",
};

export function scrubExplained(cause, code) {
  return Object.hasOwn(SCRUB_CAUSES, cause) ? SCRUB_CAUSES[cause] : explained(cause, code);
}
