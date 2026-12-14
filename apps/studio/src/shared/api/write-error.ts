const refreshHint = 'Refresh before another submission.';

/** Keep the refresh instruction once when the transport or server already supplied it. */
export function withRefreshHint({ message }: { message: string }): string {
    return message.includes(refreshHint) ? message : `${message} ${refreshHint}`;
}
