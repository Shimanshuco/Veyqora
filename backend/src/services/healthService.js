export function getHealth() {
  return {
    service: 'veyqora-api',
    status: 'ok',
    timestamp: new Date().toISOString(),
  };
}
