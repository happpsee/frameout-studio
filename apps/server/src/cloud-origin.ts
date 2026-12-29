// Both packaged and runtime settings must be origins. The desktop forwards sign-in credentials here.
export function cloudOrigin(value: string): string {
  const invalid = () =>
    new Error('FRAMEOUT_CLOUD_URL 只接受 HTTPS 站点地址，本机调试可用 HTTP 回环地址');
  if (!/^https?:\/\/[^/?#@\\\s]+\/*$/i.test(value) || !URL.canParse(value)) throw invalid();
  const url = new URL(value);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !loopback) throw invalid();
  return url.origin;
}
