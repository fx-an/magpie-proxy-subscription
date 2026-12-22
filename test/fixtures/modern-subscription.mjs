export const vlessNode = {
  name: 'Synthetic VLESS Reality', type: 'vless', server: 'vless.invalid', port: 443,
  uuid: '12345678-1234-4234-8234-123456789abc', network: 'tcp', tls: true,
  servername: 'sni.invalid', 'client-fingerprint': 'chrome',
  'reality-opts': { 'public-key': Buffer.alloc(32, 7).toString('base64url'), 'short-id': '0123456789abcdef',
    'support-x25519mlkem768': true },
  udp: true,
};
export const hysteria2Node = {
  name: 'Synthetic Hysteria2', type: 'hysteria2', server: 'hysteria.invalid', port: 8443,
  password: 'synthetic-hysteria-password', sni: 'sni.invalid', 'client-fingerprint': 'chrome', alpn: ['h3'],
  obfs: 'salamander', 'obfs-password': 'synthetic-obfs-password', udp: true,
};
export const anytlsNode = {
  name: 'Synthetic AnyTLS', type: 'anytls', server: 'anytls.invalid', port: 443,
  password: 'synthetic-anytls-password', sni: 'sni.invalid', 'client-fingerprint': 'chrome',
  alpn: ['h2', 'http/1.1'], 'skip-cert-verify': false, udp: true,
};
export const modernSubscription = (proxies = [vlessNode, hysteria2Node]) => JSON.stringify({
  'mixed-port': 7890, 'allow-lan': true, 'external-controller': '0.0.0.0:9090',
  dns: { enable: true, nameserver: ['https://resolver.invalid/dns-query'] },
  tun: { enable: true, 'auto-route': true }, proxies,
  'proxy-groups': [{ name: 'Select', type: 'select', proxies: [...proxies.map(node => node.name), 'DIRECT'] }],
  rules: ['MATCH,DIRECT'],
});
