export const SPACES_SESSION_CREDENTIAL_SERVER_TYPES = new Set(["xyne-spaces"]);

/** Spaces' own servers. Every run reaches them with the token Spaces gives it, so nobody connects them and no list offers them. */
export const SPACES_SERVERS = new Set(["xyne-spaces", "xyne-spaces-app-tools"]);
