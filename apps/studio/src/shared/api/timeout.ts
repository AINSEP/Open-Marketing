/** Abort reason for a deadline. Without it a timeout reads as the person leaving, which is not
 * counted as a failure. */
export function timeoutReason(): DOMException {
  return new DOMException('Request timed out', 'TimeoutError');
}
