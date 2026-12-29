export function RetryWordDetails({ retry }: { retry: () => void }) {
  return <button onClick={retry}>Retry word details</button>;
}
