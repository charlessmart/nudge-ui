export function fingerprintSource(code: string): string {
  let hash = 5381;
  for (let index = 0; index < code.length; index++) hash = ((hash << 5) + hash + code.charCodeAt(index)) | 0;
  return `${code.length}:${hash}`;
}
