// These GETs request the whole file. A checksum of a partial response would still
// verify on restore. Streams without a Content-Length header are fine.
export function completeFile(response: Response) {
  return response.status === 200 && !response.headers.has('content-range');
}
