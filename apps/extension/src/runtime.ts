// Never expose a general-purpose .env file as an extension resource.
export const runtimeFile = "operator.local.env";

export function parseRuntime(text: string) {
  let key = "";
  let port = 8080;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match =
      /^(NEUROCHESS_OPERATOR_KEY|NEUROCHESS_API_PORT)\s*=\s*(\w*)$/.exec(line);
    if (!match) return null;
    if (match[1] === "NEUROCHESS_OPERATOR_KEY") key = match[2] ?? "";
    else port = Number(match[2]);
  }
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  if (key && !/^[a-f0-9]{64}$/.test(key)) return null;
  return { key, port };
}
